/**
 * 文件操作:打开/另存/导出,以及打开后与外部程序改动、双击文件等入口。
 * 所有路径变化都经过 DocumentState,保证脏标记与模式切换一致。
 */

import { FILE_CONFLICT, kindOf, type FileWriteContext } from '@shared/ipc'
import { losesReferences } from '@shared/markdown-references'
import { markdownToText } from '../convert/md-to-text'
import { textToMarkdown } from '../convert/text-to-md'
import type { EditorHandle } from '../editor/editor'
import type { FileTree } from '../sidebar/tree'
import { remainingImageOrigins, type DocumentState } from '../state/document'
import { baseName, dirName, isPathInside, samePath } from '../utils/path'
import type { SaveSnapshot, TabManager } from './tab-manager'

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
  save: (forceDialog?: boolean, id?: string) => Promise<boolean>
  autoSave: (id: string) => Promise<boolean>
  exportAs: (target: 'text' | 'markdown') => Promise<void>
  exportContent: (name: string, content: string) => Promise<boolean>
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
  function save(forceDialog = false, id = tabs.activeId() ?? tabs.saveSnapshot()?.id, auto = false): Promise<boolean> {
    if (!id || (auto && tabs.saves.isClosing(id))) return Promise.resolve(false)
    return tabs.saves.enqueue(id, () => writeTab(id, forceDialog, auto))
  }

  function available(target: string, owner?: string): boolean {
    if (tabs.saves.reserved(target) || tabs.tabs().some(tab => tab.id !== owner && tab.path && samePath(tab.path, target))) {
      notify('目标文件正在保存或已在其他标签中打开，请选择不同的路径')
      return false
    }
    return true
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
      if (state.path && samePath(state.path, target)) target = state.path
    }
    if (state.detached && samePath(target, state.detached)) {
      notify('本地草稿不能覆盖原件，请另存为新文件')
      return false
    }
    if (!available(target, id)) return false
    const path = target
    return tabs.saves.write(path, () => persist(saved, path, content, auto))
  }

  async function persist(saved: SaveSnapshot, target: string, content: string, auto: boolean): Promise<boolean> {
    const { id, document: state } = saved
    const expected = target === state.path ? state.rawContent : undefined
    const lost = content !== state.rawContent && state.kind === 'markdown' && losesReferences(state.rawContent, content)
    if (lost && expected !== undefined) {
      notify('无法保留原文中的引用格式，已停止覆盖。请另存编辑稿并核对原文。')
      return false
    }
    const scope = options.historyScope?.(id, target)
    const source = state.path ?? state.detached
    const imageSource = source && state.kind === 'markdown' && dirName(source) !== dirName(target) ? source : undefined
    const context: FileWriteContext | undefined = imageSource || state.detached || state.pendingImages
      ? { kind: 'copy', imageSource, pendingImages: state.pendingImages, exclusive: !!state.detached, scope } : scope
    const result = context === undefined ? await window.api.writeFile(target, content, expected)
      : await window.api.writeFile(target, content, expected, context)
    if (!result.ok) {
      if (result.error === FILE_CONFLICT && tabs.tabs().some(tab => tab.id === id && tab.path === target)) tabs.keepLocalCopy(target)
      else notify(`保存失败:${result.error}`)
      return false
    }
    const latest = imageSource ? tabs.saveSnapshot(id)?.markdown : undefined
    const pending = remainingImageOrigins(state, content, latest ?? content, imageSource)
    const complete = tabs.commitSave(saved, target, content, pending)
    if (lost) notify('另存的编辑稿未保留全部引用格式，请核对原文')
    else if (complete && !auto) notify(`已保存 ${baseName(target)}${kindOf(baseName(target)) === 'text' ? '（纯文本）' : ''}`)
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
    await exportContent(stem + suffix, content)
  }

  function exportContent(name: string, content: string): Promise<boolean> {
    const owner = tabs.activeId()
    const original = doc.exportState()
    return tabs.saves.export(async () => {
      const path = await window.api.chooseSavePath(name)
      if (!path || !available(path)) return false
      const current = owner ? tabs.saveSnapshot(owner)?.document : undefined
      const detached = original.detached ?? current?.detached
      if (samePath(path, original.path) || (detached && samePath(path, detached))) {
        notify('本地草稿不能覆盖原件，请另存为新文件')
        return false
      }
      return tabs.saves.write(path, async () => {
        const result = detached || (original.path && original.path !== current?.path)
          ? await window.api.writeFile(path, content, undefined, { kind: 'copy', exclusive: true })
          : await window.api.writeFile(path, content)
        if (!result.ok) {
          notify(`导出失败:${result.error}`)
          return false
        }
        notify(`已导出 ${baseName(path)}`)
        if (isPathInside(tree.rootPath, path)) await tree.refresh()
        return true
      })
    })
  }

  return { openPath, openWithWorkspace, save, autoSave: id => save(false, id, true), exportAs, exportContent }
}
