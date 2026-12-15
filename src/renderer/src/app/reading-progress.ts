/**
 * 阅读进度:离开文档前记录滚动比例与光标,重新打开时恢复。
 * 滚动停止 500ms 后才写盘,避免每帧都碰设置文件。
 */

import type { ReadingProgress } from '@shared/ipc'
import type { EditorHandle } from '../editor/editor'
import type { DocumentState } from '../state/document'

export interface ReadingProgressTracker {
  remember: () => void
}

export function createReadingProgress(
  editor: EditorHandle,
  doc: DocumentState,
  editorPane: HTMLElement
): ReadingProgressTracker {
  /** 滚动比例而非像素:窗口尺寸、字体变化后仍能回到同一位置 */
  function currentProgress(): ReadingProgress {
    const max = editorPane.scrollHeight - editorPane.clientHeight
    return {
      ratio: max > 0 ? Math.min(1, Math.max(0, editorPane.scrollTop / max)) : 0,
      cursor: editor.getCursor(),
      updatedAt: Date.now()
    }
  }

  function remember(): void {
    const path = doc.path
    if (!path) return
    void window.api.setReadingProgress(path, currentProgress())
  }

  let timer: number | undefined
  editorPane.addEventListener('scroll', () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(remember, 500)
  }, { passive: true })

  return { remember }
}

/** 整篇替换后布局可能还没稳定,等两帧再定位 */
export function restoreReadingProgress(
  editor: EditorHandle,
  editorPane: HTMLElement,
  progress: ReadingProgress
): void {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    // 先放光标,再定位滚动条:设置选区时浏览器可能顺带滚动,顺序反了会覆盖进度
    if (progress.cursor !== null) editor.setCursor(progress.cursor)
    const max = editorPane.scrollHeight - editorPane.clientHeight
    if (max > 0) {
      editorPane.scrollTop = Math.min(1, Math.max(0, progress.ratio)) * max
    }
  }))
}
