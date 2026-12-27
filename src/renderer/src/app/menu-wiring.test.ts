import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MenuChannel } from '@shared/ipc'
import { wireMenu, type MenuHandlers } from './menu-wiring'

type Listener = () => void

const listeners = new Map<MenuChannel, Listener[]>()

beforeEach(() => {
  listeners.clear()
  vi.stubGlobal('window', {
    api: {
      onMenu: (channel: MenuChannel, handler: Listener) => {
        const list = listeners.get(channel) ?? []
        list.push(handler)
        listeners.set(channel, list)
      },
      setAutoCheckUpdate: vi.fn(),
      chooseAutoUpdate: vi.fn(),
      setAutoInstallOnQuit: vi.fn()
    }
  })
})

function handlers(): MenuHandlers {
  return {
    newDocument: vi.fn(),
    openFileDialog: vi.fn(),
    openFolder: vi.fn(),
    save: vi.fn(),
    saveAs: vi.fn(),
    history: vi.fn(),
    previewLink: vi.fn(),
    exportAs: vi.fn(),
    toggleOutline: vi.fn(),
    toggleSidebar: vi.fn(),
    toggleFocus: vi.fn(),
    quickOpen: vi.fn(),
    searchWorkspace: vi.fn(),
    toggleAi: vi.fn(),
    rewrite: vi.fn(),
    openFind: vi.fn(),
    checkUpdates: vi.fn(),
    setAutoCheckUpdate: vi.fn(),
    setAutoDownloadUpdate: vi.fn(),
    setAutoInstallOnQuit: vi.fn(),
    skipUpdateVersion: vi.fn(),
    tableInsert: vi.fn(),
    tableAlign: vi.fn(),
    preferences: {
      autoCheck: false,
      autoDownload: false,
      installOnQuit: false,
      skippedVersion: null
    }
  }
}

describe('F2 原生表格菜单通道接线', () => {
  it('四个表格通道分别转发到插入与左/中/右对齐', () => {
    const h = handlers()
    wireMenu(h)
    listeners.get('menu:table-insert')!.forEach((run) => run())
    listeners.get('menu:table-align-left')!.forEach((run) => run())
    listeners.get('menu:table-align-center')!.forEach((run) => run())
    listeners.get('menu:table-align-right')!.forEach((run) => run())
    expect(h.tableInsert).toHaveBeenCalledTimes(1)
    expect(h.tableAlign).toHaveBeenNthCalledWith(1, 'left')
    expect(h.tableAlign).toHaveBeenNthCalledWith(2, 'center')
    expect(h.tableAlign).toHaveBeenNthCalledWith(3, 'right')
  })
})
