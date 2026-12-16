import { autoUpdater } from 'electron-updater'

export interface UpdaterVersionInfo {
  version: string
}

export interface UpdaterCheckOutcome {
  isUpdateAvailable: boolean
  updateInfo: UpdaterVersionInfo
}

export interface UpdaterEventHandlers {
  onChecking?: () => void
  onUpdateAvailable?: (info: UpdaterVersionInfo) => void
  onUpdateNotAvailable?: (info: UpdaterVersionInfo) => void
  onUpdateDownloaded?: (info: UpdaterVersionInfo) => void
  onError?: (error: unknown) => void
}

/**
 * 主进程使用的最小更新器接口。真实实现包装 electron-updater,
 * 单测与 E2E 可注入桩替换,不会触发真实网络或安装。
 */
export interface UpdaterAdapter {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  checkForUpdates(): Promise<UpdaterCheckOutcome | null | undefined>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(): void
  subscribe(handlers: UpdaterEventHandlers): () => void
}

export function createElectronUpdaterAdapter(): UpdaterAdapter {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  autoUpdater.logger = null

  return {
    get autoDownload(): boolean {
      return autoUpdater.autoDownload
    },
    set autoDownload(value: boolean) {
      autoUpdater.autoDownload = value
    },
    get autoInstallOnAppQuit(): boolean {
      return autoUpdater.autoInstallOnAppQuit
    },
    set autoInstallOnAppQuit(value: boolean) {
      autoUpdater.autoInstallOnAppQuit = value
    },
    async checkForUpdates(): Promise<UpdaterCheckOutcome | null> {
      const result = await autoUpdater.checkForUpdates()
      if (!result) return null
      return {
        isUpdateAvailable: result.isUpdateAvailable,
        updateInfo: { version: result.updateInfo.version }
      }
    },
    async downloadUpdate(): Promise<unknown> {
      return autoUpdater.downloadUpdate()
    },
    quitAndInstall(): void {
      autoUpdater.quitAndInstall(true, true)
    },
    subscribe(handlers: UpdaterEventHandlers): () => void {
      const onChecking = (): void => handlers.onChecking?.()
      const onUpdateAvailable = (info: { version: string }): void =>
        handlers.onUpdateAvailable?.({ version: info.version })
      const onUpdateNotAvailable = (info: { version: string }): void =>
        handlers.onUpdateNotAvailable?.({ version: info.version })
      const onUpdateDownloaded = (info: { version: string }): void =>
        handlers.onUpdateDownloaded?.({ version: info.version })
      const onError = (error: unknown): void => handlers.onError?.(error)

      autoUpdater.on('checking-for-update', onChecking)
      autoUpdater.on('update-available', onUpdateAvailable)
      autoUpdater.on('update-not-available', onUpdateNotAvailable)
      autoUpdater.on('update-downloaded', onUpdateDownloaded)
      autoUpdater.on('error', onError)

      return () => {
        autoUpdater.removeListener('checking-for-update', onChecking)
        autoUpdater.removeListener('update-available', onUpdateAvailable)
        autoUpdater.removeListener('update-not-available', onUpdateNotAvailable)
        autoUpdater.removeListener('update-downloaded', onUpdateDownloaded)
        autoUpdater.removeListener('error', onError)
      }
    }
  }
}
