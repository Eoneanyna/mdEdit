/**
 * 文件操作:打开/另存/导出,以及打开后与外部程序改动、双击文件等入口。
 * 所有路径变化都经过 DocumentState,保证脏标记与模式切换一致。
 */

import { FILE_CONFLICT, kindOf } from '@shared/ipc'
import { markdownToText } from '../convert/md-to-text'
import { textToMarkdown } from '../convert/text-to-md'
import type { EditorHandle } from '../editor/editor'
import type { FileTree } from '../sidebar/tree'
import type { DocumentState } from '../state/document'
import { baseName, dirName, isPathInside } from '../utils/path'
import type { TabManager } from './tab-manager'

export interface FileActionsOptions {
  editor: EditorHandle
  doc: DocumentState
  tree: FileTree
  tabs: TabManager
  notify: (message: string) => void
  historyScope?: (id: string, path: string) => string | null
  /** 工作区切换;用于「打开的文件不在当前工作区」时重建树 */
  setWorkspace: (dirPath: string) => Promise<void>
}

export interface FileActions {
  openPath: (filePath: string, skipConfirm?: boolean, restoreReading?: boolean) => Promise<void>
  openWithWorkspace: (filePath: string, restoreReading?: boolean) => Promise<void>
  save: (forceDialog?: boolean) => Promise<boolean>
  autoSave: (id: string) => Promise<boolean>
  exportAs: (target: 'text' | 'markdown') => Promise<void>
}

export function createFileActions(options: FileActionsOptions): FileActions {
  const { editor, doc, tree, tabs, notify } = options

  /** 多标签打开不会覆盖当前文档。引用跳转时由调用方决定落点。 */
  async function openPath(
    filePath: string,
    _skipConfirm = false,
    restoreReading = true
  ): Promise<void> {
    await tabs.open(filePath, restoreReading)
  }

  /**
   * 从外部(双击文件、文件关联)打开文档。
   * 文件树必须跟随「当下这个文件」:只要文件不在当前工作区里,
   * 就以它所在目录重建树,而不是沿用上次记住的、无关的默认工作区。
   */
  async function openWithWorkspace(filePath: string, restoreReading = true): Promise<void> {
    const dir = dirName(filePath)
    if (dir && !isPathInside(tree.rootPath, filePath)) await options.setWorkspace(dir)
    await openPath(filePath, false, restoreReading)
  }

  // 同一标签的手动与自动保存串行。排到队首时重新获取该标签的最新基线。
  const pending = new Map<string, Promise<boolean>>()
  function save(forceDialog = false, autoId?: string): Promise<boolean> {
    const id = autoId ?? tabs.activeId() ?? tabs.saveSnapshot()?.id
    if (!id) return Promise.resolve(false)
    const previous = pending.get(id)
    const run = () => writeTab(id, forceDialog, !!autoId)
    const task = (previous ? previous.then(run, run) : run()).finally(() => {
      if (pending.get(id) === task) pending.delete(id)
    })
    pending.set(id, task)
    return task
  }

  async function writeTab(id: string, forceDialog: boolean, auto: boolean): Promise<boolean> {
    const saved = tabs.saveSnapshot(id)
    if (!saved) return false
    const { document: state, markdown } = saved
    const changed = markdown !== state.baseline
    if (auto && (!state.path || !changed)) return false
    const content = changed ? markdown : state.rawContent
    let target = forceDialog ? null : state.path
    if (!target) {
      target = await window.api.chooseSavePath(state.name)
      if (!target) return false
      if (!tabs.tabs().some(tab => tab.id === id && tab.path === state.path)) return false
      if (tabs.tabs().some(tab => tab.id !== id && tab.path === target)) {
        notify('目标文件已在其他标签中打开，请选择不同的路径')
        return false
      }
    }
    const expected = target === state.path ? state.rawContent : undefined
    const scope = options.historyScope?.(id, target)
    const result = scope === undefined ? await window.api.writeFile(target, content, expected)
      : await window.api.writeFile(target, content, expected, scope)
    if (!result.ok) {
      if (result.error === FILE_CONFLICT) tabs.keepLocalCopy(target)
      else notify(`保存失败:${result.error}`)
      return false
    }
    const complete = tabs.commitSave(saved, target, content)
    if (complete && !auto) notify(`已保存 ${baseName(target)}${kindOf(baseName(target)) === 'text' ? '（纯文本）' : ''}`)
    if (target !== state.path && isPathInside(tree.rootPath, target)) await tree.refresh()
    // 另存后刷新目录期间仍可能输入或切换标签，不能用过期回执放行关闭。
    return complete && (id === tabs.activeId() ? !doc.dirty : tabs.tabs().some(tab => tab.id === id && !tab.dirty))
  }

  /**
   * 导出为另一种格式。与「另存为」不同:导出不接管当前文档,
   * 写完后仍在编辑原文件,doc 的路径与脏标记都不受影响。
   */
  async function exportAs(target: 'text' | 'markdown'): Promise<void> {
    const source = editor.getMarkdown()
    const content = target === 'text' ? markdownToText(source) : textToMarkdown(source)
    if (content.trim() === '') {
      notify('文档为空,没有可导出的内容')
      return
    }
    // 换扩展名而不是往后追加,免得出现 讲义.md.txt
    const stem = doc.name.replace(/\.[^.\/]+$/, '')
    const suffix = target === 'text' ? '.txt' : '.md'
    const savePath = await window.api.chooseSavePath(stem + suffix)
    if (!savePath) return

    const result = await window.api.writeFile(savePath, content)
    if (!result.ok) {
      notify(`导出失败:${result.error}`)
      return
    }
    notify(`已导出 ${baseName(savePath)}`)
    // 导出目标可能落在工作区内,刷新让它出现在树上
    if (tree.rootPath && savePath.startsWith(tree.rootPath)) await tree.refresh()
  }

  return { openPath, openWithWorkspace, save, autoSave: id => save(false, id), exportAs }
}
