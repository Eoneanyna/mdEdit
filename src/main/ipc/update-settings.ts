import { ipcMain } from 'electron'
import { guard } from './guard'
import { getUpdaterController } from '../updater/runtime'

export function registerUpdateSettingsIpc(): void {
  ipcMain.handle('update:auto-cancel-download', () =>
    guard(() => {
      getUpdaterController().cancelDownload()
      return null
    })
  )

  ipcMain.handle('update:auto-skip-version', () =>
    guard(() => {
      getUpdaterController().skipVersion()
      return null
    })
  )

  ipcMain.handle('update:auto-set-check', (_event, enabled: boolean) =>
    guard(() => {
      getUpdaterController().setAutoCheckUpdate(enabled === true)
      return null
    })
  )

  ipcMain.handle('update:auto-set-install-quit', (_event, enabled: boolean) =>
    guard(() => {
      getUpdaterController().setAutoInstallOnQuit(enabled === true)
      return null
    })
  )

  ipcMain.handle('update:auto-network', (_event, online: boolean) =>
    guard(() => {
      getUpdaterController().handleNetworkChange(online === true)
      return null
    })
  )
}
