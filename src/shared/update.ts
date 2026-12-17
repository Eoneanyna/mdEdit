export const RELEASES_API_URL =
  'https://api.github.com/repos/Eoneanyna/mdEdit/releases/latest'
export const RELEASES_PAGE_URL = 'https://github.com/Eoneanyna/mdEdit/releases'

export interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease: Array<string | number>
}

export interface ReleaseInfo {
  version: string
  tagName: string
  releaseUrl: string
  publishedAt?: string
  notes?: string
}

export type UpdateCheckResult =
  | {
      status: 'up-to-date'
      currentVersion: string
      latestVersion: string
    }
  | {
      status: 'available'
      currentVersion: string
      latestVersion: string
      releaseUrl: string
    }

export function parseVersion(input: string): ParsedVersion | null {
  const trimmed = input.trim()
  const match = /^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    trimmed
  )
  if (!match) return null

  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (![major, minor, patch].every((part) => Number.isSafeInteger(part))) return null

  const prerelease = match[4]
    ? match[4].split('.').map((part) => {
        if (!part) return NaN
        return /^\d+$/.test(part) ? Number(part) : part
      })
    : []
  if (prerelease.some((part) => typeof part === 'number' && !Number.isSafeInteger(part))) {
    return null
  }

  return { major, minor, patch, prerelease }
}

function comparePrerelease(
  a: Array<string | number>,
  b: Array<string | number>
): number {
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1

  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i++) {
    const left = a[i]
    const right = b[i]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (typeof left === 'number' && typeof right === 'number') {
      if (left !== right) return left < right ? -1 : 1
      continue
    }
    if (typeof left === 'number') return -1
    if (typeof right === 'number') return 1
    if (left !== right) return left < right ? -1 : 1
  }
  return 0
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) throw new Error('无法比较无效的版本号')

  if (a.major !== b.major) return a.major < b.major ? -1 : 1
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1
  return comparePrerelease(a.prerelease, b.prerelease)
}

export function parseReleaseResponse(data: unknown): ReleaseInfo | null {
  if (!data || typeof data !== 'object') return null
  const payload = data as Record<string, unknown>
  if (payload.draft === true || payload.prerelease === true) return null

  const tagName = payload.tag_name
  const releaseUrl = payload.html_url
  if (typeof tagName !== 'string' || typeof releaseUrl !== 'string') return null
  if (!parseVersion(tagName)) return null
  if (!releaseUrl.startsWith('https://github.com/Eoneanyna/mdEdit/releases/')) return null

  const version = tagName.trim().replace(/^[vV]/, '')
  return {
    version,
    tagName,
    releaseUrl,
    ...(typeof payload.published_at === 'string' ? { publishedAt: payload.published_at } : {})
  }
}

export function evaluateRelease(
  currentVersion: string,
  release: ReleaseInfo
): UpdateCheckResult {
  const newer = compareVersions(release.version, currentVersion) > 0
  if (newer) {
    return {
      status: 'available',
      currentVersion,
      latestVersion: release.version,
      releaseUrl: release.releaseUrl
    }
  }
  return {
    status: 'up-to-date',
    currentVersion,
    latestVersion: release.version
  }
}

export type UpdaterChoice = 'enable' | 'once' | 'later'

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'offline'
  | 'error'
  | 'installing'

export interface UpdaterPreferencesSnapshot {
  autoCheck: boolean
  autoDownload: boolean
  installOnQuit: boolean
  skippedVersion: string | null
}

export interface AutoUpdateSnapshot {
  status: UpdaterStatus
  currentVersion: string
  availableVersion: string | null
  releaseNotes: string | null
  error: string | null
  offline: boolean
  paths: {
    cache: string
    log: string
  }
  preferences: UpdaterPreferencesSnapshot
}

