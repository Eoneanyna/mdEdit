/**
 * 文件操作:打开/另存/导出,以及打开后与外部程序改动、双击文件等入口。
 * 所有路径变化都经过 DocumentState,保证脏标记与模式切换一致。
 */

import { kindOf, type ReadingProgress } from '@shared/ipc'
import { markdownToText } from '../convert/md-to-text'
import { textToMarkdown } from '../convert/text-to-md'
import type { EditorHandle } from '../editor/editor'
import type { FileTree } from '../sidebar/tree'
import type { DocumentState, EditableKind } from '../state/document'
import { baseName, dirName, isPathInside } from '../utils/path'
import type { ReadingProgressTracker } from './reading-progress'
import { restoreReadingProgress } from './reading-progress'

export interface FileActionsOptions {
  editor: EditorHandle
  doc: DocumentState
  tree: FileTree
  editorPane: HTMLElement
  progress: ReadingProgressTracker
  notify: (message: string) => void
  renderCount: () => void
  scheduleOutlineRefresh: () => void
  scheduleAutoSave: () => void
  /** 工作区切换;用于「打开的文件不在当前工作区」时重建树 */
  setWorkspace: (dirPath: string) => Promise<void>
  /** 打开文件时交给多标签;返回 false 表示未接管,退回单文档覆盖 */
  openInTab?: (filePath: string, restoreReading: boolean) => Promise<boolean>
  /** 保存成功后同步标签栏 */
  afterSave?: () => void
  /** 单文档回退路径打开后同步监听 */
  afterOpen?: () => void
}

export interface FileActions {
  confirmDiscard: () => boolean
  openPath: (filePath: string, skipConfirm?: boolean, restoreReading?: boolean) => Promise<void>
  openWithWorkspace: (filePath: string, restoreReading?: boolean) => Promise<void>
  save: (forceDialog?: boolean) => Promise<boolean>
  exportAs: (target: 'text' | 'markdown') => Promise<void>
}

function editableKindOf(filePath: string): EditableKind {
  return kindOf(baseName(filePath)) === 'text' ? 'text' : 'markdown'
}

export function createFileActions(options: FileActionsOptions): FileActions {
  const { editor, doc, tree, editorPane, progress, notify } = options

  /** 有未保存改动时先征求确认,避免静默丢失 */
  function confirmDiscard(): boolean {
    if (!doc.dirty) return true
    return window.confirm(`「${doc.name}」有未保存的修改,确定放弃吗?`)
  }

  /**
   * 载入指定路径。skipConfirm 供外部改动后的重新载入使用;
   * restoreReading 为 false 时(例如 AI 引用跳转)让调用方决定落点。
   */
  async function openPath(
    filePath: string,
    skipConfirm = false,
    restoreReading = true
  ): Promise<void> {
    // 多标签模式下,打开文件不再覆盖当前文档;已打开则切换过去
    if (options.openInTab && await options.openInTab(filePath, restoreReading)) return
    if (!skipConfirm && !confirmDiscard()) return
    progress.remember()
    const result = await window.api.readFile(filePath)
    if (!result.ok) {
      notify(`打开失败:${result.error}`)
      return
    }
    doc.open(result.value)
    options.renderCount()
    options.scheduleOutlineRefresh()
    // 换文件即换监听目标
    options.afterOpen?.()
    editor.focus()
    if (restoreReading) {
      const saved: ReadingProgress | null = await window.api.getReadingProgress(result.value.path)
      if (saved) restoreReadingProgress(editor, editorPane, saved)
    }
    notify(`已打开 ${result.value.name}`)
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

  /** 返回是否真的写入成功,关窗拦截依赖这个结果决定要不要继续关闭 */
  async function save(forceDialog = false): Promise<boolean> {
    const content = doc.contentForSave()
    let target = forceDialog ? null : doc.path
    if (!target) {
      target = await window.api.chooseSavePath(doc.name)
      if (!target) return false
    }
    const result = await window.api.writeFile(target, content)
    if (!result.ok) {
      notify(`保存失败:${result.error}`)
      return false
    }
    const targetKind = editableKindOf(target)
    const modeChanged = targetKind !== doc.kind
    doc.markSaved(target, baseName(target), content, targetKind)
    options.afterSave?.()
    if (modeChanged) {
      options.renderCount()
      options.scheduleOutlineRefresh()
    }
    // 另存为会改变路径,监听目标随之切换
    options.afterSave?.()
    notify(`已保存 ${baseName(target)}${targetKind === 'text' ? '（纯文本）' : ''}`)
    // 新文件可能刚落到工作区里,刷新让它出现在树上
    if (tree.rootPath && target.startsWith(tree.rootPath)) await tree.refresh()
    return true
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

  return { confirmDiscard, openPath, openWithWorkspace, save, exportAs }
}
