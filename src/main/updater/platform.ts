export interface AutoUpdatePlatformContext {
  isPackaged: boolean
  platform: NodeJS.Platform
  appImagePath?: string
  portableExecutableFile?: string
}

/**
 * 自动更新仅在打包版 Windows NSIS 与 Linux AppImage 下启用。
 * 开发/未打包、macOS、Linux 非 AppImage(含 .deb)走现有 GitHub 检查器。
 */
export function isAutoUpdateSupported(context: AutoUpdatePlatformContext): boolean {
  if (!context.isPackaged) return false
  if (context.platform === 'win32') return !context.portableExecutableFile
  if (context.platform === 'linux') {
    return typeof context.appImagePath === 'string' && context.appImagePath.trim().length > 0
  }
  return false
}
