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
  | 'error'
  | 'installing'

export interface AutoUpdateSnapshot {
  status: UpdaterStatus
  currentVersion: string
  availableVersion: string | null
  error: string | null
  autoUpdate: boolean
  installOnQuit: boolean
}

export type UpdaterEvent =
  | { type: 'checking'; manual: boolean }
  | { type: 'up-to-date'; manual: boolean; currentVersion: string; latestVersion: string }
  | { type: 'check-failed'; manual: boolean; error: string }
  | {
      type: 'available'
      manual: boolean
      currentVersion: string
      latestVersion: string
      autoUpdate: boolean
    }
  | { type: 'downloaded'; version: string }
  | { type: 'download-failed'; version: string | null; error: string }
  | { type: 'installing' }
  | { type: 'install-canceled' }
  | { type: 'install-failed'; error: string }
