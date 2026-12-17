import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir as osHomedir } from 'node:os'
import type { UpdaterEvent } from '@shared/update'
import {
  UPDATER_CACHE_MAX_AGE_MS,
  UPDATER_DEV_CACHE_DIR_NAME,
  UPDATER_INCOMPLETE_MAX_AGE_MS,
  UPDATER_LOG_DIR_NAME,
  UPDATER_LOG_FILE_NAME,
  UPDATER_LOG_MAX_BYTES,
  UPDATER_LOG_MAX_ENTRIES
} from '@shared/update-schedule'

export type UpdateCleanupReason =
  | 'download-failed'
  | 'checksum-failed'
  | 'download-canceled'
  | 'cache-expired'
  | 'incomplete-download'
  | 'startup'

export interface UpdateMaintenancePaths {
  /** electron-updater 实际使用的缓存根目录(含 pending/ 与旧版本文件)。 */
  cacheDir: string
  logFile: string
}

export interface UpdateMaintenance {
  paths: UpdateMaintenancePaths
  log(event: UpdaterEvent, error?: unknown): void
  cleanupIncomplete(reason: UpdateCleanupReason, now?: number): number
  cleanupExpiredCache(now?: number): number
}

export interface UpdaterCacheContext {
  isPackaged: boolean
  platform: NodeJS.Platform
  resourcesPath?: string
  appName: string
  userDataDir: string
  env?: NodeJS.ProcessEnv
  homedir?: string
  readFile?: (file: string) => string
}

