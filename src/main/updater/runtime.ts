import { app, BrowserWindow, net } from 'electron'
import { join } from 'node:path'
import { CancellationToken, CancellationError } from 'builder-util-runtime'
import { TEST_HOOKS_FLAG } from '@shared/ipc'
import { validateUpdateMetadata, type AutoUpdateSnapshot, type UpdaterEvent } from '@shared/update'
import { UPDATER_DEV_CACHE_DIR_NAME, updateRetryDelayMs } from '@shared/update-schedule'
import * as store from '../store'
import { appVersion } from '../app-version'
import { clearWindowCloseConfirmation, confirmWindowCanClose } from '../ipc/close-guard'
import { stopRagProcess } from '../ai/rag-process'
import {
  createElectronUpdaterAdapter,
  type UpdaterAdapter,
  type UpdaterCheckOutcome,
  type UpdaterEventHandlers
} from './adapter'
import { createUpdaterController, type UpdaterController } from './controller'
import { createUpdateScheduler } from './scheduler'
import { isAutoUpdateSupported } from './platform'
import { scheduleStartupUpdateCheck } from './startup'
import {
  createUpdateMaintenance,
  defaultMaintenancePaths,
  resolveUpdaterCacheDir,
  type UpdateMaintenance,
  type UpdateCleanupReason
} from './maintenance'

export const STARTUP_UPDATE_CHECK_DELAY_MS = 3_000
const TEST_PLATFORM_ENV = 'MDEDIT_UPDATER_TEST_PLATFORM'

interface TestLog {
  check: number
  download: number
  quitAndInstall: number
  stopRag: number
  downloadProgress: number
}

interface TestUpdaterStub extends UpdaterAdapter {
  setAvailableVersion(version: string | null): void
  failNextDownload(message: string): void
  failNextCheck(message: string): void
  failChecks(count: number, message: string): void
  failNextInstall(message: string): void
  emitDownloadProgress(percent: number): void
  setAvailableMetadata(metadata: unknown | null): void
}

let controller: UpdaterController | null = null
let testPlatform: NodeJS.Platform | null = null
let testStub: TestUpdaterStub | null = null
let testLog: TestLog | null = null
let testEvents: string[] = []
let testCancelDownload: (() => void) | null = null
let testOnline: boolean | null = null
let testRetryDelays: number[] | null = null
let maintenanceOverride: UpdateMaintenance | null = null
let testSkipStartup = false

function getMaintenance(): UpdateMaintenance {
  if (maintenanceOverride) return maintenanceOverride
  const userDataDir = app.getPath('userData')
  const cacheDir = resolveUpdaterCacheDir({
    isPackaged: app.isPackaged,
    platform: process.platform,
    resourcesPath: process.resourcesPath,
    appName: app.getName(),
    userDataDir
  })
  maintenanceOverride = createUpdateMaintenance(
    defaultMaintenancePaths({ userDataDir, cacheDir })
  )
  return maintenanceOverride
}

function broadcast(event: UpdaterEvent): void {
  getMaintenance().log(event)
  if (testLog) testEvents.push(event.type)
  if (event.type === 'install-failed') {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) clearWindowCloseConfirmation(window)
    }
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('update:auto-event', event)
  }
}

