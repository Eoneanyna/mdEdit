// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  UPDATER_CACHE_MAX_AGE_MS,
  UPDATER_INCOMPLETE_MAX_AGE_MS,
  UPDATER_LOG_MAX_BYTES,
  UPDATER_LOG_MAX_ENTRIES
} from '@shared/update-schedule'
import {
  createUpdateMaintenance,
  readUpdateLog,
  readUpdaterCacheDirName,
  resolveUpdaterCacheDir
} from './maintenance'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mdedit-update-maint-'))
  dirs.push(dir)
  return dir
}

function makeMaintenance() {
  const root = tempDir()
  const cacheDir = join(root, 'cache', 'mdedit-updater')
  const logFile = join(root, 'userData', 'logs', 'updates.log')
  mkdirSync(join(cacheDir, 'pending'), { recursive: true })
  return { root, cacheDir, logFile, maintenance: createUpdateMaintenance({ cacheDir, logFile }) }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('更新缓存清理', () => {
  it('取消/损坏下载会清理 pending 与损坏缓存,不影响用户文件并记录清理日志', () => {
    const { root, cacheDir, maintenance } = makeMaintenance()
    const userDoc = join(root, 'document.md')
    writeFileSync(userDoc, '用户文档内容', 'utf-8')
    writeFileSync(join(cacheDir, 'pending', 'temp-mdEdit.exe'), 'partial', 'utf-8')
    writeFileSync(join(cacheDir, 'pending', 'update-info.json'), '{}', 'utf-8')
    writeFileSync(join(cacheDir, 'current.blockmap'), 'blockmap', 'utf-8')

    const removed = maintenance.cleanupIncomplete('checksum-failed')
    expect(removed).toBeGreaterThanOrEqual(2)
    expect(existsSync(join(cacheDir, 'pending'))).toBe(false)
    expect(existsSync(join(cacheDir, 'current.blockmap'))).toBe(false)
    expect(existsSync(userDoc)).toBe(true)
    expect(readFileSync(userDoc, 'utf-8')).toBe('用户文档内容')

    const log = readUpdateLog(maintenance.paths.logFile)
    expect(log).toContainEqual(
      expect.objectContaining({ type: 'cleanup', cleanup: 'checksum-failed' })
    )
  })

  it('启动时只清理过期的半成品,保留刚下载的完整包', () => {
    const { cacheDir, maintenance } = makeMaintenance()
    const now = Date.now()
    const staleTemp = join(cacheDir, 'pending', 'temp-stale.exe')
    const freshTemp = join(cacheDir, 'pending', 'temp-fresh.exe')
    const completed = join(cacheDir, 'pending', 'mdEdit-installer.exe')
    writeFileSync(staleTemp, 'old', 'utf-8')
    writeFileSync(freshTemp, 'new', 'utf-8')
    writeFileSync(completed, 'complete', 'utf-8')
    const oldTime = new Date(now - UPDATER_INCOMPLETE_MAX_AGE_MS - 1000)
    utimesSync(staleTemp, oldTime, oldTime)

    const removed = maintenance.cleanupIncomplete('startup', now)
    expect(removed).toBe(1)
    expect(existsSync(staleTemp)).toBe(false)
    expect(existsSync(freshTemp)).toBe(true)
    expect(existsSync(completed)).toBe(true)
  })

  it('清理超过保留期的旧缓存,保留新缓存', () => {
    const { cacheDir, maintenance } = makeMaintenance()
    const now = Date.now()
    const oldCache = join(cacheDir, 'old.exe')
    const newCache = join(cacheDir, 'new.exe')
    const oldPartial = join(cacheDir, 'pending', 'temp-old.exe')
    const freshPartial = join(cacheDir, 'pending', 'temp-new.exe')
    const oldPendingComplete = join(cacheDir, 'pending', 'old-installer.exe')
    const freshPendingComplete = join(cacheDir, 'pending', 'fresh-installer.exe')
    writeFileSync(oldCache, 'old', 'utf-8')
    writeFileSync(newCache, 'new', 'utf-8')
    writeFileSync(oldPartial, 'old', 'utf-8')
    writeFileSync(freshPartial, 'new', 'utf-8')
    writeFileSync(oldPendingComplete, 'old', 'utf-8')
    writeFileSync(freshPendingComplete, 'new', 'utf-8')
    const oldCacheTime = new Date(now - UPDATER_CACHE_MAX_AGE_MS - 1000)
    const oldPartialTime = new Date(now - UPDATER_INCOMPLETE_MAX_AGE_MS - 1000)
    utimesSync(oldCache, oldCacheTime, oldCacheTime)
    utimesSync(oldPartial, oldPartialTime, oldPartialTime)
    utimesSync(oldPendingComplete, oldCacheTime, oldCacheTime)

    const removed = maintenance.cleanupExpiredCache(now)
    expect(removed).toBe(3)
    expect(existsSync(oldCache)).toBe(false)
    expect(existsSync(oldPartial)).toBe(false)
    expect(existsSync(oldPendingComplete)).toBe(false)
    expect(existsSync(newCache)).toBe(true)
    expect(existsSync(freshPartial)).toBe(true)
    expect(existsSync(freshPendingComplete)).toBe(true)
    expect(readUpdateLog(maintenance.paths.logFile)).toContainEqual(
      expect.objectContaining({ type: 'cleanup', cleanup: 'cache-expired', removed: 3 })
    )
  })
})

describe('本地更新日志', () => {
  it('只记录时间/事件/错误/清理,忽略文档与发布说明内容', () => {
    const { maintenance } = makeMaintenance()
    const secret = 'SECRET_DOCUMENT_CONTENT_绝不应进入日志'
    const available = {
      type: 'available',
      manual: false,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseNotes: secret,
      preferences: {
        autoCheck: true,
        autoDownload: false,
        installOnQuit: false,
        skippedVersion: null
      },
      documentContent: secret
    } as unknown as Parameters<typeof maintenance.log>[0]
    maintenance.log(available)
    maintenance.log({
      type: 'download-failed',
      version: '0.4.0',
      error: '更新包校验失败,请重试',
      preferences: {
        autoCheck: true,
        autoDownload: true,
        installOnQuit: false,
        skippedVersion: null
      }
    })
    maintenance.cleanupIncomplete('download-canceled')

    const content = readFileSync(maintenance.paths.logFile, 'utf-8')
    expect(content).not.toContain(secret)
    expect(content).not.toContain('documentContent')
    const entries = readUpdateLog(maintenance.paths.logFile)
    expect(entries.map((entry) => entry.type)).toEqual([
      'available',
      'download-failed',
      'cleanup'
    ])
    for (const entry of entries) {
      expect(new Date(entry.time).toString()).not.toBe('Invalid Date')
    }
    expect(entries[1].error).toBe('更新包校验失败,请重试')
    expect(entries[2]).toMatchObject({ cleanup: 'download-canceled' })
  })

  it('超过条数与字节上限时淘汰最旧记录', () => {
    const { maintenance } = makeMaintenance()
    const preferences = {
      autoCheck: true,
      autoDownload: false,
      installOnQuit: false,
      skippedVersion: null
    }
    const total = UPDATER_LOG_MAX_ENTRIES + 100
    for (let index = 0; index < total; index += 1) {
      maintenance.log({
        type: 'check-failed',
        manual: false,
        error: `error-${index}-${'x'.repeat(400)}`,
        preferences
      })
    }
    const content = readFileSync(maintenance.paths.logFile, 'utf-8')
    expect(Buffer.byteLength(content, 'utf-8')).toBeLessThanOrEqual(UPDATER_LOG_MAX_BYTES)
    const entries = readUpdateLog(maintenance.paths.logFile)
    expect(entries.length).toBeLessThanOrEqual(UPDATER_LOG_MAX_ENTRIES)
    expect(entries.length).toBeGreaterThan(0)
    expect(entries[entries.length - 1].error).toContain(`error-${total - 1}-`)
    expect(entries[0].error).not.toContain('error-0-')
  })
})

describe('更新缓存位置解析', () => {
  const yml = 'provider: github\nowner: Eoneanyna\nrepo: mdEdit\nupdaterCacheDirName: mdedit-updater\n'

  it('打包版读取 app-update.yml 并对齐 electron-updater 的平台缓存目录', () => {
    const resources = tempDir()
    writeFileSync(join(resources, 'app-update.yml'), yml, 'utf-8')
    expect(readUpdaterCacheDirName(resources)).toBe('mdedit-updater')
    expect(
      resolveUpdaterCacheDir({
        isPackaged: true,
        platform: 'win32',
        resourcesPath: resources,
        appName: 'mdEdit',
        userDataDir: 'C:/userData',
        env: { LOCALAPPDATA: 'C:/LocalAppData' },
        homedir: 'C:/Users/test'
      })
    ).toBe(join('C:/LocalAppData', 'mdedit-updater'))
    expect(
      resolveUpdaterCacheDir({
        isPackaged: true,
        platform: 'linux',
        resourcesPath: resources,
        appName: 'mdEdit',
        userDataDir: '/home/test/.config/mdEdit',
        env: { XDG_CACHE_HOME: '/home/test/.cache-custom' },
        homedir: '/home/test'
      })
    ).toBe(join('/home/test/.cache-custom', 'mdedit-updater'))
    expect(
      resolveUpdaterCacheDir({
        isPackaged: true,
        platform: 'darwin',
        resourcesPath: resources,
        appName: 'mdEdit',
        userDataDir: '/Users/test/Library/Application Support/mdEdit',
        env: {},
        homedir: '/Users/test'
      })
    ).toBe(join('/Users/test', 'Library', 'Caches', 'mdedit-updater'))
  })

  it('开发/未打包环境固定在用户数据目录的更新缓存子目录', () => {
    expect(
      resolveUpdaterCacheDir({
        isPackaged: false,
        platform: 'win32',
        resourcesPath: undefined,
        appName: 'mdEdit',
        userDataDir: '/tmp/userData'
      })
    ).toBe(join('/tmp/userData', 'updater-cache'))
    expect(readUpdaterCacheDirName(undefined)).toBeNull()
  })
})
