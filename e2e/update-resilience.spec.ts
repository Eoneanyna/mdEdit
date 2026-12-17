import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

const packageJson = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
  version: string
}
const currentVersion = packageJson.version
const parts = currentVersion.split('.')
const newerVersion = `${parts.slice(0, 2).join('.')}.${Number(parts[2]) + 1}`

interface UpdaterCalls {
  check: number
  download: number
  quitAndInstall: number
  stopRag: number
  events: string[]
}

interface UpdaterState {
  status: string
  currentVersion: string
  availableVersion: string | null
  error: string | null
  offline: boolean
  preferences: {
    autoCheck: boolean
    autoDownload: boolean
    installOnQuit: boolean
    skippedVersion: string | null
  }
}

let harness: AppHarness | undefined

test.afterEach(async () => {
  const current = harness
  harness = undefined
  if (current) await current.dispose()
})

async function launchStage3(): Promise<AppHarness> {
  const launched = await launchApp({
    env: {
      ...process.env,
      MDEDIT_UPDATER_TEST_VERSION: 'none',
      MDEDIT_UPDATER_TEST_NO_STARTUP: '1'
    }
  })
  harness = launched
  return launched
}

async function callHook<T = unknown>(
  app: AppHarness['app'],
  method: string,
  ...args: unknown[]
): Promise<T> {
  return app.evaluate(
    (_electron, payload) => {
      const hooks = (
        globalThis as unknown as {
          __mdeditUpdaterTest: Record<string, (...input: unknown[]) => unknown>
        }
      ).__mdeditUpdaterTest
      const fn = hooks[payload.method]
      if (!fn) throw new Error(`missing hook ${payload.method}`)
      return Promise.resolve(fn(...payload.args)) as Promise<unknown>
    },
    { method, args }
  ) as Promise<T>
}

async function updaterCalls(app: AppHarness['app']): Promise<UpdaterCalls> {
  return callHook<UpdaterCalls>(app, 'getCalls')
}

async function updaterState(app: AppHarness['app']): Promise<UpdaterState> {
  return callHook<UpdaterState>(app, 'getState')
}

async function clickMenu(app: AppHarness['app'], channel: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, name) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send(name)
  }, channel)
}

async function stubReleaseApi(app: AppHarness['app'], version: string): Promise<void> {
  await app.evaluate(({ net }, target) => {
    Object.assign(net, {
      fetch: async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: `v${target}`,
            html_url: `https://github.com/Eoneanyna/mdEdit/releases/tag/v${target}`,
            draft: false,
            prerelease: false
          })
        }) as unknown as Response
    })
  }, version)
}

async function stubOpenExternal(app: AppHarness['app']): Promise<string[]> {
  await app.evaluate(({ shell }) => {
    const log: string[] = []
    ;(globalThis as unknown as { __openedUrls: string[] }).__openedUrls = log
    Object.assign(shell, {
      openExternal: async (url: string) => {
        log.push(url)
      }
    })
  })
  return []
}

async function openedUrls(app: AppHarness['app']): Promise<string[]> {
  return app.evaluate(
    () => (globalThis as unknown as { __openedUrls?: string[] }).__openedUrls ?? []
  )
}

async function openDirtyDocument(app: AppHarness, content: string): Promise<void> {
  const { win } = app
  await win.evaluate(() => (window as unknown as PageHooks).__actions.setAutoSave(false))
  const file = join(makeWorkspace({ '草稿.md': '原文\n' }), '草稿.md')
  await win.evaluate(
    (target: string) => (window as unknown as PageHooks).__actions.openPath(target),
    file
  )
  await expect
    .poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name))
    .toBe('草稿.md')
  await win.evaluate(
    (next: string) => (window as unknown as PageHooks).__editor.setMarkdown(next),
    content
  )
  await expect
    .poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.dirty))
    .toBe(true)
}

test('连续失败按退避自动重试并恢复,期间不弹模态框', async () => {
  const { app, win } = await launchStage3()
  await callHook(app, 'setAvailableVersion', newerVersion)
  await callHook(app, 'setRetryDelays', [500, 300])
  await callHook(app, 'setAutoCheckUpdate', true)
  await callHook(app, 'failChecks', 2, 'request timeout')

  await callHook(app, 'checkBackground')
  await expect.poll(async () => (await updaterState(app)).status).toBe('error')
  expect((await updaterCalls(app)).check).toBe(1)
  expect(await win.locator('.update-dialog').count()).toBe(0)

  // 连续失败两次后第三次成功;此时已无可用新版本,应安静回到空闲
  await callHook(app, 'setAvailableVersion', null)
  await expect
    .poll(async () => (await updaterState(app)).status, { timeout: 10_000 })
    .toBe('idle')
  const calls = await updaterCalls(app)
  expect(calls.check).toBeGreaterThanOrEqual(3)
  expect(calls.events.filter((type) => type === 'check-failed').length).toBeGreaterThanOrEqual(2)
  expect(calls.events).toContain('up-to-date')

  const paths = await callHook<{ cache: string; log: string }>(app, 'getPaths')
  const log = readFileSync(paths.log, 'utf-8')
  expect(log).toContain('"type":"check-failed"')
  expect(log).toContain('"type":"up-to-date"')
})

