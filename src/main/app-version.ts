import { app } from 'electron'
import pkg from '../../package.json'

/**
 * 应用版本号。打包后以 Electron 读取的应用元数据为准；
 * 未打包运行(开发服务器与 e2e)时 app.getVersion() 是 Electron 自身版本,
 * 回落到 package.json,保证界面与检查更新看到的是同一个应用版本。
 */
export function appVersion(): string {
  return app.isPackaged ? app.getVersion() : pkg.version
}
