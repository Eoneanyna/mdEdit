export type UpdaterErrorStage = 'check' | 'download' | 'install'

/** 把 electron-updater / 网络异常转成用户可读的一句话,不暴露堆栈。 */
export function readableUpdaterError(error: unknown, stage: UpdaterErrorStage): string {
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (/checksum|sha512|integrity/i.test(message)) {
    return '更新包校验失败,请重试'
  }
  if (
    /ENOTFOUND|ERR_INTERNET_DISCONNECTED|ETIMEDOUT|ECONNREFUSED|ECONNRESET|timeout|timed out|net::|network/i.test(
      message
    )
  ) {
    if (stage === 'check') return '无法连接更新服务,请检查网络后重试'
    if (stage === 'download') return '下载更新失败,请检查网络后重试'
    return '安装更新失败,请稍后重试'
  }
  if (/404|not found|ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|no published versions/i.test(message)) {
    return stage === 'check' ? '未找到可用的更新版本,请稍后重试' : '未找到可用的更新包,请稍后重试'
  }
  if (stage === 'check') return '检查更新失败,请稍后重试'
  if (stage === 'download') return '下载更新失败,请稍后重试'
  return '安装更新失败,请稍后重试'
}