test('取消与损坏下载会清理未完成缓存,日志不包含用户文档', async () => {
  const { app, win } = await launchStage3()
  const secret = 'SECRET-DOC-CONTENT-绝不应出现在更新日志'
  await openDirtyDocument({ app, win }, secret)
  await callHook(app, 'setAvailableVersion', newerVersion)
  await clickMenu(app, 'menu:check-update')
  const dialog = win.locator('.update-dialog')
  await expect(dialog).toContainText('发现新版本')

  const paths = await callHook<{ cache: string; log: string }>(app, 'getPaths')
  const pending = join(paths.cache, 'pending')
  mkdirSync(pending, { recursive: true })
  writeFileSync(join(pending, 'temp-broken.exe'), 'partial', 'utf-8')
  writeFileSync(join(pending, 'update-info.json'), '{}', 'utf-8')

  await callHook(app, 'cancelDownload')
  await dialog.getByRole('button', { name: '仅本次下载' }).click()
  await expect.poll(async () => (await updaterState(app)).status).toBe('available')
  await expect(dialog).toBeHidden()
  expect(existsSync(pending)).toBe(false)
  expect(readFileSync(paths.log, 'utf-8')).toContain('"cleanup":"download-canceled"')

  mkdirSync(pending, { recursive: true })
  writeFileSync(join(pending, 'temp-corrupt.exe'), 'corrupt', 'utf-8')
  writeFileSync(join(pending, 'update-info.json'), '{}', 'utf-8')
  await callHook(app, 'failNextDownload', 'sha512 checksum mismatch')
  await clickMenu(app, 'menu:check-update')
  await expect(dialog).toContainText('发现新版本')
  await dialog.getByRole('button', { name: '仅本次下载' }).click()
  await expect(dialog).toContainText('下载更新失败')
  await expect(dialog).toContainText('更新包校验失败,请重试')
  await expect.poll(async () => (await updaterState(app)).status).toBe('error')
  expect(existsSync(pending)).toBe(false)
  expect(readFileSync(paths.log, 'utf-8')).toContain('"cleanup":"checksum-failed"')
  expect(readFileSync(paths.log, 'utf-8')).not.toContain(secret)
  expect((await updaterCalls(app)).download).toBe(2)
  expect(await win.evaluate(() => document.querySelector('.ProseMirror') !== null)).toBe(true)
  expect(
    await win.evaluate(() => (window as unknown as PageHooks).__editor.getMarkdown())
  ).toContain(secret)
})

test('下载完成使用非模态提示,可继续编辑并选择稍后处理', async () => {
  const { app, win } = await launchStage3()
  await callHook(app, 'setAvailableVersion', newerVersion)
  await clickMenu(app, 'menu:check-update')
  const dialog = win.locator('.update-dialog')
  await expect(dialog).toContainText('发现新版本')
  await dialog.getByRole('button', { name: '仅本次下载' }).click()
  await expect(dialog).toContainText('更新已下载')
  await expect(dialog.locator('.prompt__btn')).toHaveText(['退出时安装', '立即重启安装'])
  expect(await win.locator('.prompt-mask').count()).toBe(0)
  await expect(win.locator('.update-notice')).toBeVisible()

  // 提示存在时编辑区仍可输入
  await win.locator('.ProseMirror').click()
  await win.keyboard.type('nonmodal-edit')
  await expect
    .poll(() => win.evaluate(() => (window as unknown as PageHooks).__editor.getMarkdown()))
    .toContain('nonmodal-edit')

  await dialog.locator('.update-dialog__later').click()
  await expect(dialog).toBeHidden()
  await expect(win.locator('#status-hint')).toContainText('已下载')
  expect(await updaterState(app)).toMatchObject({
    status: 'downloaded',
    availableVersion: newerVersion
  })

  // 稍后可再次通过检查更新继续安装
  await clickMenu(app, 'menu:check-update')
  await expect(dialog).toContainText('更新已下载')
  expect(await win.locator('.prompt-mask').count()).toBe(0)
})

