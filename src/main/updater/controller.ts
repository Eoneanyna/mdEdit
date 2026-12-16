import type {
  AutoUpdateSnapshot,
  UpdateMetadataValidation,
  UpdaterChoice,
  UpdaterEvent,
  UpdaterStatus
} from '@shared/update'
import {
  compareVersions,
  extractReleaseNotes,
  isReleaseTagNewerThanVersion,
  parseVersion,
  UPDATE_METADATA_FALLBACK_REASON,
  UPDATE_VERSION_NOT_INCREASED_REASON,
  validateUpdateMetadata as defaultMetadataValidator
} from '@shared/update'
import { updateRetryDelayMs } from '@shared/update-schedule'
import { CancellationToken } from 'builder-util-runtime'
import type { UpdaterAdapter, UpdaterEventHandlers } from './adapter'
import { metadataFallbackReason, readableUpdaterError, type UpdaterErrorStage } from './errors'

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
  /** 离线时不发起后台请求,但状态与手动检查结果仍可读。 */
  isOnline?: () => boolean
  /** 校验更新元数据(缺字段/版本未递增/平台无包);默认按最小字段检查。 */
  validateMetadata?: (info: unknown, currentVersion: string) => UpdateMetadataValidation
  currentVersion: () => string
  preferences: UpdaterPreferences
  emitEvent: (event: UpdaterEvent) => void
  confirmClose: (detail: string) => Promise<boolean>
  stopRag: () => Promise<void>
  /** 下载失败/校验失败/取消后清理未完成缓存。 */
  cleanupDownload?: (reason: 'download-failed' | 'checksum-failed' | 'download-canceled') => void
  retryDelayMs?: (failureCount: number) => number
  scheduleRetry?: (run: () => void, delayMs: number) => () => void
  paths?: () => { cache: string; log: string }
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
  handleNetworkChange: (online: boolean) => void
  getSnapshot: () => AutoUpdateSnapshot
  replaceAdapter: (adapter: UpdaterAdapter) => void
  dispose: () => void
}

const INSTALL_DETAIL = '安装更新前是否保存这些修改?'
const QUIT_INSTALL_DETAIL = '退出并安装更新前是否保存这些修改?'
const OFFLINE_MESSAGE = '当前离线,已保留当前版本;联网后会自动检查更新'

function offlineMessage(): string {
  return OFFLINE_MESSAGE
}

