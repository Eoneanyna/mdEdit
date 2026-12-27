import { BrowserWindow, ipcMain } from 'electron'
import type { ReadingProgress, TableMenuState, UpdaterChoice } from '@shared/ipc'
import { updateDocState } from './close-guard'
import { setTableMenuState } from '../menu'
import { guard } from './guard'
import { registerExternalIpc } from './external'
import { registerFileIpc } from './files'
import { registerHistoryIpc } from './history'
import { registerFsOpsIpc } from './fs-ops'
import { registerImageIpc } from './images'
import { watchFiles } from './watcher'
import { registerWorkspaceIpc } from './workspace'
import { takePendingFile } from '../pending-file'
import * as store from '../store'
import { registerAiIpc } from './ai'
import { registerUpdateSettingsIpc } from './update-settings'
import { checkForUpdates } from '../update-checker'
import { appVersion } from '../app-version'
import { getUpdaterController } from '../updater/runtime'

const APP_NAME = 'mdEdit'

function registerWindowIpc(): void {
  // 标题栏展示当前文件名,未保存时前置圆点标记
  ipcMain.on('window:document-state', (event, fileName: string | null, dirty: boolean, unsavedNames?: string[]) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return
    window.setTitle(fileName ? `${dirty ? '● ' : ''}${fileName} — ${APP_NAME}` : APP_NAME)
    // 标题反映当前文档，关窗和重启更新则必须保护整个窗口。
    updateDocState(window, unsavedNames?.join('、') || fileName, dirty || !!unsavedNames?.length)
  })

  // 渲染层同步当前文档/选区是否允许使用表格菜单（.txt 纯文本时置灰）
  ipcMain.on('window:table-menu-state', (_event, state: TableMenuState) => {
    if (!state || typeof state !== 'object') return
    setTableMenuState(state)
  })

  ipcMain.on('file:watch', (event, filePaths: string[] | null) => {
    void watchFiles(filePaths, event.sender)
  })

  ipcMain.handle('file:recent', () => store.getRecentFiles())

  ipcMain.handle('app:get-autosave', () => store.getAutoSave())

  ipcMain.handle('app:get-version', () => appVersion())

  ipcMain.handle('update:check', () => checkForUpdates())

  ipcMain.handle('update:auto-supported', () => getUpdaterController().isSupported())

  ipcMain.handle('update:auto-check', (_event, manual: boolean) =>
    guard(async () => {
      await getUpdaterController().check({ manual: manual === true })
      return null
    })
  )

  ipcMain.handle('update:auto-choose', (_event, choice: UpdaterChoice) =>
    guard(() => {
      getUpdaterController().choose(choice)
      return null
    })
  )

  ipcMain.handle('update:auto-retry-download', () =>
    guard(() => {
      getUpdaterController().retryDownload()
      return null
    })
  )

  ipcMain.handle('update:auto-install-now', () =>
    guard(() => getUpdaterController().installNow())
  )

  ipcMain.handle('update:auto-install-on-quit', () =>
    guard(() => {
      getUpdaterController().installOnQuit()
      return null
    })
  )

  ipcMain.handle('update:auto-state', () => getUpdaterController().getSnapshot())

  ipcMain.handle('app:take-pending-file', () => takePendingFile())

  ipcMain.handle('app:get-reading-progress', (_event, filePath: string) =>
    store.getReadingProgress(filePath)
  )

  ipcMain.handle(
    'app:set-reading-progress',
    (_event, filePath: string, progress: ReadingProgress) => {
      store.setReadingProgress(filePath, progress)
    }
  )
}

export function registerIpc(): void {
  registerFileIpc()
  registerHistoryIpc()
  registerWorkspaceIpc()
  registerExternalIpc()
  registerFsOpsIpc()
  registerImageIpc()
  registerUpdateSettingsIpc()
  registerWindowIpc()
  registerAiIpc()
}