test('更新元数据异常优雅回退到手动下载页,不安装也不崩溃', async () => {
  const { app, win } = await launchStage3()
  await stubReleaseApi(app, newerVersion)
  await stubOpenExternal(app)
  await callHook(app, 'setAvailableVersion', newerVersion)
  await callHook(app, 'setAvailableMetadata', { version: newerVersion })

  await clickMenu(app, 'menu:check-update')
  const dialog = win.locator('.update-dialog')
  await expect(dialog).toContainText('发现新版本')
  await expect(dialog).toContainText('缺少安装包信息')
  await expect(dialog).toContainText(newerVersion)
  await dialog.getByRole('button', { name: '前往下载' }).click()
  await expect(dialog).toBeHidden()
  expect(await openedUrls(app)).toEqual([
    `https://github.com/Eoneanyna/mdEdit/releases/tag/v${newerVersion}`
  ])
  const calls = await updaterCalls(app)
  expect(calls.download).toBe(0)
  expect(calls.quitAndInstall).toBe(0)
  expect((await updaterState(app)).availableVersion).toBeNull()
  expect(await win.evaluate(() => document.querySelector('.ProseMirror') !== null)).toBe(true)
})

test('版本未递增或当前平台无可用包时同样回退手动下载页', async () => {
  const { app, win } = await launchStage3()
  await stubReleaseApi(app, newerVersion)
  await stubOpenExternal(app)
  await callHook(app, 'setAvailableVersion', newerVersion)
  const dialog = win.locator('.update-dialog')

  await callHook(app, 'setAvailableMetadata', {
    version: packageJson.version,
    files: [{ url: `mdEdit-${newerVersion}-win-x64.exe`, sha512: 'test-sha512' }]
  })
  await clickMenu(app, 'menu:check-update')
  await expect(dialog).toContainText('发现新版本')
  await expect(dialog).toContainText('更新版本号未递增')
  await dialog.getByRole('button', { name: '稍后' }).click()
  await expect(dialog).toBeHidden()

  await callHook(app, 'setAvailableMetadata', {
    version: newerVersion,
    files: [{ url: `mdEdit-${newerVersion}-mac-arm64.dmg`, sha512: 'test-sha512' }]
  })
  await clickMenu(app, 'menu:check-update')
  await expect(dialog).toContainText('发现新版本')
  await expect(dialog).toContainText('当前平台没有可用的更新包')
  await dialog.getByRole('button', { name: '稍后' }).click()
  await expect(dialog).toBeHidden()

  const calls = await updaterCalls(app)
  expect(calls.download).toBe(0)
  expect(calls.quitAndInstall).toBe(0)
  expect(await openedUrls(app)).toEqual([])
  expect(await win.evaluate(() => document.querySelector('.ProseMirror') !== null)).toBe(true)
})

test('离线时不请求且不弹窗,恢复后遵守自动检查偏好', async () => {
  const { app, win } = await launchStage3()
  await callHook(app, 'setOnline', false)
  await callHook(app, 'checkBackground')
  await expect.poll(async () => (await updaterState(app)).status).toBe('offline')
  expect((await updaterState(app)).offline).toBe(true)
  expect((await updaterCalls(app)).check).toBe(0)
  expect(await win.locator('.update-dialog').count()).toBe(0)
  await expect(win.locator('#status-hint')).toContainText('当前离线')

  // 自动检查关闭时,网络恢复不自动请求
  await callHook(app, 'setOnline', true)
  await win.waitForTimeout(300)
  expect((await updaterCalls(app)).check).toBe(0)
  await expect.poll(async () => (await updaterState(app)).status).toBe('idle')

  // 开启自动检查后,下次网络恢复会自动检查
  await callHook(app, 'setAutoCheckUpdate', true)
  await callHook(app, 'setOnline', false)
  await callHook(app, 'setOnline', true)
  await expect.poll(async () => (await updaterCalls(app)).check).toBe(1)
  await expect.poll(async () => (await updaterState(app)).status).toBe('idle')
})

test('旧更新缓存按保留期清理并记录清理日志', async () => {
  const { app } = await launchStage3()
  const paths = await callHook<{ cache: string; log: string }>(app, 'getPaths')
  mkdirSync(dirname(paths.cache), { recursive: true })
  mkdirSync(paths.cache, { recursive: true })
  const oldFile = join(paths.cache, 'old-installer.exe')
  const freshFile = join(paths.cache, 'fresh-installer.exe')
  writeFileSync(oldFile, 'old', 'utf-8')
  writeFileSync(freshFile, 'fresh', 'utf-8')
  const oldTime = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000)
  utimesSync(oldFile, oldTime, oldTime)
  const removed = await callHook<number>(app, 'cleanupExpiredCache')
  expect(removed).toBe(1)
  expect(existsSync(oldFile)).toBe(false)
  expect(existsSync(freshFile)).toBe(true)
  expect(readFileSync(paths.log, 'utf-8')).toContain('"cleanup":"cache-expired"')
})
