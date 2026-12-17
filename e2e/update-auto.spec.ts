import { expect, test } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

const packageJson = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
  version: string
}
const currentVersion = packageJson.version
const versionParts = currentVersion.split('.')
const newerVersion = `${versionParts.slice(0, 2).join('.')}.${Number(versionParts[2]) + 1}`
const UPDATER_VERSION_ENV = 'MDEDIT_UPDATER_TEST_VERSION'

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
  releaseNotes: string | null
  error: string | null
  preferences: {
    autoCheck: boolean
    autoDownload: boolean
    installOnQuit: boolean
    skippedVersion: string | null
  }
}

interface SaveDialogEntry {
  message?: string
  detail?: string
  buttons?: string[]
}

let harness: AppHarness | undefined

async function stopHarness(): Promise<void> {
  const current = harness
  harness = undefined
  if (current) await current.dispose()
}

test.afterEach(async () => {
  await stopHarness()
})

async function launchWithUpdater(
  options: { version?: string; userData?: string } = {}
): Promise<AppHarness> {
  const launched = await launchApp({
    env: { ...process.env, [UPDATER_VERSION_ENV]: options.version ?? newerVersion },
    ...(options.userData ? { userData: options.userData } : {})
  })
  harness = launched
  return launched
}

/** 触发菜单项,走的是与真实点击相同的 IPC 通道 */
async function clickMenu(app: AppHarness['app'], channel: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, name) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send(name)
  }, channel)
}

async function updaterCalls(app: AppHarness['app']): Promise<UpdaterCalls> {
  return app.evaluate(() => {
    const hooks = (
      globalThis as unknown as {
        __mdeditUpdaterTest: { getCalls(): UpdaterCalls }
      }
    ).__mdeditUpdaterTest
    return hooks.getCalls()
  })
}

async function updaterState(app: AppHarness['app']): Promise<UpdaterState> {
  return app.evaluate(() => {
    const hooks = (
      globalThis as unknown as {
        __mdeditUpdaterTest: { getState(): UpdaterState }
      }
    ).__mdeditUpdaterTest
    return hooks.getState()
  })
}

async function failNextDownload(app: AppHarness['app'], message: string): Promise<void> {
  await app.evaluate((_electron, reason) => {
    const hooks = (
      globalThis as unknown as {
        __mdeditUpdaterTest: { failNextDownload(message: string): void }
      }
    ).__mdeditUpdaterTest
    hooks.failNextDownload(reason)
  }, message)
}

async function failNextInstall(app: AppHarness['app'], message: string): Promise<void> {
  await app.evaluate((_electron, reason) => {
    const hooks = (
      globalThis as unknown as {
        __mdeditUpdaterTest: { failNextInstall(message: string): void }
      }
    ).__mdeditUpdaterTest
    hooks.failNextInstall(reason)
  }, message)
}

/**
 * 替换主进程原生保存/放弃/取消对话框的返回值。
 * 安装更新复用未保存保护,借此验证取消、保存与不保存三条路径。
 */
async function stubSaveDialog(app: AppHarness['app'], response: number): Promise<void> {
  await app.evaluate(({ dialog }, result) => {
    const log: SaveDialogEntry[] = []
    ;(globalThis as unknown as { __saveDialogLog: SaveDialogEntry[] }).__saveDialogLog = log
    Object.assign(dialog, {
      showMessageBox: async (...args: unknown[]) => {
        const raw = args.length > 1 ? args[1] : args[0]
        const options = (raw ?? {}) as SaveDialogEntry
        log.push({ message: options.message, detail: options.detail, buttons: options.buttons })
        return { response: result, checkboxChecked: false }
      }
    })
  }, response)
}

async function saveDialogLog(app: AppHarness['app']): Promise<SaveDialogEntry[]> {
  return app.evaluate(
    () => (globalThis as unknown as { __saveDialogLog?: SaveDialogEntry[] }).__saveDialogLog ?? []
  )
}

async function readSettings(app: AppHarness['app']): Promise<Record<string, unknown>> {
  const userData = await app.evaluate(({ app }) => app.getPath('userData'))
  const target = join(userData, 'settings.json')
  return existsSync(target)
    ? (JSON.parse(readFileSync(target, 'utf-8')) as Record<string, unknown>)
    : {}
}

async function openDirtyDocument(app: AppHarness, content: string): Promise<string> {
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
  // __doc.dirty 是即时计算;等主进程标题出现 ● 才能确定 IPC 已同步脏状态
  await expect
    .poll(() =>
      app.app.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle() ?? ''
      )
    )
    .toContain('●')
  return file
}

async function downloadOnce(win: AppHarness['win']): Promise<void> {
  const dialog = win.locator('.update-dialog')
  await expect(dialog).toContainText('发现新版本', { timeout: 10_000 })
  await dialog.getByRole('button', { name: '仅本次下载' }).click()
  await expect(dialog).toContainText('更新已下载')
}