function createTestUpdaterStub(initialVersion: string | null): TestUpdaterStub {
  let availableVersion = initialVersion
  let handlers: UpdaterEventHandlers | null = null
  let nextDownloadError: string | null = null
  let checkFailuresRemaining = 0
  let checkFailureMessage = ''
  let nextInstallError: string | null = null
  let nextDownloadCancel = false
  let metadataOverride: unknown | null = null
  testCancelDownload = () => {
    nextDownloadCancel = true
  }

  return {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    subscribe(next: UpdaterEventHandlers): () => void {
      handlers = next
      return () => {
        if (handlers === next) handlers = null
      }
    },
    async checkForUpdates(): Promise<UpdaterCheckOutcome> {
      if (testLog) testLog.check += 1
      handlers?.onChecking?.()
      await Promise.resolve()
      if (checkFailuresRemaining > 0) {
        checkFailuresRemaining -= 1
        const error = new Error(checkFailureMessage)
        handlers?.onError?.(error)
        throw error
      }
      if (availableVersion) {
        const updateInfo = (metadataOverride ?? defaultUpdateInfo(availableVersion)) as {
          version: string
          releaseNotes?: unknown
          [key: string]: unknown
        }
        handlers?.onUpdateAvailable?.(updateInfo)
        return { isUpdateAvailable: true, updateInfo }
      }
      const current = appVersion()
      handlers?.onUpdateNotAvailable?.({ version: current })
      return { isUpdateAvailable: false, updateInfo: { version: current } }
    },
    async downloadUpdate(cancellationToken?: CancellationToken): Promise<unknown> {
      if (testLog) testLog.download += 1
      await new Promise<void>((resolve, reject) => {
        if (cancellationToken) {
          const poll = setInterval(() => {
            if (!cancellationToken.cancelled) return
            clearInterval(poll)
            reject(new CancellationError())
          }, 5)
          setTimeout(() => clearInterval(poll), 60)
        }
        setTimeout(() => {
          if (nextDownloadCancel) {
            nextDownloadCancel = false
            handlers?.onDownloadProgress?.({ version: availableVersion, percent: 10 })
            reject(new CancellationError())
            return
          }
          if (cancellationToken?.cancelled) return
          if (nextDownloadError) {
            const error = new Error(nextDownloadError)
            nextDownloadError = null
            handlers?.onError?.(error)
            reject(error)
            return
          }
          handlers?.onDownloadProgress?.({ version: availableVersion, percent: 100 })
          handlers?.onUpdateDownloaded?.({ version: availableVersion ?? appVersion() })
          resolve()
        }, 30)
      })
      return []
    },
    isCancellationError(error: unknown): boolean {
      return error instanceof CancellationError
    },
    quitAndInstall(): boolean {
      if (testLog) testLog.quitAndInstall += 1
      if (nextInstallError) {
        const error = new Error(nextInstallError)
        nextInstallError = null
        handlers?.onError?.(error)
        return false
      }
      return true
    },
    setAvailableVersion(version: string | null): void {
      availableVersion = version
    },
    failNextDownload(message: string): void {
      nextDownloadError = message
    },
    failNextCheck(message: string): void {
      checkFailuresRemaining = 1
      checkFailureMessage = message
    },
    failChecks(count: number, message: string): void {
      checkFailuresRemaining = Math.max(0, Math.floor(count))
      checkFailureMessage = message
    },
    failNextInstall(message: string): void {
      nextInstallError = message
    },
    emitDownloadProgress(percent: number): void {
      if (testLog) testLog.downloadProgress += 1
      handlers?.onDownloadProgress?.({ version: availableVersion, percent })
    },
    setAvailableMetadata(metadata: unknown | null): void {
      metadataOverride = metadata
    }
  }
}

function defaultUpdateInfo(version: string): {
  version: string
  releaseNotes: string
  files: Array<{ url: string; sha512: string; size: number }>
  path: string
  sha512: string
  releaseDate: string
} {
  const fileName =
    effectivePlatform() === 'linux'
      ? `mdEdit-${version}-linux-x64.AppImage`
      : `mdEdit-${version}-win-x64.exe`
  const sha512 = 'dGVzdC1zaGE1MTItZm9yLW1kZWRpdC11cGRhdGVy'
  return {
    version,
    releaseNotes: `mdEdit ${version}\n\n- 支持发布说明预览。`,
    files: [{ url: fileName, sha512, size: 1024 }],
    path: fileName,
    sha512,
    releaseDate: '2026-12-16T00:00:00.000Z'
  }
}

function effectivePlatform(): NodeJS.Platform {
  return testPlatform ?? process.platform
}

function resolveTestPlatform(): NodeJS.Platform {
  const configured = process.env[TEST_PLATFORM_ENV]?.trim()
  if (configured === 'win32' || configured === 'linux' || configured === 'darwin') {
    return configured
  }
  return process.platform === 'linux' ? 'linux' : 'win32'
}

function platformSupported(): boolean {
  if (testPlatform) {
    return isAutoUpdateSupported({
      isPackaged: true,
      platform: testPlatform,
      appImagePath: testPlatform === 'linux' ? 'mdEdit-test.AppImage' : undefined
    })
  }
  return isAutoUpdateSupported({
    isPackaged: app.isPackaged,
    platform: process.platform,
    appImagePath: process.env.APPIMAGE,
    portableExecutableFile: process.env.PORTABLE_EXECUTABLE_FILE
  })
}

export function getUpdaterController(): UpdaterController {
  if (controller) return controller
  controller = createUpdaterController({
    createAdapter: createElectronUpdaterAdapter,
    isSupported: platformSupported,
    isOnline: () => {
      if (testOnline !== null) return testOnline
      try {
        return net.isOnline()
      } catch {
        return true
      }
    },
    validateMetadata: (info, currentVersion) =>
      validateUpdateMetadata(info, currentVersion, effectivePlatform()),
    currentVersion: appVersion,
    preferences: {
      getAutoUpdate: store.getAutoUpdate,
      setAutoUpdate: store.setAutoUpdate,
      getAutoCheckUpdate: store.getAutoCheckUpdate,
      setAutoCheckUpdate: store.setAutoCheckUpdate,
      getAutoInstallOnQuit: store.getAutoInstallOnQuit,
      setAutoInstallOnQuit: store.setAutoInstallOnQuit,
      getSkippedUpdateVersion: store.getSkippedUpdateVersion,
      setSkippedUpdateVersion: store.setSkippedUpdateVersion
    },
    emitEvent: broadcast,
    confirmClose: async (detail) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed()) continue
        if (!(await confirmWindowCanClose(window, { detail }))) return false
      }
      return true
    },
    stopRag: async () => {
      if (testLog) testLog.stopRag += 1
      await stopRagProcess()
    },
    cleanupDownload: (reason) => {
      getMaintenance().cleanupIncomplete(reason)
    },
    retryDelayMs: (failureCount) => {
      if (testRetryDelays && testRetryDelays.length > 0) {
        return testRetryDelays[Math.min(failureCount - 1, testRetryDelays.length - 1)]
      }
      return updateRetryDelayMs(failureCount)
    },
    paths: () => ({
      cache: getMaintenance().paths.cacheDir,
      log: getMaintenance().paths.logFile
    })
  })
  return controller
}

