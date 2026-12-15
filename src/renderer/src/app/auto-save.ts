/** 自动保存:停止输入 2 秒后落盘;未落盘的新文档跳过,避免弹出另存为打断输入。 */

import type { DocumentState } from '../state/document'

export interface AutoSave {
  schedule: () => void
  setEnabled: (enabled: boolean) => void
}

export function createAutoSave(
  doc: DocumentState,
  save: () => Promise<boolean>,
  delay: number
): AutoSave {
  let enabled = false
  let timer: number | undefined

  const schedule = (): void => {
    window.clearTimeout(timer)
    if (!enabled) return
    timer = window.setTimeout(() => {
      if (!doc.path || !doc.dirty) return
      void save()
    }, delay)
  }

  const setEnabled = (next: boolean): void => {
    enabled = next
    if (!next) window.clearTimeout(timer)
  }

  return { schedule, setEnabled }
}