test('启动延迟检查发现新版本:选择前不下载,开启自动更新后持久化并下载', async () => {
  const { app, win } = await launchWithUpdater()
  const dialog = win.locator('.update-dialog')
  await expect(dialog).toBeVisible({ timeout: 10_000 })
  await expect(dialog).toContainText('发现新版本')
  await expect(dialog).toContainText(newerVersion)
  await expect(dialog).toContainText(currentVersion)
  await expect(dialog.locator('.prompt__btn')).toHaveText([
    '跳过此版本',
    '暂不更新',
    '仅本次下载',
    '开启自动更新并下载'
  ])

  const beforeChoice = await updaterCalls(app)
  expect(beforeChoice.check).toBeGreaterThanOrEqual(1)
  expect(beforeChoice.download).toBe(0)
  expect((await updaterState(app)).preferences.autoDownload).toBe(false)
  expect((await readSettings(app)).autoUpdate).not.toBe(true)

  await dialog.getByRole('button', { name: '开启自动更新并下载' }).click()
  await expect(dialog).toContainText('更新已下载')
  await expect(dialog).toContainText(newerVersion)
  await expect(dialog.locator('.prompt__btn')).toHaveText(['退出时安装', '立即重启安装'])
  await expect.poll(async () => (await updaterCalls(app)).download).toBe(1)
  expect((await updaterState(app)).preferences.autoDownload).toBe(true)
  await expect.poll(async () => (await readSettings(app)).autoUpdate).toBe(true)
})

test('开启自动更新持久化后,重启时新版本直接后台下载', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'mdedit-e2e-updater-'))
  const first = await launchWithUpdater({ userData })
  const firstDialog = first.win.locator('.update-dialog')
  await expect(firstDialog).toContainText('发现新版本', { timeout: 10_000 })
  await firstDialog.getByRole('button', { name: '开启自动更新并下载' }).click()
  await expect(firstDialog).toContainText('更新已下载')
  await expect.poll(async () => (await readSettings(first.app)).autoUpdate).toBe(true)
  await stopHarness()

  const second = await launchWithUpdater({ userData })
  const secondDialog = second.win.locator('.update-dialog')
  await expect(secondDialog).toContainText('更新已下载', { timeout: 10_000 })
  await expect(secondDialog).toContainText(newerVersion)
  const calls = await updaterCalls(second.app)
  expect(calls.download).toBe(1)
  expect((await updaterState(second.app)).preferences.autoDownload).toBe(true)
})

test('下载校验失败给出可读错误并可重试,仅本次下载不持久化偏好', async () => {
  const { app, win } = await launchWithUpdater()
  await clickMenu(app, 'menu:check-update')
  const dialog = win.locator('.update-dialog')
  await expect(dialog).toContainText('发现新版本')
  await failNextDownload(app, 'sha512 checksum mismatch')
  await dialog.getByRole('button', { name: '仅本次下载' }).click()

  await expect(dialog).toContainText('下载更新失败')
  await expect(dialog).toContainText('更新包校验失败,请重试')
  await expect(dialog.locator('.prompt__btn')).toHaveText(['重试', '关闭'])
  expect(await win.evaluate(() => document.querySelector('.ProseMirror') !== null)).toBe(true)
  expect((await updaterCalls(app)).download).toBe(1)
  expect((await updaterState(app)).preferences.autoDownload).toBe(false)
  expect((await readSettings(app)).autoUpdate).not.toBe(true)

  await dialog.getByRole('button', { name: '重试' }).click()
  await expect(dialog).toContainText('更新已下载')
  await expect.poll(async () => (await updaterCalls(app)).download).toBe(2)
  expect((await updaterState(app)).preferences.autoDownload).toBe(false)
})

test('立即重启安装复用未保存保护:选择取消则既不重启也不安装', async () => {
  const launched = await launchWithUpdater()
  const { app, win } = launched
  await downloadOnce(win)
  await openDirtyDocument(launched, '改过的内容\n')

  await stubSaveDialog(app, 2)
  const dialog = win.locator('.update-dialog')
  await dialog.getByRole('button', { name: '立即重启安装' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await saveDialogLog(app)).length).toBe(1)
  const [prompt] = await saveDialogLog(app)
  expect(prompt).toMatchObject({
    message: '「草稿.md」有未保存的修改',
    detail: '安装更新前是否保存这些修改?',
    buttons: ['保存', '不保存', '取消']
  })
  await expect(win.locator('#status-hint')).toContainText('已取消安装更新')

  const calls = await updaterCalls(app)
  expect(calls.quitAndInstall).toBe(0)
  expect(calls.stopRag).toBe(0)
  expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(true)
  expect(await win.evaluate(() => document.querySelector('.ProseMirror') !== null)).toBe(true)
})

test('立即重启安装选择保存会落盘,随后停止 RAG 并执行安装', async () => {
  const launched = await launchWithUpdater()
  const { app, win } = launched
  await downloadOnce(win)
  const file = await openDirtyDocument(launched, '已保存的内容\n')

  await stubSaveDialog(app, 0)
  const dialog = win.locator('.update-dialog')
  await dialog.getByRole('button', { name: '立即重启安装' }).click()
  await expect.poll(() => readFileSync(file, 'utf-8')).toBe('已保存的内容\n')
  await expect.poll(async () => (await updaterCalls(app)).quitAndInstall).toBe(1)
  const calls = await updaterCalls(app)
  expect(calls.stopRag).toBe(1)
  expect((await updaterState(app)).status).toBe('installing')
  await expect(dialog).toBeHidden()
})

