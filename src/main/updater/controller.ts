import type {
  AutoUpdateSnapshot,
  UpdaterChoice,
  UpdaterEvent,
  UpdaterStatus
} from '@shared/update'
import type { UpdaterAdapter, UpdaterEventHandlers } from './adapter'
import { readableUpdaterError, type UpdaterErrorStage } from './errors'

export interface UpdaterPreferences {
  getAutoUpdate(): boolean
  setAutoUpdate(enabled: boolean): void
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
  let manualCheck = false
  let checkToken = 0
  let checkedOnce = false
  let quitInstallArmed = false
  let installing = false
  let quitInstallInProgress = false
  let installFailureReported = false
  let adapter: UpdaterAdapter | null = null
  let unsubscribe: (() => void) | null = null

  function emitAvailable(manual: boolean, version: string): void {
    options.emitEvent({
      type: 'available',
      manual,
      currentVersion: options.currentVersion(),
      latestVersion: version,
      autoUpdate: options.preferences.getAutoUpdate()
    })
  }

  function handleAvailable(version: string, manual: boolean): void {
    if (!version) {
      handleCheckFailed(new Error('invalid update version'), manual)
      return
    }
    availableVersion = version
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
      latestVersion
    })
  }

  function handleCheckFailed(error: unknown, manual: boolean): void {
    status = 'error'
    availableVersion = null
    lastError = readableUpdaterError(error, 'check')
    lastErrorStage = 'check'
    options.emitEvent({ type: 'check-failed', manual, error: lastError })
  }

  function handleDownloaded(version: string): void {
    status = 'downloaded'
    availableVersion = version
    lastError = null
    lastErrorStage = null
    quitInstallArmed = false
    options.emitEvent({ type: 'downloaded', version })
  }

  function handleDownloadFailed(error: unknown): void {
    status = 'error'
    lastError = readableUpdaterError(error, 'download')
    lastErrorStage = 'download'
    quitInstallArmed = false
    options.emitEvent({ type: 'download-failed', version: availableVersion, error: lastError })
  }

  function reportInstallFailure(error: unknown): void {
    if (installFailureReported) return
    installFailureReported = true
    installing = false
    status = availableVersion ? 'downloaded' : 'idle'
    quitInstallArmed = false
    lastError = readableUpdaterError(error, 'install')
    lastErrorStage = 'install'
    options.emitEvent({ type: 'install-failed', error: lastError })
  }

  function failActiveInstall(error: unknown): void {
    if (!installing && status !== 'installing') return
    reportInstallFailure(error)
  }

  function handlerSet(): UpdaterEventHandlers {
    return {
      onUpdateAvailable: (info) => {
        if (status === 'checking') handleAvailable(info.version, manualCheck)
      },
      onUpdateNotAvailable: (info) => {
        if (status === 'checking') handleUpToDate(info.version, manualCheck)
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
    try {
      await current.downloadUpdate()
      if (status === 'downloading' && availableVersion === version) {
        handleDownloaded(version)
      }
    } catch (error) {
      if (status === 'downloading') handleDownloadFailed(error)
    }
  }

  async function check(input: { manual: boolean }): Promise<void> {
    if (!options.isSupported()) return
    const manual = input.manual

    if (installing || status === 'installing') return
    if (status === 'downloaded' && availableVersion) {
      if (manual) options.emitEvent({ type: 'downloaded', version: availableVersion })
      return
    }
    if (status === 'downloading') {
      if (manual && availableVersion) {
        options.emitEvent({
          type: 'available',
          manual: true,
          currentVersion: options.currentVersion(),
          latestVersion: availableVersion,
          autoUpdate: true
        })
      }
      return
    }
    if (status === 'available' && availableVersion) {
      if (manual) emitAvailable(true, availableVersion)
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
    if (choice === 'enable') options.preferences.setAutoUpdate(true)
    void startDownload()
  }

  function retryDownload(): void {
    if (status === 'downloaded' && availableVersion) {
      options.emitEvent({ type: 'downloaded', version: availableVersion })
      return
    }
    if (status !== 'error' || !availableVersion || lastErrorStage !== 'download') return
    void startDownload()
  }

  async function installNow(): Promise<'installing' | 'canceled'> {
    if (status !== 'downloaded' || !availableVersion || installing) return 'canceled'
    const allowed = await options.confirmClose(INSTALL_DETAIL)
    if (!allowed) {
      options.emitEvent({ type: 'install-canceled' })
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
      options.emitEvent({ type: 'installing' })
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
          options.emitEvent({ type: 'install-canceled' })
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
        options.emitEvent({ type: 'installing' })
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
    return {
      status,
      currentVersion: options.currentVersion(),
      availableVersion,
      error: lastError,
      autoUpdate: options.preferences.getAutoUpdate(),
      installOnQuit: quitInstallArmed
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
    retryDownload,
    installNow,
    installOnQuit,
    handleBeforeQuit,
    getSnapshot,
    replaceAdapter
  }
}