function defaultScheduleRetry(run: () => void, delayMs: number): () => void {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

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
  let metadataValidator:
    | ((info: unknown, currentVersion: string) => UpdateMetadataValidation)
    | null = null
  let reportedOnline: boolean | null = null
  let checkFailureCount = 0
  let downloadFailureCount = 0
  let retryTimerCancel: (() => void) | null = null
  let retryKind: 'check' | 'download' | null = null
  let downloadManual = false

  function preferencesSnapshot() {
    return {
      autoCheck: options.preferences.getAutoCheckUpdate(),
      autoDownload: options.preferences.getAutoUpdate(),
      installOnQuit: options.preferences.getAutoInstallOnQuit(),
      skippedVersion: options.preferences.getSkippedUpdateVersion()
    }
  }

  function isOnline(): boolean {
    return reportedOnline ?? options.isOnline?.() ?? true
  }

  function clearRetry(kind?: 'check' | 'download'): void {
    if (kind && retryKind !== kind) return
    retryTimerCancel?.()
    retryTimerCancel = null
    retryKind = null
  }

  function scheduleRetry(kind: 'check' | 'download', attempt: number): void {
    clearRetry()
    if (kind === 'check' && !options.preferences.getAutoCheckUpdate()) return
    if (kind === 'download' && !options.preferences.getAutoUpdate()) return
    if (kind === 'download' && !isOnline()) return
    const delay = (options.retryDelayMs ?? updateRetryDelayMs)(attempt)
    const schedule = options.scheduleRetry ?? defaultScheduleRetry
    retryKind = kind
    retryTimerCancel = schedule(() => {
      retryTimerCancel = null
      retryKind = null
      if (kind === 'check') {
        if (!options.preferences.getAutoCheckUpdate()) return
        if (installing || status === 'installing' || status === 'checking' || status === 'downloading' || status === 'downloaded' || status === 'available') {
          return
        }
        void check({ manual: false })
        return
      }
      if (!options.preferences.getAutoUpdate()) return
      if (!availableVersion || installing || status === 'installing' || status === 'downloading' || status === 'downloaded') {
        return
      }
      void startDownload(false)
    }, delay)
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
    checkFailureCount = 0
    clearRetry('check')
    const autoUpdate = options.preferences.getAutoUpdate()
    emitAvailable(manual, version)
    if (autoUpdate) {
      void startDownload(false)
    }
  }

  function emitMetadataFallback(manual: boolean, reason: string): void {
    status = 'error'
    availableVersion = null
    releaseNotes = null
    lastError = reason
    lastErrorStage = 'check'
    checkFailureCount += 1
    options.emitEvent({
      type: 'metadata-fallback',
      manual,
      reason,
      preferences: preferencesSnapshot()
    })
    if (!manual) scheduleRetry('check', checkFailureCount)
    else clearRetry('check')
  }

  function handleUpToDate(latestVersion: string, manual: boolean): void {
    status = 'idle'
    availableVersion = null
    lastError = null
    lastErrorStage = null
    checkFailureCount = 0
    clearRetry('check')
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
    checkFailureCount += 1
    options.emitEvent({
      type: 'check-failed',
      manual,
      error: lastError,
      preferences: preferencesSnapshot()
    })
    if (!manual) scheduleRetry('check', checkFailureCount)
    else clearRetry('check')
  }

  function handleOffline(manual: boolean): void {
    checkedOnce = true
    status = 'offline'
    availableVersion = null
    lastError = offlineMessage()
    lastErrorStage = 'check'
    clearRetry('check')
    options.emitEvent({
      type: 'offline',
      manual,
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
    downloadFailureCount = 0
    clearRetry('download')
    quitInstallArmed = options.preferences.getAutoInstallOnQuit()
    options.emitEvent({ type: 'downloaded', version, preferences: preferencesSnapshot() })
  }

  function handleDownloadFailed(error: unknown): void {
    const current = ensureAdapter()
    if (current.isCancellationError(error)) {
      status = 'available'
      quitInstallArmed = false
      downloadFailureCount = 0
      clearRetry('download')
      options.cleanupDownload?.('download-canceled')
      options.emitEvent({ type: 'download-canceled', preferences: preferencesSnapshot() })
      return
    }
    status = 'error'
    lastError = readableUpdaterError(error, 'download')
    lastErrorStage = 'download'
    quitInstallArmed = false
    const message = error instanceof Error ? error.message : String(error ?? '')
    if (/checksum|sha512|integrity/i.test(message)) {
      options.cleanupDownload?.('checksum-failed')
    } else {
      options.cleanupDownload?.('download-failed')
    }
    options.emitEvent({
      type: 'download-failed',
      version: availableVersion,
      error: lastError,
      manual: downloadManual,
      preferences: preferencesSnapshot()
    })
    downloadFailureCount += 1
    if (isOnline()) scheduleRetry('download', downloadFailureCount)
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
          handleAvailableInfo(info, manualCheck)
        }
      },
      onUpdateNotAvailable: (info) => {
        if (status !== 'checking') return
        const releaseTag = (info as Record<string, unknown> | null | undefined)?.tag
        if (isReleaseTagNewerThanVersion(releaseTag, options.currentVersion())) {
          emitMetadataFallback(manualCheck, UPDATE_VERSION_NOT_INCREASED_REASON)
          return
        }
        handleUpToDate(info.version, manualCheck)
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
        if (status === 'checking') {
          if (!isOnline()) {
            handleOffline(manualCheck)
            return
          }
          const metadataReason = metadataFallbackReason(error)
          if (metadataReason) {
            emitMetadataFallback(manualCheck, metadataReason)
            return
          }
          handleCheckFailed(error, manualCheck)
        } else if (status === 'downloading') handleDownloadFailed(error)
        else if (status === 'installing') failActiveInstall(error)
      }
    }
  }

  function attachAdapter(next: UpdaterAdapter): UpdaterAdapter {
    unsubscribe?.()
    adapter = next
    adapter.autoDownload = false
    adapter.autoInstallOnAppQuit = false
    metadataValidator = next.validateUpdaterMetadata ?? null
    unsubscribe = next.subscribe(handlerSet())
    return next
  }

  function ensureAdapter(): UpdaterAdapter {
    return adapter ?? attachAdapter(options.createAdapter())
  }

  function validate(info: unknown, currentVersion: string): UpdateMetadataValidation {
    const validator = metadataValidator ?? options.validateMetadata ?? defaultMetadataValidator
    return validator(info, currentVersion)
  }

  function handleAvailableInfo(
    info: { version?: string; releaseNotes?: unknown },
    manual: boolean
  ): void {
    const check = validate(info, options.currentVersion())
    if (!check.valid) {
      emitMetadataFallback(manual, check.reason ?? UPDATE_METADATA_FALLBACK_REASON)
      return
    }
    handleAvailable(info.version!, manual, info.releaseNotes)
  }

  async function startDownload(manual: boolean): Promise<void> {
    const version = availableVersion
    if (!version) return
    const current = ensureAdapter()
    clearRetry('download')
    downloadManual = manual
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

    if (!isOnline() && !manual) {
      handleOffline(false)
      return
    }
    if (!manual && retryKind === 'check' && retryTimerCancel) return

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
    if (!isOnline()) {
      checkedOnce = true
      handleOffline(manual)
      return
    }

    const token = ++checkToken
    if (manual) clearRetry('check')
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
      if (!result) {
        handleCheckFailed(new Error('updater unavailable'), manualCheck)
        return
      }
      const info = result.updateInfo
      const version = typeof info?.version === 'string' ? info.version : ''
      if (result.isUpdateAvailable) {
        const validation = validate(info, options.currentVersion())
        if (!validation.valid) {
          emitMetadataFallback(
            manualCheck,
            validation.reason ?? UPDATE_METADATA_FALLBACK_REASON
          )
          return
        }
        if (shouldSuppressSkippedVersion(manualCheck, version)) {
          handleUpToDate(version, manualCheck)
          return
        }
        handleAvailable(version, manualCheck, info.releaseNotes)
        return
      }
      const releaseTag = (info as Record<string, unknown> | null | undefined)?.tag
      if (isReleaseTagNewerThanVersion(releaseTag, options.currentVersion())) {
        emitMetadataFallback(manualCheck, UPDATE_VERSION_NOT_INCREASED_REASON)
        return
      }
      handleUpToDate(version || options.currentVersion(), manualCheck)
    } catch (error) {
      if (token !== checkToken || status !== 'checking') return
      if (!isOnline()) {
        handleOffline(manualCheck)
        return
      }
      const metadataReason = metadataFallbackReason(error)
      if (metadataReason) {
        emitMetadataFallback(manualCheck, metadataReason)
        return
      }
      handleCheckFailed(error, manualCheck)
    }
  }

  function choose(choice: UpdaterChoice): void {
    if (!availableVersion) return
    if (choice === 'later') {
      if (options.preferences.getAutoUpdate()) options.preferences.setAutoUpdate(false)
      clearRetry('download')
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
    void startDownload(true)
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
    if (!enabled) clearRetry('check')
    if (enabled && checkFailureCount > 0) scheduleRetry('check', checkFailureCount)
    options.emitEvent({ type: 'preferences-changed', preferences: preferencesSnapshot() })
  }

  function setAutoInstallOnQuit(enabled: boolean): void {
    options.preferences.setAutoInstallOnQuit(enabled)
    if (enabled && status === 'downloaded') quitInstallArmed = true
    if (!enabled) quitInstallArmed = false
    if (!enabled) clearRetry('download')
    if (enabled && downloadFailureCount > 0) scheduleRetry('download', downloadFailureCount)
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
    clearRetry('download')
    void startDownload(true)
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
    const paths = options.paths?.() ?? { cache: '', log: '' }
    return {
      status,
      currentVersion: options.currentVersion(),
      availableVersion,
      releaseNotes,
      error: lastError,
      offline: !isOnline() || status === 'offline',
      paths,
      preferences: {
        ...preferences,
        installOnQuit: preferences.installOnQuit || quitInstallArmed
      }
    }
  }

  function replaceAdapter(next: UpdaterAdapter): void {
    attachAdapter(next)
  }

  function handleNetworkChange(online: boolean): void {
    const wasOnline = reportedOnline
    reportedOnline = online
    if (!online) {
      clearRetry()
      if (
        !installing &&
        status !== 'installing' &&
        status !== 'downloaded' &&
        status !== 'available' &&
        status !== 'downloading'
      ) {
        handleOffline(false)
      }
      return
    }
    if (wasOnline === false || status === 'offline') {
      clearRetry()
      options.emitEvent({
        type: 'network-restored',
        preferences: preferencesSnapshot()
      })
      if (!options.preferences.getAutoCheckUpdate()) {
        if (status === 'offline') {
          status = 'idle'
          lastError = null
          lastErrorStage = null
        }
        return
      }
      if (status === 'offline' || status === 'error') {
        void check({ manual: false })
      } else if (status === 'available' && availableVersion && options.preferences.getAutoUpdate()) {
        void startDownload(false)
      }
    }
  }

  function dispose(): void {
    clearRetry()
    unsubscribe?.()
    unsubscribe = null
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
    handleNetworkChange,
    getSnapshot,
    replaceAdapter,
    dispose
  }
}
