import { app, BrowserWindow } from 'electron'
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
import { isAutoUpdateSupported } from './platform'
import { scheduleStartupUpdateCheck } from './startup'

export const STARTUP_UPDATE_CHECK_DELAY_MS = 3_000

interface TestLog {
  check: number
  download: number
  quitAndInstall: number
  stopRag: number
}

interface TestUpdaterStub extends UpdaterAdapter {
  setAvailableVersion(version: string | null): void
  failNextDownload(message: string): void
  failNextCheck(message: string): void
  failNextInstall(message: string): void
}

let controller: UpdaterController | null = null
let testSupported: boolean | null = null
let testStub: TestUpdaterStub | null = null
let testLog: TestLog | null = null
let testEvents: string[] = []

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
        handlers?.onUpdateAvailable?.({ version: availableVersion })
        return { isUpdateAvailable: true, updateInfo: { version: availableVersion } }
      }
      const current = appVersion()
      handlers?.onUpdateNotAvailable?.({ version: current })
      return { isUpdateAvailable: false, updateInfo: { version: current } }
    },
    async downloadUpdate(): Promise<unknown> {
      if (testLog) testLog.download += 1
      await Promise.resolve()
      if (nextDownloadError) {
        const error = new Error(nextDownloadError)
        nextDownloadError = null
        handlers?.onError?.(error)
        throw error
      }
      const version = availableVersion ?? appVersion()
      handlers?.onUpdateDownloaded?.({ version })
      return []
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
      setAutoUpdate: store.setAutoUpdate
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
  return scheduleStartupUpdateCheck(() => {
    const updater = getUpdaterController()
    if (updater.hasChecked()) return
    return updater.check({ manual: false })
  }, delayMs)
}

export function installUpdaterTestHooks(): void {
  if (!process.argv.includes(TEST_HOOKS_FLAG)) return
  const hooks = {
    enable: (availableVersion: string | null): void => {
      testSupported = true
      testLog = { check: 0, download: 0, quitAndInstall: 0, stopRag: 0 }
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
    getCalls: (): TestLog & { events: string[] } => ({
      ...(testLog ?? { check: 0, download: 0, quitAndInstall: 0, stopRag: 0 }),
      events: [...testEvents]
    }),
    getState: (): AutoUpdateSnapshot => getUpdaterController().getSnapshot()
  }
  Object.assign(globalThis as unknown as Record<string, unknown>, {
    __mdeditUpdaterTest: hooks
  })
  const testVersion = process.env.MDEDIT_UPDATER_TEST_VERSION
  if (testVersion !== undefined) hooks.enable(testVersion.trim() || null)
}
