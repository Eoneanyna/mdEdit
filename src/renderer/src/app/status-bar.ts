/**
 * 状态栏:路径、未保存标记、纯文本模式提示、字数与临时提示。
 * 文档状态由 DocumentState 推送,字数来自编辑器渲染后的正文。
 */

import type { DocumentSnapshot } from '../state/document'
import type { EditorHandle } from '../editor/editor'
import { countText } from '../state/word-count'
import { baseName, dirName } from '../utils/path'
import { el } from './dom'

export interface StatusBar {
  notify: (message: string) => void
  renderCount: () => void
  updateDocument: (snapshot: DocumentSnapshot, plainText: boolean) => void
}

export function createStatusBar(editor: EditorHandle): StatusBar {
  const hintEl = el('#status-hint')
  const countEl = el('#status-count')
  const pathEl = el('#status-path')
  const modeEl = el('#status-mode')
  const saveState = el('#save-state')
  const saveLabel = el('#save-label')
  const name = el('#current-name')
  const source = el('#btn-source')

  let hintTimer: number | undefined
  const notify = (message: string): void => {
    hintEl.textContent = message
    window.clearTimeout(hintTimer)
    hintTimer = window.setTimeout(() => (hintEl.textContent = ''), 4000)
  }

  // 统计渲染后的正文而非 Markdown 源码,否则 ** 、# 等标记会被计入
  const renderCount = (): void => {
    const stats = countText(editor.getText())
    countEl.textContent = `${stats.words} 字`
    countEl.title = [
      `字数 ${stats.words}`,
      `字符 ${stats.characters}(含空格 ${stats.charactersWithSpaces})`,
      `行数 ${stats.lines}`
    ].join('\n')
  }

  const updateDocument = (snapshot: DocumentSnapshot, plainText: boolean): void => {
    const folder = snapshot.path && dirName(snapshot.path)
    pathEl.textContent = folder ? baseName(folder) + ' / ' + snapshot.name : snapshot.name
    pathEl.title = snapshot.path ?? snapshot.name
    name.textContent = snapshot.name
    saveState.classList.toggle('is-dirty', snapshot.dirty)
    saveState.classList.toggle('is-new', !snapshot.path)
    saveLabel.textContent = snapshot.dirty ? '未保存' : snapshot.path ? '已保存' : '另存为'
    source.hidden = plainText
    modeEl.hidden = !plainText
    modeEl.textContent = plainText ? '纯文本' : ''
  }

  return { notify, renderCount, updateDocument }
}
