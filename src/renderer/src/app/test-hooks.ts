/**
 * 自动化验证钩子。系统对话框无法被脚本驱动,故暴露内部动作以便端到端检查;
 * 仅在带 --enable-test-hooks 启动时挂载,正常使用时 window 上不会多出任何东西。
 */

import type { EditorHandle } from '../editor/editor'
import type { Outline } from '../outline/outline'
import type { SearchBarHandle } from '../search/search-bar'
import type { FileTree } from '../sidebar/tree'
import type { DocumentState } from '../state/document'
import type { AutoSave } from './auto-save'
import type { FileActions } from './file-actions'
import type { FileTreeActions } from './file-tree-actions'
import type { TabManager } from './tab-manager'

export interface TestHookOptions {
  editor: EditorHandle
  doc: DocumentState
  tree: FileTree
  outline: Outline
  searchBar: SearchBarHandle
  autoSave: AutoSave
  files: FileActions
  treeActions: FileTreeActions
  setTab: (tab: 'files' | 'outline') => void
  checkForUpdates: () => void
  tabs: TabManager
}

export function mountTestHooks(options: TestHookOptions): void {
  if (!window.api.testHooks) return
  Object.assign(window, {
    __editor: options.editor,
    __doc: options.doc,
    __tree: options.tree,
    __outline: options.outline,
    __search: options.searchBar,
    __actions: {
      save: options.files.save,
      openPath: options.files.openPath,
      openFolder: options.treeActions.openFolder,
      setWorkspace: options.treeActions.setWorkspace,
      setTab: options.setTab,
      checkForUpdates: options.checkForUpdates,
      setAutoSave: (on: boolean) => options.autoSave.setEnabled(on),
      tabs: {
        list: () => options.tabs.tabs().map(tab => ({ id: tab.id, name: tab.name, path: tab.path, dirty: tab.dirty })),
        active: () => options.tabs.activeId(),
        activate: (id: string) => options.tabs.activate(id),
        close: (id: string) => options.tabs.close(id),
        next: () => options.tabs.next()
      }
    }
  })
}
