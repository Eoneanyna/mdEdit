import { describe, expect, it } from 'vitest'
import {
  UPDATE_RETRY_DELAYS_MS,
  UPDATE_RETRY_MAX_DELAY_MS,
  updateRetryDelayMs
} from './update-schedule'

describe('更新失败退避策略', () => {
  it('按集中序列逐次拉长重试间隔并在上限饱和', () => {
    expect(updateRetryDelayMs(1)).toBe(UPDATE_RETRY_DELAYS_MS[0])
    expect(updateRetryDelayMs(2)).toBe(UPDATE_RETRY_DELAYS_MS[1])
    expect(updateRetryDelayMs(3)).toBe(UPDATE_RETRY_DELAYS_MS[2])
    expect(updateRetryDelayMs(4)).toBe(UPDATE_RETRY_MAX_DELAY_MS)
    expect(updateRetryDelayMs(20)).toBe(UPDATE_RETRY_MAX_DELAY_MS)
    expect(UPDATE_RETRY_MAX_DELAY_MS).toBeGreaterThan(
      UPDATE_RETRY_DELAYS_MS[UPDATE_RETRY_DELAYS_MS.length - 1]
    )
  })

  it('非法或过小的失败次数回退到首个退避间隔', () => {
    expect(updateRetryDelayMs(0)).toBe(UPDATE_RETRY_DELAYS_MS[0])
    expect(updateRetryDelayMs(-3)).toBe(UPDATE_RETRY_DELAYS_MS[0])
    expect(updateRetryDelayMs(Number.NaN)).toBe(UPDATE_RETRY_DELAYS_MS[0])
    expect(updateRetryDelayMs(Number.POSITIVE_INFINITY)).toBe(UPDATE_RETRY_DELAYS_MS[0])
  })
})