export type UpdaterEvent =
  | { type: 'checking'; manual: boolean }
  | {
      type: 'up-to-date'
      manual: boolean
      currentVersion: string
      latestVersion: string
      preferences: UpdaterPreferencesSnapshot
    }
  | {
      type: 'check-failed'
      manual: boolean
      error: string
      preferences: UpdaterPreferencesSnapshot
    }
  | {
      type: 'available'
      manual: boolean
      currentVersion: string
      latestVersion: string
      releaseNotes: string | null
      preferences: UpdaterPreferencesSnapshot
    }
  | { type: 'offline'; manual: boolean; preferences: UpdaterPreferencesSnapshot }
  | {
      type: 'metadata-fallback'
      manual: boolean
      reason: string
      preferences: UpdaterPreferencesSnapshot
    }
  | { type: 'network-restored'; preferences: UpdaterPreferencesSnapshot }
  | { type: 'downloaded'; version: string; preferences: UpdaterPreferencesSnapshot }
  | { type: 'download-progress'; version: string | null; percent: number }
  | {
      type: 'download-failed'
      version: string | null
      error: string
      manual?: boolean
      preferences: UpdaterPreferencesSnapshot
    }
  | { type: 'download-canceled'; preferences: UpdaterPreferencesSnapshot }
  | { type: 'preferences-changed'; preferences: UpdaterPreferencesSnapshot }
  | { type: 'installing'; preferences: UpdaterPreferencesSnapshot }
  | { type: 'install-canceled'; preferences: UpdaterPreferencesSnapshot }
  | { type: 'install-failed'; error: string; preferences: UpdaterPreferencesSnapshot }

export interface UpdateMetadataValidation {
  valid: boolean
  reason: string | null
  code?: 'malformed' | 'missing-field' | 'version-not-increased' | 'no-platform-package'
}

export const UPDATE_METADATA_FALLBACK_REASON = '更新信息异常,请前往下载页手动安装'
export const UPDATE_VERSION_NOT_INCREASED_REASON = '更新版本号未递增,已回退到手动下载'

function metadataFailure(
  code: NonNullable<UpdateMetadataValidation['code']>,
  reason: string
): UpdateMetadataValidation {
  return { valid: false, reason, code }
}

function normalizeMetadataPlatform(platform: unknown): string {
  if (platform === 'win32' || platform === 'linux' || platform === 'darwin') return platform
  return String(platform ?? '').toLowerCase()
}