test('安装失败会回到已下载并提示可重试,重试后可再次安装', async () => {
  const launched = await launchWithUpdater()
  const { app, win } = launched
  await downloadOnce(win)
  await failNextInstall(app, 'installer exited')

  const dialog = win.locator('.update-dialog')
  await dialog.getByRole('button', { name: '立即重启安装' }).click()
  await expect(dialog).toContainText('安装更新失败')
  await expect(dialog).toContainText('安装更新失败,请稍后重试')
  await expect(dialog.locator('.prompt__btn')).toHaveText(['重试', '关闭'])

  expect(await updaterState(app)).toMatchObject({
    status: 'downloaded',
    availableVersion: newerVersion,
    preferences: { installOnQuit: false }
  })
  expect((await updaterCalls(app)).quitAndInstall).toBe(1)

  await dialog.getByRole('button', { name: '重试' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await updaterCalls(app)).quitAndInstall).toBe(2)
  expect((await updaterState(app)).status).toBe('installing')
})

test('退出时安装同样拦截未保存文档,确认后先停止 RAG 再安装', async () => {
  const launched = await launchWithUpdater()
  const { app, win } = launched
  await downloadOnce(win)
  await openDirtyDocument(launched, '退出前修改\n')

  const dialog = win.locator('.update-dialog')
  await dialog.getByRole('button', { name: '退出时安装' }).click()
  await expect(dialog).toBeHidden()
  await expect(win.locator('#status-hint')).toContainText('将在退出应用时安装更新')

  await stubSaveDialog(app, 1)
  await app.evaluate(({ app: electronApp }) => {
    electronApp.quit()
  })
  await expect.poll(async () => (await updaterCalls(app)).quitAndInstall, { timeout: 10_000 }).toBe(1)
  const [prompt] = await saveDialogLog(app)
  expect(prompt).toMatchObject({
    detail: '退出并安装更新前是否保存这些修改?',
    buttons: ['保存', '不保存', '取消']
  })
  const calls = await updaterCalls(app)
  expect(calls.stopRag).toBe(1)
  expect((await updaterState(app)).status).toBe('installing')
  expect(await win.evaluate(() => document.querySelector('.ProseMirror') !== null)).toBe(true)
})

test('新版本展示纯文本发布说明,取消下载后可重新下载', async () => {
  const { app, win } = await launchWithUpdater()
  const dialog = win.locator('.update-dialog')
  await expect(dialog).toContainText('发布说明预览', { timeout: 10_000 })
  await expect(dialog.locator('.update-dialog__notes')).toContainText('支持发布说明预览')

  await expect(dialog).toContainText('发现新版本')
  await app.evaluate(() => {
    const hooks = (
      globalThis as unknown as {
        __mdeditUpdaterTest: { cancelDownload(): void }
      }
    ).__mdeditUpdaterTest
    hooks.cancelDownload()
  })
  await dialog.getByRole('button', { name: '仅本次下载' }).click()
  await expect
    .poll(async () => (await updaterCalls(app)).events)
    .toContain('download-progress')
  await expect(win.locator('#status-hint')).toContainText(/正在下载更新|已取消更新下载/)
  await expect(win.locator('#status-hint')).toContainText('已取消更新下载')
  await expect(dialog).toBeHidden()
  await expect(win.locator('#status-hint')).toContainText('已取消更新下载')
  expect((await updaterState(app)).status).toBe('available')
  expect((await updaterCalls(app)).download).toBe(1)

  await clickMenu(app, 'menu:check-update')
  await expect(dialog).toContainText('发现新版本')
  await dialog.getByRole('button', { name: '仅本次下载' }).click()
  await expect(dialog).toContainText('更新已下载')
  await expect.poll(async () => (await updaterCalls(app)).download).toBe(2)
})

test('跳过版本持久化并抑制自动提示,手动检查仍重新提示', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'mdedit-e2e-updater-skip-'))
  const first = await launchWithUpdater({ userData })
  const dialog = first.win.locator('.update-dialog')
  await expect(dialog).toContainText(newerVersion, { timeout: 10_000 })
  await dialog.getByRole('button', { name: '跳过此版本' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await updaterState(first.app)).status).toBe('idle')
  expect((await updaterState(first.app)).preferences.skippedVersion).toBe(newerVersion)
  await expect.poll(async () => (await readSettings(first.app)).skippedUpdateVersion).toBe(newerVersion)
  await stopHarness()

  const second = await launchWithUpdater({ userData })
  await second.win.waitForTimeout(5_000)
  expect((await updaterState(second.app)).status).not.toBe('available')
  expect((await updaterCalls(second.app)).download).toBe(0)
  await clickMenu(second.app, 'menu:check-update')
  await expect(second.win.locator('.update-dialog')).toContainText(newerVersion)
})
