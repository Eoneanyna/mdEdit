import type {
  AutoUpdateSnapshot,
  UpdaterChoice,
  UpdaterEvent,
  UpdaterStatus
} from '@shared/update'
import { compareVersions, extractReleaseNotes, parseVersion } from '@shared/update'
import { CancellationToken } from 'builder-util-runtime'
import type { UpdaterAdapter, UpdaterEventHandlers } from './adapter'
import { readableUpdaterError, type UpdaterErrorStage } from './errors'

export interface UpdaterPreferences {
  getAutoUpdate(): boolean
  setAutoUpdate(enabled: boolean): void
  getAutoCheckUpdate(): boolean
  setAutoCheckUpdate(enabled: boolean): void
  getAutoInstallOnQuit(): boolean
  setAutoInstallOnQuit(enabled: boolean): void
  getSkippedUpdateVersion(): string | null
  setSkippedUpdateVersion(version: string | null): void
}

export interface UpdaterControllerOptions {
  createAdapter: () => UpdaterAdapter
  isSupported: () => boolean
  currentVersion: () => string
  preferences: UpdaterPreferences
  emitEvent: (event: UpdaterEvent) => void
  confirmClose: (detail: string) => Promise<boolean>
  stopRag: () => Promise<void>
}

export interface UpdaterController {
  isSupported: () => boolean
  hasChecked: () => boolean
  check: (options: { manual: boolean }) => Promise<void>
  choose: (choice: UpdaterChoice) => void
  cancelDownload: () => void
  skipVersion: () => void
  setAutoCheckUpdate: (enabled: boolean) => void
  setAutoInstallOnQuit: (enabled: boolean) => void
  retryDownload: () => void
  installNow: () => Promise<'installing' | 'canceled'>
  installOnQuit: () => void
  handleBeforeQuit: (event: { preventDefault(): void }) => void
  getSnapshot: () => AutoUpdateSnapshot
  replaceAdapter: (adapter: UpdaterAdapter) => void
}

const INSTALL_DETAIL = '安装更新前是否保存这些修改?'
const QUIT_INSTALL_DETAIL = '退出并安装更新前是否保存这些修改?'

