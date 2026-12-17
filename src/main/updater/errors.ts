export type UpdaterErrorStage = 'check' | 'download' | 'install'

const METADATA_ERROR_REASONS: Record<string, string> = {
  ERR_UPDATER_INVALID_VERSION: '更新版本号格式异常,已回退到手动下载',
  ERR_UPDATER_INVALID_UPDATE_INFO: '更新元数据格式异常,已回退到手动下载',
  ERR_UPDATER_INVALID_RELEASE_FEED: '更新元数据格式异常,已回退到手动下载',
  ERR_UPDATER_NO_FILES_PROVIDED: '更新元数据缺少安装包信息,已回退到手动下载',
  ERR_UPDATER_NO_CHECKSUM: '更新元数据缺少安装包信息,已回退到手动下载',
  ERR_UPDATER_CHANNEL_FILE_NOT_FOUND: '更新元数据缺少必要的发布文件,已回退到手动下载'
}

/**
 * 识别 electron-updater 在检查阶段抛出的元数据异常(格式、缺字段、缺发布文件)。
 * 返回可读回退原因;网络或其他错误返回 null,继续按普通检查失败处理。
 */
export function metadataFallbackReason(error: unknown): string | null {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : null
  if (code && METADATA_ERROR_REASONS[code]) return METADATA_ERROR_REASONS[code]

  const message = error instanceof Error ? error.message : String(error ?? '')
  if (!message) return null
  if (/ERR_UPDATER_INVALID_VERSION|valid semver version/i.test(message)) {
    return METADATA_ERROR_REASONS.ERR_UPDATER_INVALID_VERSION
  }
  if (
    /ERR_UPDATER_INVALID_UPDATE_INFO|ERR_UPDATER_INVALID_RELEASE_FEED|Cannot parse update info|invalid release feed/i.test(
      message
    )
  ) {
    return METADATA_ERROR_REASONS.ERR_UPDATER_INVALID_UPDATE_INFO
  }
  if (
    /ERR_UPDATER_NO_FILES_PROVIDED|ERR_UPDATER_NO_CHECKSUM|No files provided|nor sha256 neither sha512/i.test(
      message
    )
  ) {
    return METADATA_ERROR_REASONS.ERR_UPDATER_NO_FILES_PROVIDED
  }
  if (/ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|Cannot find latest/i.test(message)) {
    return METADATA_ERROR_REASONS.ERR_UPDATER_CHANNEL_FILE_NOT_FOUND
  }
  return null
}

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
