/**
 * 菜单与全局快捷键接线:把主进程发来的 MenuChannel 映射到具体动作。
 * 只做转发,不实现业务逻辑,避免动作散落在各处重复注册。
 */

import type { MenuChannel, UpdaterPreferencesSnapshot } from '@shared/ipc'

export interface MenuHandlers {
  newDocument: (kind: 'markdown' | 'text') => void
  openFileDialog: () => void
  openFolder: () => void
  save: () => void
  saveAs: () => void
  history: () => void
  previewLink: () => void
  exportAs: (target: 'text' | 'markdown') => void
  toggleOutline: () => void
  toggleSidebar: () => void
  toggleFocus: () => void
  quickOpen: () => void
  searchWorkspace: () => void
  toggleAi: () => void
  rewrite: () => void
  openFind: () => void
  checkUpdates: () => void
  setAutoCheckUpdate: (enabled: boolean) => void
  setAutoDownloadUpdate: (enabled: boolean) => void
  setAutoInstallOnQuit: (enabled: boolean) => void
  skipUpdateVersion: () => void
  tableInsert: () => void
  tableAlign: (alignment: 'left' | 'center' | 'right') => void
  preferences: UpdaterPreferencesSnapshot
}

export function isMenuBlocked(): boolean {
  return !!document.querySelector('#history-dialog[open], #source-dialog[open]')
}

export function wireMenu(handlers: MenuHandlers): void {
  const map: Record<MenuChannel, () => void> = {
    'menu:file-new': () => handlers.newDocument('markdown'),
    'menu:file-new-text': () => handlers.newDocument('text'),
    'menu:file-open': () => handlers.openFileDialog(),
    'menu:folder-open': () => handlers.openFolder(),
    'menu:file-save': () => handlers.save(),
    'menu:file-save-as': () => handlers.saveAs(),
    'menu:history': handlers.history,
    'menu:preview-link': handlers.previewLink,
    'menu:export-text': () => handlers.exportAs('text'),
    'menu:export-markdown': () => handlers.exportAs('markdown'),
    'menu:toggle-outline': () => handlers.toggleOutline(),
    'menu:toggle-sidebar': handlers.toggleSidebar,
    'menu:toggle-focus': handlers.toggleFocus,
    'menu:quick-open': handlers.quickOpen,
    'menu:workspace-search': handlers.searchWorkspace,
    'menu:ai-toggle': () => handlers.toggleAi(),
    'menu:ai-rewrite': () => handlers.rewrite(),
    'menu:find': () => handlers.openFind(),
    'menu:check-update': () => handlers.checkUpdates(),
    'menu:update-auto-check': () =>
      void window.api.setAutoCheckUpdate(!handlers.preferences.autoCheck),
    'menu:update-auto-download': () =>
      void window.api.chooseAutoUpdate(handlers.preferences.autoDownload ? 'later' : 'enable'),
    'menu:update-install-on-quit': () =>
      void window.api.setAutoInstallOnQuit(!handlers.preferences.installOnQuit),
    'menu:update-skip-version': () => handlers.skipUpdateVersion(),
    'menu:table-insert': () => handlers.tableInsert(),
    'menu:table-align-left': () => handlers.tableAlign('left'),
    'menu:table-align-center': () => handlers.tableAlign('center'),
    'menu:table-align-right': () => handlers.tableAlign('right')
  }

  for (const [channel, handler] of Object.entries(map)) {
    window.api.onMenu(channel as MenuChannel, () => {
      // 原生菜单快捷键会绕过 HTML 对话框的焦点约束。
      if (isMenuBlocked()) return
      handler()
    })
  }
}