export function startStartupUpdateCheck(
  delayMs: number = STARTUP_UPDATE_CHECK_DELAY_MS
): () => void {
  if (testSkipStartup) return () => {}
  const updater = getUpdaterController()
  const maintenance = getMaintenance()
  maintenance.cleanupExpiredCache()
  maintenance.cleanupIncomplete('startup')
  const scheduler = createUpdateScheduler(() => updater.check({ manual: false }))
  return scheduleStartupUpdateCheck(() => {
    scheduler.tick()
    void updater.check({ manual: false })
  }, delayMs)
}

export function installUpdaterTestHooks(): void {
  if (!process.argv.includes(TEST_HOOKS_FLAG)) return
  const hooks = {
    enable: (availableVersion: string | null): void => {
      testPlatform = resolveTestPlatform()
      testLog = { check: 0, download: 0, quitAndInstall: 0, stopRag: 0, downloadProgress: 0 }
      testEvents = []
      testOnline = null
      testRetryDelays = null
      maintenanceOverride = createUpdateMaintenance(
        defaultMaintenancePaths({
          userDataDir: app.getPath('userData'),
          cacheDir: join(app.getPath('userData'), UPDATER_DEV_CACHE_DIR_NAME)
        })
      )
      testStub = createTestUpdaterStub(availableVersion)
      getUpdaterController().replaceAdapter(testStub)
    },
    setAvailableVersion: (version: string | null): void => {
      testStub?.setAvailableVersion(version)
    },
    failNextDownload: (message: string): void => {
      testStub?.failNextDownload(message)
    },
    failNextCheck: (message: string): void => {
      testStub?.failNextCheck(message)
    },
    failChecks: (count: number, message: string): void => {
      testStub?.failChecks(count, message)
    },
    failNextInstall: (message: string): void => {
      testStub?.failNextInstall(message)
    },
    setAutoCheckUpdate: (enabled: boolean): void => {
      getUpdaterController().setAutoCheckUpdate(enabled)
    },
    setAutoInstallOnQuit: (enabled: boolean): void => {
      getUpdaterController().setAutoInstallOnQuit(enabled)
    },
    skipVersion: (): void => {
      getUpdaterController().choose('later')
      getUpdaterController().skipVersion()
    },
    cancelDownload: (): void => {
      testCancelDownload?.()
      getUpdaterController().cancelDownload()
    },
    emitDownloadProgress: (percent: number): void => {
      testStub?.emitDownloadProgress(percent)
    },
    setAvailableMetadata: (metadata: unknown | null): void => {
      testStub?.setAvailableMetadata(metadata)
    },
    setOnline: (online: boolean): void => {
      testOnline = online
      getUpdaterController().handleNetworkChange(online)
    },
    setRetryDelays: (delays: number[]): void => {
      testRetryDelays = delays.filter((value) => Number.isFinite(value) && value > 0)
    },
    checkBackground: (): Promise<void> => getUpdaterController().check({ manual: false }),
    cleanupExpiredCache: (): number => getMaintenance().cleanupExpiredCache(),
    cleanupIncomplete: (reason: UpdateCleanupReason): number =>
      getMaintenance().cleanupIncomplete(reason),
    getPaths: (): { cache: string; log: string } => {
      const current = getMaintenance()
      return { cache: current.paths.cacheDir, log: current.paths.logFile }
    },
    getCalls: (): TestLog & { events: string[] } => ({
      ...(testLog ?? {
        check: 0,
        download: 0,
        quitAndInstall: 0,
        stopRag: 0,
        downloadProgress: 0
      }),
      events: [...testEvents]
    }),
    getState: (): AutoUpdateSnapshot => {
      return getUpdaterController().getSnapshot()
    }
  }
  Object.assign(globalThis as unknown as Record<string, unknown>, {
    __mdeditUpdaterTest: hooks
  })
  const testVersion = process.env.MDEDIT_UPDATER_TEST_VERSION
  if (testVersion !== undefined) {
    const normalized = testVersion.trim()
    testSkipStartup = process.env.MDEDIT_UPDATER_TEST_NO_STARTUP === '1'
    hooks.enable(normalized === 'none' ? null : normalized || null)
  }
}
