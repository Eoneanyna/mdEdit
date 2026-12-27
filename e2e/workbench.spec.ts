import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

let harness: AppHarness | undefined
test.beforeEach(async () => { harness = await launchApp() })
test.afterEach(async () => {
  const current = harness
  harness = undefined
  await current?.dispose()
})

test('专注写作可退回原有布局，窄窗只显示一侧面板', async () => {
  const { app, win } = harness!
  const sidebar = win.locator('#sidebar')
  const assistant = win.locator('#ai-drawer')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1150, 740))
  await expect.poll(() => win.locator('.sidebar__brand img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await win.locator('#btn-ai').click()
  await expect(assistant).toBeVisible()
  await expect(sidebar).toBeVisible()
  await win.locator('#btn-focus').click()
  await expect(sidebar).toBeHidden()
  await expect(assistant).toBeHidden()
  await expect(win.locator('#btn-focus')).toHaveAttribute('aria-pressed', 'true')
  await win.keyboard.press('Escape')
  await expect(assistant).toBeVisible()
  await expect(sidebar).toBeVisible()

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(680, 480))
  await expect(sidebar).toBeHidden()
  await expect(assistant).toBeVisible()
  await expect(win.locator('#ai-send')).toBeInViewport()
  await win.locator('#ai-drawer-close').click()
  await expect(sidebar).toBeVisible()
  await expect(assistant).toHaveAttribute('inert', '')
  await expect(win.locator('.ProseMirror')).toBeFocused()
  await expect(win.locator('#btn-source')).toBeInViewport()
})

test('外观与侧栏宽度独立保存，源码预览不改正文和脏标记', async () => {
  const { win } = harness!
  const source = '# 原始格式\n\n* 第一项\n* 第二项\n\n'
  const dir = makeWorkspace({ '格式.md': source, '原文.txt': '纯文本' })
  const open = (name: string) => win.evaluate(p => (window as unknown as PageHooks).__actions.openPath(p), join(dir, name))
  await open('格式.md')
  await win.locator('#btn-source').click()
  await expect(win.locator('#source-text')).toHaveValue(source)
  await expect(win.locator('#source-text')).toHaveAttribute('readonly', '')
  await win.keyboard.press('Escape')
  await expect(win.locator('#source-dialog')).toBeHidden()
  expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(false)
  await win.locator('.sidebar__resize').press('ArrowRight')
  await win.locator('#btn-style').click()
  await win.selectOption('#theme', 'dark')
  await win.selectOption('#measure', 'compact')
  await win.selectOption('#text-size', '18')
  await win.keyboard.press('Escape')
  await open('原文.txt')
  await expect(win.locator('#btn-source')).toBeHidden()
  await win.reload()
  await win.waitForFunction(() => !!(window as unknown as PageHooks).__actions)
  await expect(win.locator('html')).toHaveCSS('color-scheme', 'dark')
  await expect(win.locator('#sidebar')).toHaveCSS('width', '260px')
  await expect(win.locator('.ProseMirror')).toHaveCSS('max-width', '692px')
  await expect(win.locator('.ProseMirror')).toHaveCSS('font-size', '18px')
})

test('按方向键展开目录，回车打开文件，大纲通过键盘跳转', async () => {
  const { win } = harness!
  const path = makeWorkspace({ '目录/手册.md': '# 手册\n\n## 使用\n\n示例\n' })
  await win.evaluate(dir => (window as unknown as {__actions:{setWorkspace:(dir: string)=> Promise<void>}}).__actions.setWorkspace(dir), path)
  const folder = win.locator('.tree__row').first()
  await folder.focus()
  await folder.press('ArrowRight')
  await expect(win.locator('.tree__row')).toHaveCount(2)
  await win.keyboard.press('ArrowDown')
  await expect(win.locator('.tree__row').last()).toBeFocused()
  await win.keyboard.press('Enter')
  await expect(win.locator('.tab__label')).toHaveText('手册.md')
  await win.locator('[data-tab="outline"]').click()
  await win.locator('.outline__item').last().press('Enter')
  await expect(win.locator('.outline__item').last()).toHaveAttribute('aria-current', 'location')
})

test('打开文首含图片的文档，直接输入不覆盖原图', async () => {
  const { win } = harness!
  const dir = makeWorkspace({ '图片.md': '![封面](cover.png)\n\n正文与![标记](mark.png)插图\n' })
  const file = join(dir, '图片.md')
  await win.evaluate(path => (window as unknown as PageHooks).__actions.openPath(path), file)
  await expect(win.locator('.milkdown-image-block')).toHaveCount(1)
  await win.keyboard.insertText('新增')
  await expect(win.locator('.ProseMirror')).toContainText('新增正文')
  expect(await win.evaluate(() => (window as unknown as PageHooks).__actions.save())).toBe(true)
  const saved = readFileSync(file, 'utf8')
  expect(saved).toContain('![封面](cover.png)')
  expect(saved).toContain('新增正文与![标记](mark.png)插图')
})
