import { autoUpdater } from 'electron-updater'
import { CancellationError, CancellationToken, type ProgressInfo } from 'builder-util-runtime'
import type { UpdateMetadataValidation } from '@shared/update'

export interface UpdaterVersionInfo {
  version: string
  releaseNotes?: unknown
  [key: string]: unknown
}

export interface UpdaterCheckOutcome {
  isUpdateAvailable: boolean
  updateInfo: UpdaterVersionInfo
}

export interface UpdaterEventHandlers {
  onChecking?: () => void
  onUpdateAvailable?: (info: UpdaterVersionInfo) => void
  onUpdateNotAvailable?: (info: UpdaterVersionInfo) => void
  onDownloadProgress?: (info: { version: string | null; percent: number }) => void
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
  downloadUpdate(cancellationToken?: CancellationToken): Promise<unknown>
  isCancellationError(error: unknown): boolean
  /** 返回 false 表示安装未启动;electron-updater 会通过 error 事件报告失败 */
  quitAndInstall(): boolean
  subscribe(handlers: UpdaterEventHandlers): () => void
  /** 可选:供测试桩注入元数据校验;真实适配器使用共享校验。 */
  validateUpdaterMetadata?: (
    info: unknown,
    currentVersion: string
  ) => UpdateMetadataValidation
}

export function createElectronUpdaterAdapter(): UpdaterAdapter {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  autoUpdater.logger = null

  let installAttempt: { failed: boolean } | null = null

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
        updateInfo: result.updateInfo as unknown as UpdaterVersionInfo
      }
    },
    async downloadUpdate(cancellationToken?: CancellationToken): Promise<unknown> {
      return autoUpdater.downloadUpdate(cancellationToken)
    },
    isCancellationError(error: unknown): boolean {
      return error instanceof CancellationError
    },
    quitAndInstall(): boolean {
      const attempt = { failed: false }
      installAttempt = attempt
      try {
        autoUpdater.quitAndInstall(true, true)
      } catch {
        attempt.failed = true
      } finally {
        if (installAttempt === attempt) installAttempt = null
      }
      return !attempt.failed
    },
    subscribe(handlers: UpdaterEventHandlers): () => void {
      const onChecking = (): void => handlers.onChecking?.()
      const onUpdateAvailable = (info: { version: string }): void =>
        handlers.onUpdateAvailable?.(info as unknown as UpdaterVersionInfo)
      const onUpdateNotAvailable = (info: { version: string }): void =>
        handlers.onUpdateNotAvailable?.({ version: info.version })
      const onDownloadProgress = (info: ProgressInfo): void => {
        handlers.onDownloadProgress?.({
          version: autoUpdater.currentVersion?.version ?? null,
          percent: info.percent
        })
      }
      const onUpdateDownloaded = (info: {
        version: string
        releaseNotes?: unknown
      }): void => handlers.onUpdateDownloaded?.(info)
      const onError = (error: unknown): void => {
        // electron-updater 不抛异常,安装失败只发 error;记录到当前安装尝试
        if (installAttempt) installAttempt.failed = true
        handlers.onError?.(error)
      }

      autoUpdater.on('checking-for-update', onChecking)
      autoUpdater.on('update-available', onUpdateAvailable)
      autoUpdater.on('update-not-available', onUpdateNotAvailable)
      autoUpdater.on('download-progress', onDownloadProgress)
      autoUpdater.on('update-downloaded', onUpdateDownloaded)
      autoUpdater.on('error', onError)

      return () => {
        autoUpdater.removeListener('checking-for-update', onChecking)
        autoUpdater.removeListener('update-available', onUpdateAvailable)
        autoUpdater.removeListener('update-not-available', onUpdateNotAvailable)
        autoUpdater.removeListener('download-progress', onDownloadProgress)
        autoUpdater.removeListener('update-downloaded', onUpdateDownloaded)
        autoUpdater.removeListener('error', onError)
      }
    }
  }
}