export function createUpdaterController(options: UpdaterControllerOptions): UpdaterController {
  let status: UpdaterStatus = 'idle'
  let availableVersion: string | null = null
  let lastError: string | null = null
  let lastErrorStage: UpdaterErrorStage | null = null
  let releaseNotes: string | null = null
  let manualCheck = false
  let checkToken = 0
  let checkedOnce = false
  let quitInstallArmed = false
  let installing = false
  let downloadToken: CancellationToken | null = null
  let quitInstallInProgress = false
  let installFailureReported = false
  let adapter: UpdaterAdapter | null = null
  let unsubscribe: (() => void) | null = null

  function preferencesSnapshot() {
    return {
      autoCheck: options.preferences.getAutoCheckUpdate(),
      autoDownload: options.preferences.getAutoUpdate(),
      installOnQuit: options.preferences.getAutoInstallOnQuit(),
      skippedVersion: options.preferences.getSkippedUpdateVersion()
    }
  }

  function shouldSuppressSkippedVersion(manual: boolean, version: string): boolean {
    if (manual) return false
    const skipped = options.preferences.getSkippedUpdateVersion()
    if (!skipped) return false
    try {
      return compareVersions(version, skipped) <= 0
    } catch {
      return version === skipped
    }
  }

  function emitAvailable(
    manual: boolean,
    version: string,
    notes: string | null = releaseNotes
  ): void {
    options.emitEvent({
      type: 'available',
      manual,
      currentVersion: options.currentVersion(),
      latestVersion: version,
      releaseNotes: notes,
      preferences: preferencesSnapshot()
    })
  }

  function handleAvailable(version: string, manual: boolean, notes: unknown = null): void {
    if (!version) {
      handleCheckFailed(new Error('invalid update version'), manual)
      return
    }
    if (!manual && shouldSuppressSkippedVersion(manual, version)) {
      handleUpToDate(version, manual)
      return
    }
    availableVersion = version
    releaseNotes = extractReleaseNotes(notes)
    lastError = null
    lastErrorStage = null
    status = 'available'
    const autoUpdate = options.preferences.getAutoUpdate()
    emitAvailable(manual, version)
    if (autoUpdate) {
      void startDownload()
    }
  }

  function handleUpToDate(latestVersion: string, manual: boolean): void {
    status = 'idle'
    availableVersion = null
    lastError = null
    lastErrorStage = null
    options.emitEvent({
      type: 'up-to-date',
      manual,
      currentVersion: options.currentVersion(),
      latestVersion,
      preferences: preferencesSnapshot()
    })
  }

  function handleCheckFailed(error: unknown, manual: boolean): void {
    status = 'error'
    availableVersion = null
    lastError = readableUpdaterError(error, 'check')
    lastErrorStage = 'check'
    options.emitEvent({
      type: 'check-failed',
      manual,
      error: lastError,
      preferences: preferencesSnapshot()
    })
  }

  function cancelActiveCheck(manual: boolean): void {
    checkToken += 1
    status = 'idle'
    availableVersion = null
    releaseNotes = null
    lastError = null
    lastErrorStage = null
    manualCheck = manual
    options.emitEvent({
      type: 'check-failed',
      manual,
      error: '检查更新已取消,正在执行新的检查',
      preferences: preferencesSnapshot()
    })
  }

  function handleDownloaded(version: string, notes: string | null = releaseNotes): void {
    status = 'downloaded'
    availableVersion = version
    releaseNotes = notes
    lastError = null
    lastErrorStage = null
    quitInstallArmed = false
    options.emitEvent({ type: 'downloaded', version, preferences: preferencesSnapshot() })
  }

  function handleDownloadFailed(error: unknown): void {
    const current = ensureAdapter()
    if (current.isCancellationError(error)) {
      status = 'available'
      quitInstallArmed = false
      options.emitEvent({ type: 'download-canceled', preferences: preferencesSnapshot() })
      return
    }
    status = 'error'
    lastError = readableUpdaterError(error, 'download')
    lastErrorStage = 'download'
    quitInstallArmed = false
    options.emitEvent({
      type: 'download-failed',
      version: availableVersion,
      error: lastError,
      preferences: preferencesSnapshot()
    })
  }

  function reportInstallFailure(error: unknown): void {
    if (installFailureReported) return
    installFailureReported = true
    installing = false
    status = availableVersion ? 'downloaded' : 'idle'
    quitInstallArmed = false
    lastError = readableUpdaterError(error, 'install')
    lastErrorStage = 'install'
    options.emitEvent({
      type: 'install-failed',
      error: lastError,
      preferences: preferencesSnapshot()
    })
  }

  function failActiveInstall(error: unknown): void {
    if (!installing && status !== 'installing') return
    reportInstallFailure(error)
  }

  function handlerSet(): UpdaterEventHandlers {
    return {
      onUpdateAvailable: (info) => {
        if (status === 'checking') {
          handleAvailable(info.version, manualCheck, info.releaseNotes)
        }
      },
      onUpdateNotAvailable: (info) => {
        if (status === 'checking') handleUpToDate(info.version, manualCheck)
      },
      onDownloadProgress: (info) => {
        if (status !== 'downloading') return
        options.emitEvent({
          type: 'download-progress',
          version: availableVersion ?? info.version,
          percent: Math.max(0, Math.min(100, info.percent))
        })
      },
      onUpdateDownloaded: (info) => {
        if (status === 'downloading') handleDownloaded(info.version)
      },
      onError: (error) => {
        if (status === 'checking') handleCheckFailed(error, manualCheck)
        else if (status === 'downloading') handleDownloadFailed(error)
        else if (status === 'installing') failActiveInstall(error)
      }
    }
  }

  function attachAdapter(next: UpdaterAdapter): UpdaterAdapter {
    unsubscribe?.()
    adapter = next
    adapter.autoDownload = false
    adapter.autoInstallOnAppQuit = false
    unsubscribe = next.subscribe(handlerSet())
    return next
  }

  function ensureAdapter(): UpdaterAdapter {
    return adapter ?? attachAdapter(options.createAdapter())
  }

  async function startDownload(): Promise<void> {
    const version = availableVersion
    if (!version) return
    const current = ensureAdapter()
    status = 'downloading'
    lastError = null
    lastErrorStage = null
    quitInstallArmed = false
    const token = new CancellationToken()
    downloadToken = token
    try {
      const result = await current.downloadUpdate(token)
      if (status === 'downloading' && availableVersion === version) {
        handleDownloaded(version)
      }
    } catch (error) {
      if (status === 'downloading') handleDownloadFailed(error)
    } finally {
      downloadToken = null
    }
  }

  async function check(input: { manual: boolean }): Promise<void> {
    if (!options.isSupported()) return
    const manual = input.manual

    if (!manual && checkedOnce && !options.preferences.getAutoCheckUpdate()) return

    if (installing || status === 'installing') return
    if (status === 'checking') {
      if (!manual) return
      cancelActiveCheck(manual)
    }
    if (status === 'downloaded' && availableVersion) {
      if (manual) {
        options.emitEvent({
          type: 'downloaded',
          version: availableVersion,
          preferences: preferencesSnapshot()
        })
      }
      return
    }
    if (status === 'downloading') {
      if (manual && availableVersion) {
        options.emitEvent({
          type: 'available',
          manual: true,
          currentVersion: options.currentVersion(),
          latestVersion: availableVersion,
          releaseNotes,
          preferences: preferencesSnapshot()
        })
      }
      return
    }
    if (status === 'available' && availableVersion) {
      if (manual) emitAvailable(manual, availableVersion)
      return
    }
    if (status === 'checking') {
      if (manual) {
        manualCheck = true
        options.emitEvent({ type: 'checking', manual: true })
      }
      return
    }

    const token = ++checkToken
    checkedOnce = true
    manualCheck = manual
    status = 'checking'
    availableVersion = null
    lastError = null
    lastErrorStage = null
    options.emitEvent({ type: 'checking', manual })

    const current = ensureAdapter()
    try {
      const result = await current.checkForUpdates()
      if (token !== checkToken || status !== 'checking') return
      const version = result?.updateInfo?.version
      if (result?.isUpdateAvailable && version) {
        if (shouldSuppressSkippedVersion(manualCheck, version)) {
          handleUpToDate(version, manualCheck)
          return
        }
        handleAvailable(version, manualCheck)
      } else if (result) {
        handleUpToDate(version ?? options.currentVersion(), manualCheck)
      } else {
        handleCheckFailed(new Error('updater unavailable'), manualCheck)
      }
    } catch (error) {
      if (token !== checkToken || status !== 'checking') return
      handleCheckFailed(error, manualCheck)
    }
  }

  function choose(choice: UpdaterChoice): void {
    if (!availableVersion) return
    if (choice === 'later') {
      if (status === 'available') {
        status = 'idle'
        availableVersion = null
        lastError = null
        lastErrorStage = null
      }
      return
    }
    if (status !== 'available') return
    if (choice === 'enable') {
      options.preferences.setAutoUpdate(true)
      if (!options.preferences.getAutoCheckUpdate()) {
        options.preferences.setAutoCheckUpdate(true)
      }
    }
    void startDownload()
  }

  function cancelDownload(): void {
    if (status !== 'downloading' || !downloadToken) return
    downloadToken.cancel()
  }

  function skipVersion(): void {
    if (!availableVersion || !parseVersion(availableVersion)) return
    options.preferences.setSkippedUpdateVersion(availableVersion)
    if (status === 'available') {
      status = 'idle'
      availableVersion = null
      releaseNotes = null
      lastError = null
      lastErrorStage = null
    }
  }

  function setAutoCheckUpdate(enabled: boolean): void {
    options.preferences.setAutoCheckUpdate(enabled)
    if (!enabled) options.preferences.setAutoUpdate(false)
    options.emitEvent({ type: 'preferences-changed', preferences: preferencesSnapshot() })
  }

  function setAutoInstallOnQuit(enabled: boolean): void {
    options.preferences.setAutoInstallOnQuit(enabled)
    if (enabled && status === 'downloaded') quitInstallArmed = true
    if (!enabled) quitInstallArmed = false
    options.emitEvent({ type: 'preferences-changed', preferences: preferencesSnapshot() })
  }

  function retryDownload(): void {
    if (status === 'downloaded' && availableVersion) {
      options.emitEvent({
        type: 'downloaded',
        version: availableVersion,
        preferences: preferencesSnapshot()
      })
      return
    }
    if (status !== 'error' || !availableVersion || lastErrorStage !== 'download') return
    void startDownload()
  }

  async function installNow(): Promise<'installing' | 'canceled'> {
    if (status !== 'downloaded' || !availableVersion || installing) return 'canceled'
    const allowed = await options.confirmClose(INSTALL_DETAIL)
    if (!allowed) {
      options.emitEvent({ type: 'install-canceled', preferences: preferencesSnapshot() })
      return 'canceled'
    }
    if (status !== 'downloaded' || !availableVersion || installing) return 'canceled'

    const current = ensureAdapter()
    installFailureReported = false
    lastError = null
    lastErrorStage = null
    try {
      await options.stopRag()
      installing = true
      status = 'installing'
      quitInstallArmed = false
      options.emitEvent({ type: 'installing', preferences: preferencesSnapshot() })
      const started = current.quitAndInstall()
      if (!started) reportInstallFailure(new Error('install did not start'))
      return status === 'installing' ? 'installing' : 'canceled'
    } catch (error) {
      reportInstallFailure(error)
      return 'canceled'
    }
  }

  function installOnQuit(): void {
    if (status !== 'downloaded' || !availableVersion) return
    quitInstallArmed = true
  }

  function handleBeforeQuit(event: { preventDefault(): void }): void {
    if (!quitInstallArmed || installing) return
    event.preventDefault()
    if (quitInstallInProgress) return
    quitInstallInProgress = true

    void (async () => {
      try {
        const allowed = await options.confirmClose(QUIT_INSTALL_DETAIL)
        if (!allowed) {
          quitInstallArmed = false
          options.emitEvent({ type: 'install-canceled', preferences: preferencesSnapshot() })
          return
        }
        if (!availableVersion) return
        const current = ensureAdapter()
        installFailureReported = false
        lastError = null
        lastErrorStage = null
        await options.stopRag()
        installing = true
        status = 'installing'
        quitInstallArmed = false
        options.emitEvent({ type: 'installing', preferences: preferencesSnapshot() })
        const started = current.quitAndInstall()
        if (!started) reportInstallFailure(new Error('install did not start'))
      } catch (error) {
        reportInstallFailure(error)
      } finally {
        quitInstallInProgress = false
      }
    })()
  }

  function getSnapshot(): AutoUpdateSnapshot {
    const preferences = preferencesSnapshot()
    return {
      status,
      currentVersion: options.currentVersion(),
      availableVersion,
      releaseNotes,
      error: lastError,
      preferences: {
        ...preferences,
        installOnQuit: preferences.installOnQuit || quitInstallArmed
      }
    }
  }

  function replaceAdapter(next: UpdaterAdapter): void {
    attachAdapter(next)
  }

  return {
    isSupported: options.isSupported,
    hasChecked: () => checkedOnce,
    check,
    choose,
    cancelDownload,
    skipVersion,
    setAutoCheckUpdate,
    setAutoInstallOnQuit,
    retryDownload,
    installNow,
    installOnQuit,
    handleBeforeQuit,
    getSnapshot,
    replaceAdapter
  }
}
