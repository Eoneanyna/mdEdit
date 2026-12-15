/**
 * 菜单与全局快捷键接线:把主进程发来的 MenuChannel 映射到具体动作。
 * 只做转发,不实现业务逻辑,避免动作散落在各处重复注册。
 */

import type { MenuChannel } from '@shared/ipc'

export interface MenuHandlers {
  newDocument: (kind: 'markdown' | 'text') => void
  openFileDialog: () => void
  openFolder: () => void
  save: () => void
  saveAs: () => void
  exportAs: (target: 'text' | 'markdown') => void
  toggleOutline: () => void
  toggleAi: () => void
  openFind: () => void
  checkUpdates: () => void
}

export function wireMenu(handlers: MenuHandlers): void {
  const map: Record<MenuChannel, () => void> = {
    'menu:file-new': () => handlers.newDocument('markdown'),
    'menu:file-new-text': () => handlers.newDocument('text'),
    'menu:file-open': () => handlers.openFileDialog(),
    'menu:folder-open': () => handlers.openFolder(),
    'menu:file-save': () => handlers.save(),
    'menu:file-save-as': () => handlers.saveAs(),
    'menu:export-text': () => handlers.exportAs('text'),
    'menu:export-markdown': () => handlers.exportAs('markdown'),
    'menu:toggle-outline': () => handlers.toggleOutline(),
    'menu:ai-toggle': () => handlers.toggleAi(),
    'menu:find': () => handlers.openFind(),
    'menu:check-update': () => handlers.checkUpdates()
  }

  for (const [channel, handler] of Object.entries(map)) {
    window.api.onMenu(channel as MenuChannel, handler)
  }
}
