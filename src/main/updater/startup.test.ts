// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { scheduleStartupUpdateCheck } from './startup'

afterEach(() => {
  vi.useRealTimers()
})

it('启动后延迟一次检查,并在取消后不再触发', () => {
  vi.useFakeTimers()
  const run = vi.fn()
  scheduleStartupUpdateCheck(run, 3_000)
  vi.advanceTimersByTime(2_999)
  expect(run).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(run).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(10_000)
  expect(run).toHaveBeenCalledTimes(1)

  const canceled = vi.fn()
  const stop = scheduleStartupUpdateCheck(canceled, 1_000)
  stop()
  vi.advanceTimersByTime(5_000)
  expect(canceled).not.toHaveBeenCalled()
})
