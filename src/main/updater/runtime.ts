import { app, BrowserWindow } from 'electron'
import { CancellationToken, CancellationError } from 'builder-util-runtime'
import { TEST_HOOKS_FLAG } from '@shared/ipc'
import type { AutoUpdateSnapshot, UpdaterEvent } from '@shared/update'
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

export const STARTUP_UPDATE_CHECK_DELAY_MS = 3_000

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
  failNextInstall(message: string): void
  emitDownloadProgress(percent: number): void
}

let controller: UpdaterController | null = null
let testSupported: boolean | null = null
let testStub: TestUpdaterStub | null = null
let testLog: TestLog | null = null
let testEvents: string[] = []
let testCancelDownload: (() => void) | null = null

function broadcast(event: UpdaterEvent): void {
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
  let nextCheckError: string | null = null
  let nextInstallError: string | null = null
  let nextDownloadCancel = false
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
      if (nextCheckError) {
        const error = new Error(nextCheckError)
        nextCheckError = null
        handlers?.onError?.(error)
        throw error
      }
      if (availableVersion) {
        handlers?.onUpdateAvailable?.({
          version: availableVersion,
          releaseNotes: `mdEdit ${availableVersion}\n\n- 支持发布说明预览。`
        })
        return {
          isUpdateAvailable: true,
          updateInfo: {
            version: availableVersion,
            releaseNotes: `mdEdit ${availableVersion}\n\n- 支持发布说明预览。`
          }
        }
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
      nextCheckError = message
    },
    failNextInstall(message: string): void {
      nextInstallError = message
    },
    emitDownloadProgress(percent: number): void {
      if (testLog) testLog.downloadProgress += 1
      handlers?.onDownloadProgress?.({ version: availableVersion, percent })
    }
  }
}

function platformSupported(): boolean {
  if (testSupported !== null) return testSupported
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
    }
  })
  return controller
}

export function startStartupUpdateCheck(
  delayMs: number = STARTUP_UPDATE_CHECK_DELAY_MS
): () => void {
  const updater = getUpdaterController()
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
      testSupported = true
      testLog = { check: 0, download: 0, quitAndInstall: 0, stopRag: 0, downloadProgress: 0 }
      testEvents = []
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
  if (testVersion !== undefined) hooks.enable(testVersion.trim() || null)
}