/** 读取 app-update.yml 中的 updaterCacheDirName,与 electron-builder 打包输出保持一致。 */
export function readUpdaterCacheDirName(
  resourcesPath: string | undefined,
  readFile: (file: string) => string = (file) => readFileSync(file, 'utf-8')
): string | null {
  if (!resourcesPath) return null
  try {
    const config = readFile(join(resourcesPath, 'app-update.yml'))
    const match = /^updaterCacheDirName:\s*(.+?)\s*$/m.exec(config)
    if (!match) return null
    const raw = match[1].replace(/^['"]|['"]$/g, '').trim()
    return raw || null
  } catch {
    return null
  }
}

/**
 * 与 electron-updater 的缓存根目录保持一致:
 * Windows 使用 %LOCALAPPDATA%、Linux 使用 ~/.cache、macOS 使用 ~/Library/Caches;
 * 开发环境固定在 userData/updater-cache,避免触碰真实安装缓存。
 */
export function resolveUpdaterCacheDir(context: UpdaterCacheContext): string {
  if (!context.isPackaged) {
    return join(context.userDataDir, UPDATER_DEV_CACHE_DIR_NAME)
  }
  const env = context.env ?? process.env
  const home = context.homedir ?? osHomedir()
  let base: string
  if (context.platform === 'win32') {
    base = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
  } else if (context.platform === 'darwin') {
    base = join(home, 'Library', 'Caches')
  } else {
    base = env.XDG_CACHE_HOME || join(home, '.cache')
  }
  const dirName =
    readUpdaterCacheDirName(context.resourcesPath, context.readFile) || context.appName
  return join(base, dirName)
}

export function defaultMaintenancePaths(options: {
  userDataDir: string
  cacheDir: string
}): UpdateMaintenancePaths {
  return {
    cacheDir: options.cacheDir,
    logFile: join(options.userDataDir, UPDATER_LOG_DIR_NAME, UPDATER_LOG_FILE_NAME)
  }
}

type Clock = () => number

interface LogEntry {
  time: string
  type: string
  manual?: boolean
  version?: string
  error?: string
  cleanup?: string
  removed?: number
}

function eventSummary(event: UpdaterEvent): Omit<LogEntry, 'time'> {
  const summary: Omit<LogEntry, 'time'> = { type: event.type }
  if ('manual' in event) summary.manual = event.manual
  if ('version' in event && typeof event.version === 'string') {
    summary.version = event.version.slice(0, 128)
  }
  if ('latestVersion' in event && typeof event.latestVersion === 'string') {
    summary.version = event.latestVersion.slice(0, 128)
  }
  if ('error' in event) summary.error = String(event.error).slice(0, 2000)
  return summary
}

function listFiles(root: string): string[] {
  if (!existsSync(root)) return []
  const files: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const target = join(root, entry.name)
    if (entry.isDirectory()) files.push(...listFiles(target))
    else if (entry.isFile()) files.push(target)
  }
  return files
}

function mtimeOf(target: string, now: number): number {
  try {
    return statSync(target).mtimeMs
  } catch {
    return now
  }
}

/**
 * 更新维护:清理 electron-updater 的下载缓存并记录本地更新日志。
 * 日志仅包含更新事件、错误、清理动作与时间,不接受任何文档内容。
 */
export function createUpdateMaintenance(
  paths: UpdateMaintenancePaths,
  now: Clock = Date.now
): UpdateMaintenance {
  function readEntries(): LogEntry[] {
    if (!existsSync(paths.logFile)) return []
    const entries: LogEntry[] = []
    for (const line of readFileSync(paths.logFile, 'utf-8').split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line) as LogEntry
        if (parsed && typeof parsed === 'object' && typeof parsed.time === 'string') {
          entries.push(parsed)
        }
      } catch {
        // 损坏的单行直接丢弃,不影响后续有效记录
      }
    }
    return entries
  }

  function writeEntries(entries: LogEntry[]): void {
    mkdirSync(dirname(paths.logFile), { recursive: true })
    let kept = entries.slice(-UPDATER_LOG_MAX_ENTRIES)
    let text = kept.map((entry) => JSON.stringify(entry)).join('\n') + (kept.length ? '\n' : '')
    while (Buffer.byteLength(text, 'utf-8') > UPDATER_LOG_MAX_BYTES && kept.length > 1) {
      kept = kept.slice(1)
      text = kept.map((entry) => JSON.stringify(entry)).join('\n') + '\n'
    }
    writeFileSync(paths.logFile, text, 'utf-8')
  }

  function log(event: UpdaterEvent, error?: unknown): void {
    if (event.type === 'download-progress') return
    try {
      const summary = eventSummary(event)
      const entry: LogEntry = { time: new Date(now()).toISOString(), ...summary }
      if (error !== undefined && !entry.error) {
        entry.error = error instanceof Error ? error.message : String(error)
      }
      const entries = readEntries()
      entries.push(entry)
      writeEntries(entries)
    } catch {
      // 日志失败不影响更新与编辑
    }
  }

  function recordCleanup(reason: UpdateCleanupReason, removed: number): void {
    if (removed <= 0 && reason === 'startup') return
    try {
      const entries = readEntries()
      entries.push({
        time: new Date(now()).toISOString(),
        type: 'cleanup',
        cleanup: reason,
        removed
      })
      writeEntries(entries)
    } catch {
      // 清理日志失败不影响主流程
    }
  }

  function cleanupIncomplete(reason: UpdateCleanupReason, timestamp: number = now()): number {
    let removed = 0
    try {
      const pendingDir = join(paths.cacheDir, 'pending')
      for (const file of listFiles(pendingDir)) {
        const name = file.split(/[\\/]/).pop() ?? ''
        // 未完成的临时/半成品文件,或带失败/取消/损坏原因时清空整个 pending
        const isPartial = /^temp-/i.test(name) || name.endsWith('.part') || name.endsWith('.download')
        const isStale = timestamp - mtimeOf(file, timestamp) >= UPDATER_INCOMPLETE_MAX_AGE_MS
        if (reason === 'startup' || reason === 'incomplete-download') {
          if (!isPartial || !isStale) continue
        }
        try {
          rmSync(file, { force: true })
          removed += 1
        } catch {
          // 单个文件被占用时继续清理其余文件
        }
      }
      const force = reason === 'download-failed' || reason === 'checksum-failed' || reason === 'download-canceled'
      const remainingPayload = listFiles(pendingDir).filter((file) => {
        const name = file.split(/[\\/]/).pop() ?? ''
        return name !== 'update-info.json' && name !== 'current.blockmap'
      })
      if (force || (removed > 0 && remainingPayload.length === 0)) {
        removePendingMetadata(pendingDir)
      }
      if (reason === 'checksum-failed') {
        for (const file of listFiles(paths.cacheDir)) {
          if (file.startsWith(pendingDir)) continue
          try {
            unlinkSync(file)
            removed += 1
          } catch {
            // 旧缓存被占用时留给下次清理
          }
        }
      }
      if (removed > 0 || force) {
        try {
          removeEmptyDir(pendingDir)
        } catch {
          // 目录稍后可再次清理
        }
      }
    } catch {
      // 清理失败不影响编辑与下一次下载
    }
    if (removed > 0 || reason !== 'startup') recordCleanup(reason, removed)
    return removed
  }

  function cleanupExpiredCache(timestamp: number = now()): number {
    let removed = 0
    try {
      const pendingDir = join(paths.cacheDir, 'pending')
      for (const file of listFiles(paths.cacheDir)) {
        if (file.startsWith(pendingDir)) continue
        if (timestamp - mtimeOf(file, timestamp) >= UPDATER_CACHE_MAX_AGE_MS) {
          try {
            unlinkSync(file)
            removed += 1
          } catch {
            // 文件被占用时保留,下次启动再清理
          }
        }
      }
      for (const file of listFiles(pendingDir)) {
        const name = file.split(/[\\/]/).pop() ?? ''
        const isPartial = /^temp-/i.test(name) || name.endsWith('.part') || name.endsWith('.download')
        const age = timestamp - mtimeOf(file, timestamp)
        const expired = isPartial
          ? age >= UPDATER_INCOMPLETE_MAX_AGE_MS
          : age >= UPDATER_CACHE_MAX_AGE_MS
        if (expired) {
          try {
            unlinkSync(file)
            removed += 1
          } catch {
            // 同上
          }
        }
      }
      if (removed > 0) {
        const remaining = listFiles(pendingDir).filter((file) => {
          const name = file.split(/[\\/]/).pop() ?? ''
          return name !== 'update-info.json' && name !== 'current.blockmap'
        })
        if (remaining.length === 0) {
          removePendingMetadata(pendingDir)
          removeEmptyDir(pendingDir)
        }
      }
    } catch {
      // 清理失败不影响编辑
    }
    if (removed > 0) recordCleanup('cache-expired', removed)
    return removed
  }

  return {
    paths,
    log,
    cleanupIncomplete,
    cleanupExpiredCache
  }
}

function removePendingMetadata(pendingDir: string): void {
  for (const name of ['update-info.json', 'current.blockmap']) {
    try {
      rmSync(join(pendingDir, name), { force: true })
    } catch {
      // 忽略
    }
  }
}

function removeEmptyDir(dir: string): void {
  if (!existsSync(dir)) return
  if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true })
}

/** 读取并解析本地更新日志,跳过损坏行;供测试与诊断使用。 */
export function readUpdateLog(logFile: string): LogEntry[] {
  if (!existsSync(logFile)) return []
  return readFileSync(logFile, 'utf-8')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as LogEntry]
      } catch {
        return []
      }
    })
}
