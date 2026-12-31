/** 自动保存:停止输入 2 秒后落盘;未落盘的新文档跳过,避免弹出另存为打断输入。 */

export interface AutoSave {
  schedule: (id?: string) => void
  setEnabled: (enabled: boolean) => void
}

export function createAutoSave(
  activeId: () => string | null,
  save: (id: string) => Promise<boolean>,
  delay: number
): AutoSave {
  let enabled = false
  const timers = new Map<string, number>()

  const schedule = (id = activeId()): void => {
    if (!enabled) return
    if (!id) return
    window.clearTimeout(timers.get(id))
    timers.set(id, window.setTimeout(() => {
      timers.delete(id)
      void save(id)
    }, delay))
  }

  const setEnabled = (next: boolean): void => {
    enabled = next
    if (!next) {
      for (const timer of timers.values()) window.clearTimeout(timer)
      timers.clear()
    }
  }

  return { schedule, setEnabled }
}
