import { UPDATE_CHECK_INTERVAL_MS } from '@shared/update-schedule'

export interface UpdateScheduler {
  tick: () => void
  stop: () => void
}

/**
 * 定时器只产生节拍;检查入口在 controller 内去重,手动检查可随时穿透。
 * 失败退避由 controller 统一安排,避免定时器与重试各排一次请求。
 */
export function createUpdateScheduler(
  run: () => void | Promise<void>,
  intervalMs: number = UPDATE_CHECK_INTERVAL_MS
): UpdateScheduler {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new Error('update check interval must be positive')
  }

  let timer: NodeJS.Timeout | null = null
  let running = false
  let stopped = false

  function tick(): void {
    if (stopped || running || timer) return
    running = true
    timer = setTimeout(() => {
      timer = null
      void Promise.resolve(run()).finally(() => {
        running = false
        tick()
      })
    }, intervalMs)
    timer.unref?.()
  }

  return {
    tick,
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
      running = false
    }
  }
}
