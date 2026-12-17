/** 后台自动更新检查周期;手动“帮助 → 检查更新”不依赖该周期。 */
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000

/** 后台自动检查连续失败后的重试间隔序列;手动检查不受该序列阻塞。 */
export const UPDATE_RETRY_DELAYS_MS: readonly number[] = [30_000, 2 * 60_000, 10 * 60_000]

/** 超过退避序列后保持的最大间隔,避免无限拉长也不再高频请求。 */
export const UPDATE_RETRY_MAX_DELAY_MS = 30 * 60_000

/** 更新日志文件名与大小上限。日志只记录更新事件、错误、清理与时间。 */
export const UPDATER_LOG_DIR_NAME = 'logs'
export const UPDATER_LOG_FILE_NAME = 'updates.log'
export const UPDATER_LOG_MAX_BYTES = 128 * 1024
export const UPDATER_LOG_MAX_ENTRIES = 500

/** 旧更新缓存最长保留时间。 */
export const UPDATER_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

/** 未下载一半且超过该时间视为残留。 */
export const UPDATER_INCOMPLETE_MAX_AGE_MS = 60 * 60 * 1000

/** 开发/未打包环境使用的隔离缓存目录名。 */
export const UPDATER_DEV_CACHE_DIR_NAME = 'updater-cache'

/** 第 failureCount 次失败后的退避间隔(从 1 开始),超过序列后保持最大间隔。 */
export function updateRetryDelayMs(failureCount: number): number {
  if (!Number.isFinite(failureCount) || failureCount <= 1) {
    return UPDATE_RETRY_DELAYS_MS[0]
  }
  const index = Math.floor(failureCount) - 1
  return Math.min(UPDATE_RETRY_DELAYS_MS[index] ?? UPDATE_RETRY_MAX_DELAY_MS, UPDATE_RETRY_MAX_DELAY_MS)
}