function matchesPlatformFile(url: string, platform: unknown): boolean {
  const lower = url.split(/[?#]/)[0].toLowerCase()
  const normalized = normalizeMetadataPlatform(platform)
  if (normalized === 'win32') return lower.endsWith('.exe')
  if (normalized === 'linux') return lower.endsWith('.appimage')
  if (normalized === 'darwin') return lower.endsWith('.zip')
  if (normalized) return false
  return ['.exe', '.appimage', '.zip'].some((suffix) => lower.endsWith(suffix))
}

/**
 * 校验 electron-updater 返回的更新元数据。
 * 缺字段、版本格式异常、版本未递增或当前平台没有安装包时返回可读原因,
 * 由主进程回退到现有手动下载页,避免崩溃或误安装。
 */
export function validateUpdateMetadata(
  updateInfo: unknown,
  currentVersion: string,
  platform?: string
): UpdateMetadataValidation {
  if (!updateInfo || typeof updateInfo !== 'object' || Array.isArray(updateInfo)) {
    return metadataFailure('malformed', UPDATE_METADATA_FALLBACK_REASON)
  }
  const payload = updateInfo as Record<string, unknown>
  if (!('version' in payload) || payload.version === null || payload.version === undefined) {
    return metadataFailure('missing-field', UPDATE_METADATA_FALLBACK_REASON)
  }
  if (typeof payload.version !== 'string' || !payload.version.trim()) {
    return metadataFailure('malformed', UPDATE_METADATA_FALLBACK_REASON)
  }
  const version = payload.version.trim()
  if (!parseVersion(version)) {
    return metadataFailure('malformed', UPDATE_METADATA_FALLBACK_REASON)
  }
  if (!parseVersion(currentVersion)) {
    return metadataFailure('malformed', UPDATE_METADATA_FALLBACK_REASON)
  }
  if (compareVersions(version, currentVersion) <= 0) {
    return metadataFailure('version-not-increased', UPDATE_VERSION_NOT_INCREASED_REASON)
  }

  if (!('files' in payload) || payload.files === undefined || payload.files === null) {
    return metadataFailure('missing-field', '更新元数据缺少安装包信息,已回退到手动下载')
  }
  if (!Array.isArray(payload.files)) {
    return metadataFailure('malformed', UPDATE_METADATA_FALLBACK_REASON)
  }
  if (payload.files.length === 0) {
    return metadataFailure('no-platform-package', '当前平台没有可用的更新包,已回退到手动下载')
  }

  const files: Array<{ url: string; sha512: string }> = []
  for (const rawFile of payload.files) {
    if (!rawFile || typeof rawFile !== 'object' || Array.isArray(rawFile)) {
      return metadataFailure('malformed', UPDATE_METADATA_FALLBACK_REASON)
    }
    const file = rawFile as Record<string, unknown>
    if (!('url' in file) || !('sha512' in file)) {
      return metadataFailure('missing-field', '更新元数据缺少安装包字段,已回退到手动下载')
    }
    if (typeof file.url !== 'string' || typeof file.sha512 !== 'string') {
      return metadataFailure('malformed', UPDATE_METADATA_FALLBACK_REASON)
    }
    const url = file.url.trim()
    const sha512 = file.sha512.trim()
    if (!url || !sha512) {
      return metadataFailure('missing-field', '更新元数据缺少安装包字段,已回退到手动下载')
    }
    if (url.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) {
      try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          return metadataFailure('malformed', UPDATE_METADATA_FALLBACK_REASON)
        }
      } catch {
        return metadataFailure('malformed', UPDATE_METADATA_FALLBACK_REASON)
      }
    }
    if (file.size !== undefined && (typeof file.size !== 'number' || !Number.isFinite(file.size) || file.size <= 0)) {
      return metadataFailure('malformed', UPDATE_METADATA_FALLBACK_REASON)
    }
    files.push({ url, sha512 })
  }

  if (!files.some((file) => matchesPlatformFile(file.url, platform))) {
    return metadataFailure('no-platform-package', '当前平台没有可用的更新包,已回退到手动下载')
  }
  return { valid: true, reason: null }
}

/** GitHub Release 标签已指向更高版本,但 latest.yml 里的版本号没有递增。 */
export function isReleaseTagNewerThanVersion(tag: unknown, currentVersion: string): boolean {
  if (typeof tag !== 'string') return false
  const normalized = tag.trim().replace(/^[vV]/, '')
  if (!normalized || !parseVersion(normalized) || !parseVersion(currentVersion)) return false
  try {
    return compareVersions(normalized, currentVersion) > 0
  } catch {
    return false
  }
}

/** 提取发布说明,只保留纯文本;渲染层必须用 textContent 展示。 */
export function extractReleaseNotes(source: unknown): string | null {
  if (typeof source === 'string') return source.trim() || null
  if (Array.isArray(source)) {
    const notes = source
      .filter((item): item is string =>
        typeof item === 'string' ? Boolean(item.trim()) : extractReleaseNotes(item) !== null
      )
      .map((item) => (typeof item === 'string' ? item.trim() : extractReleaseNotes(item) ?? ''))
      .filter(Boolean)
    return notes.length ? notes.join('\n\n') : null
  }
  if (!source || typeof source !== 'object') return null
  const payload = source as Record<string, unknown>
  for (const key of ['body', 'note', 'markdown']) {
    if (typeof payload[key] === 'string' && payload[key].trim()) {
      return payload[key].trim()
    }
  }
  return null
}
