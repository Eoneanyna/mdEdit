import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, type AppHarness } from './helpers'

let harness: AppHarness | undefined

const packageJson = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
  version: string
}
const versionParts = packageJson.version.split('.')
const currentVersion = packageJson.version
const newerVersion = `${versionParts.slice(0, 2).join('.')}.${Number(versionParts[2]) + 1}`
const currentRelease = {
  tag_name: `v${currentVersion}`,
  html_url: `https://github.com/Eoneanyna/mdEdit/releases/tag/v${currentVersion}`,
  draft: false,
  prerelease: false
}

test.beforeEach(async () => {
  harness = await launchApp()
})

test.afterEach(async () => {
  const current = harness
  harness = undefined
  if (current) await current.dispose()
})

/** 触发菜单项,走的是与真实点击相同的 IPC 通道 */
async function clickMenu(app: AppHarness['app'], channel: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, name) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send(name)
  }, channel)
}

/**
 * 在主进程替换 net.fetch,模拟 GitHub 的各种响应。
 * 对象用 json / ok / status 三个字段描述,避免把函数跨进程传递。
 */
async function stubReleaseApi(
  app: AppHarness['app'],
  response: { status: number; body?: unknown } | 'offline'
): Promise<void> {
  await app.evaluate(({ net }, resp) => {
    const stub = async () => {
      if (resp === 'offline') throw new Error('net::ERR_INTERNET_DISCONNECTED')
      return {
        ok: resp.status >= 200 && resp.status < 300,
        status: resp.status,
        json: async () => resp.body
      } as unknown as Response
    }
    Object.assign(net, { fetch: stub })
  }, response)
}

test('帮助菜单里有「检查更新」入口', async () => {
  const { app } = harness!
  const labels = await app.evaluate(({ Menu }) => {
    const helpMenu = Menu.getApplicationMenu()?.items.find((item) => item.label === '帮助')
    return helpMenu?.submenu?.items.map((item) => item.label) ?? []
  })
  expect(labels).toContain('检查更新…')
})

test('发现新版本:显示版本号,点「前往下载」打开 Release 页面', async () => {
  const { app, win } = harness!
  await stubReleaseApi(app, {
    status: 200,
    body: {
      tag_name: `v${newerVersion}`,
      html_url: `https://github.com/Eoneanyna/mdEdit/releases/tag/v${newerVersion}`,
      draft: false,
      prerelease: false
    }
  })
  // 拦下系统浏览器,只验证打开的是 Release 页面
  await app.evaluate(({ shell }) => {
    const log: string[] = []
    ;(globalThis as unknown as { __openedUrls: string[] }).__openedUrls = log
    Object.assign(shell, {
      openExternal: async (url: string) => {
        log.push(url)
      }
    })
  })

  await clickMenu(app, 'menu:check-update')
  const dialog = win.locator('.update-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('发现新版本')
  await expect(dialog).toContainText(newerVersion)
  await expect(dialog).toContainText(currentVersion)

  await dialog.getByRole('button', { name: '前往下载' }).click()
  await expect(dialog).toBeHidden()
  const opened = await app.evaluate(
    () => (globalThis as unknown as { __openedUrls?: string[] }).__openedUrls ?? []
  )
  expect(opened).toEqual([`https://github.com/Eoneanyna/mdEdit/releases/tag/v${newerVersion}`])
  // 编辑不受影响
  expect(await win.evaluate(() => document.querySelector('.ProseMirror') !== null)).toBe(true)
})

test('已是最新:显示当前版本', async () => {
  const { app, win } = harness!
  await stubReleaseApi(app, { status: 200, body: currentRelease })

  await clickMenu(app, 'menu:check-update')
  const dialog = win.locator('.update-dialog')
  await expect(dialog).toContainText('已是最新版本')
  await expect(dialog).toContainText(currentVersion)
  await dialog.getByRole('button', { name: '确定' }).click()
  await expect(dialog).toBeHidden()
})

test('GitHub 不可达或限流:优雅失败、可重试,不影响编辑', async () => {
  const { app, win } = harness!
  await stubReleaseApi(app, 'offline')

  await clickMenu(app, 'menu:check-update')
  const dialog = win.locator('.update-dialog')
  await expect(dialog).toContainText('检查更新失败')
  await expect(dialog).toContainText('无法连接 GitHub')
  // 没有未捕获异常把界面打坏
  expect(await win.evaluate(() => document.querySelector('.ProseMirror') !== null)).toBe(true)

  // 限流后重试:得到明确提示
  await stubReleaseApi(app, { status: 429 })
  await dialog.getByRole('button', { name: '重试' }).click()
  await expect(dialog).toContainText('过于频繁')

  // 再重试一次恢复到最新版本,证明重试链路通
  await stubReleaseApi(app, { status: 200, body: currentRelease })
  await dialog.getByRole('button', { name: '重试' }).click()
  await expect(dialog).toContainText('已是最新版本')
  await dialog.getByRole('button', { name: '确定' }).click()
  await expect(dialog).toBeHidden()
})
