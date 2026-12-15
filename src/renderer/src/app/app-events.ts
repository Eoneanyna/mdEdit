/**
 * 应用级事件:外部改动、运行期再次双击文件、启动时恢复工作区与待打开文件。
 * 这些都是「从主进程推过来」的入口,统一收在此处,main.ts 只调用一次。
 */

import type { AiSource } from '@shared/ipc'
import type { EditorHandle } from '../editor/editor'
import type { DocumentState } from '../state/document'
import { baseName } from '../utils/path'
import type { FileActions } from './file-actions'
import type { FileTreeActions } from './file-tree-actions'
import type { TabManager } from './tab-manager'

export interface AppEventsOptions {
  editor: EditorHandle
  doc: DocumentState
  files: FileActions
  treeActions: FileTreeActions
  progress: { remember: () => void }
  notify: (message: string) => void
  tabs?: TabManager
}

export function wireAppEvents(options: AppEventsOptions): void {
  const { editor, doc, files, treeActions, progress, notify } = options

  // 关窗前主进程请求保存,必须回执,否则它会一直等到超时
  window.api.onSaveRequest(() => {
    progress.remember()
    void (async () => {
      // 关窗时逐个保存所有脏标签;任一取消则中止关闭
      const saved = options.tabs ? await options.tabs.closeAllForWindow() : await files.save(false)
      window.api.replySaveResult(saved)
    })()
  })

  // 当前文件被其他程序改动
  window.api.onExternalChange((filePath) => {
    // 多标签:只处理对应标签;不在当前标签时不打断编辑
    if (filePath !== doc.path) {
      if (options.tabs) {
        options.tabs.reload(filePath)
        notify(`「${filePath.split(/[\\/]/).pop() ?? filePath}」已在外部修改,切到该标签可查看最新内容`)
      }
      return
    }
    const name = baseName(filePath)
    const message = doc.dirty
      ? `「${name}」已被其他程序修改。\n\n重新载入会丢失你当前未保存的改动,确定重新载入吗?`
      : `「${name}」已被其他程序修改,是否重新载入?`
    if (!window.confirm(message)) {
      notify('文件已在外部改动,当前内容未同步')
      return
    }
    // 外部变更必须重新读盘;多标签下先重载对应标签再定位
    if (options.tabs) void options.tabs.reload(filePath)
    else void files.openPath(filePath, true)
  })

  // 应用运行期间用户又双击了文件(也可能是 AI 来源跳转)
  window.api.onOpenFile((filePath: string, source?: AiSource) => void (async () => {
    if (doc.path !== filePath) await files.openWithWorkspace(filePath, !source)
    if (source) {
      const match = editor.revealSource(source)
      notify(match === 'exact'
        ? '已定位引用片段'
        : match === 'partial'
          ? '仅匹配到部分内容，文档可能已变化，请核对引用'
          : '引用片段已找不到，文档可能已变化，请重新提问')
    }
  })().catch(() => notify('打开文件失败')))

  window.api.onOpenRecent((filePath) => void files.openPath(filePath))
}

/**
 * 双击文件启动时,路径由主进程从命令行参数中解析后暂存,这里先取回。
 * 有该文件时不再恢复旧工作区,直接由 openWithWorkspace 以文件所在目录建树,
 * 避免先加载一个无关目录再被替换掉。
 */
export async function restoreStartup(
  files: FileActions,
  treeActions: FileTreeActions
): Promise<void> {
  const pendingFile = await window.api.takePendingFile()
  const lastWorkspace = await window.api.getLastWorkspace()
  if (lastWorkspace && !pendingFile) await treeActions.setWorkspace(lastWorkspace)
  if (pendingFile) await files.openWithWorkspace(pendingFile)
}
