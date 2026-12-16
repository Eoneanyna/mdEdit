// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { isAutoUpdateSupported } from './platform'

describe('自动更新平台门控', () => {
  it('仅打包版 Windows NSIS 启用', () => {
    expect(isAutoUpdateSupported({ isPackaged: true, platform: 'win32' })).toBe(true)
    expect(
      isAutoUpdateSupported({
        isPackaged: true,
        platform: 'win32',
        portableExecutableFile: 'C:/tmp/mdEdit.exe'
      })
    ).toBe(false)
  })

  it('仅打包版且检测到 APPIMAGE 的 Linux 启用', () => {
    expect(
      isAutoUpdateSupported({
        isPackaged: true,
        platform: 'linux',
        appImagePath: '/home/user/mdEdit.AppImage'
      })
    ).toBe(true)
    expect(isAutoUpdateSupported({ isPackaged: true, platform: 'linux' })).toBe(false)
    expect(
      isAutoUpdateSupported({ isPackaged: true, platform: 'linux', appImagePath: '   ' })
    ).toBe(false)
  })

  it('开发/未打包、macOS 与其他平台不启用', () => {
    expect(isAutoUpdateSupported({ isPackaged: false, platform: 'win32' })).toBe(false)
    expect(
      isAutoUpdateSupported({
        isPackaged: false,
        platform: 'linux',
        appImagePath: '/home/user/mdEdit.AppImage'
      })
    ).toBe(false)
    expect(isAutoUpdateSupported({ isPackaged: true, platform: 'darwin' })).toBe(false)
    expect(isAutoUpdateSupported({ isPackaged: true, platform: 'freebsd' })).toBe(false)
  })
})
