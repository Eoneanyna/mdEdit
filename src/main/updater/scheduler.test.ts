// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUpdateScheduler } from './scheduler'
import { UPDATE_CHECK_INTERVAL_MS } from '@shared/update-schedule'

afterEach(() => {
  vi.useRealTimers()
})

describe('定期更新检查调度', () => {
  it('按集中周期触发一次,重新 tick 后可继续触发', async () => {
    vi.useFakeTimers()
    const run = vi.fn()
    const scheduler = createUpdateScheduler(run, 1_000)
    scheduler.tick()
    vi.advanceTimersByTime(999)
    expect(run).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenCalledTimes(1)

    await Promise.resolve()
    scheduler.tick()
    vi.advanceTimersByTime(999)
    expect(run).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenCalledTimes(2)
    scheduler.stop()
    vi.advanceTimersByTime(10_000)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('同一时刻不重复并发请求,完成后才会启动下一个周期', async () => {
    vi.useFakeTimers()
    const pending: Array<() => void> = []
    const scheduler = createUpdateScheduler(
      () => new Promise<void>((resolve) => pending.push(resolve)),
      1_000
    )
    scheduler.tick()
    vi.advanceTimersByTime(1_000)
    vi.advanceTimersByTime(10_000)
    expect(pending).toHaveLength(1)

    pending[0]()
    await Promise.resolve()
    scheduler.tick()
    vi.advanceTimersByTime(1_000)
    expect(pending).toHaveLength(2)
    scheduler.stop()
  })

  it('周期来自集中常量', () => {
    expect(UPDATE_CHECK_INTERVAL_MS).toBe(24 * 60 * 60 * 1000)
  })
})

describe('周期自动续排', () => {
  it('一次 tick 会持续按固定间隔执行', async () => {
    vi.useFakeTimers()
    const run = vi.fn()
    const scheduler = createUpdateScheduler(run, 1_000)
    scheduler.tick()

    for (let index = 0; index < 3; index += 1) {
      vi.advanceTimersByTime(1_000)
      await Promise.resolve()
    }
    expect(run).toHaveBeenCalledTimes(3)
    scheduler.stop()
    vi.advanceTimersByTime(2_000)
    expect(run).toHaveBeenCalledTimes(3)
  })
})
