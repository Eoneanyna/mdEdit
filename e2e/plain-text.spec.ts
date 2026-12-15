import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

const TXT_FIXTURE = [
  '# 标题',
  '',
  '* 列表项',
  '',
  '**粗体** 与 `代码`',
  '',
  '| 表头 |',
  '| --- |',
  '| 单元格 |',
  '',
  '1. 有序 [链接](https://example.com)',
  ''
].join('\n')

let harness: AppHarness | undefined

test.beforeEach(async () => {
  harness = await launchApp()
})

test.afterEach(async () => {
  const current = harness
  harness = undefined
  if (current) await current.dispose()
})

test('.txt 按纯文本编辑:打开再保存内容逐字节不变,状态栏提示纯文本', async () => {
  const { win } = harness!
  const file = join(makeWorkspace({ '笔记.txt': TXT_FIXTURE }), '笔记.txt')

  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe(
    '笔记.txt'
  )

  expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.kind)).toBe('text')
  expect(await win.evaluate(() => (window as unknown as PageHooks).__editor.getMode())).toBe('text')
  expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(false)

  // 界面可感知:状态栏显示「纯文本」,Markdown 编辑区被纯文本编辑区取代
  await expect(win.locator('#status-mode')).toHaveText('纯文本')
  await expect(win.locator('#status-mode')).toBeVisible()
  await expect(win.locator('.plain-text-editor__input')).toBeVisible()
  // 原样显示,没有把 # 渲染成标题、** 渲染成粗体
  expect(await win.locator('.plain-text-editor__input').inputValue()).toBe(TXT_FIXTURE)
  // Markdown 编辑区整体隐藏,不会被当作正文展示
  await expect(win.locator('.ProseMirror')).toBeHidden()
  await expect(win.locator('.ProseMirror h1').first()).toBeHidden()

  expect(await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))).toBe(true)
  expect(readFileSync(file, 'utf-8')).toBe(TXT_FIXTURE)
})

test('.txt 编辑后只改编辑处,其余 Markdown 符号原样保留', async () => {
  const { win } = harness!
  const file = join(makeWorkspace({ '笔记.txt': TXT_FIXTURE }), '笔记.txt')

  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe(
    '笔记.txt'
  )

  // 用查找替换做一次真实编辑:只改「粗体」两个字
  await win.evaluate(() => (window as unknown as PageHooks).__search.open())
  const bar = win.locator('.search-bar')
  await bar.locator('[data-role="query"]').fill('粗体')
  await expect(bar.locator('[data-role="count"]')).toHaveText('1/1')
  await bar.locator('[data-role="replace"]').fill('加粗')
  await bar.locator('[data-act="replace-all"]').click()
  await win.evaluate(() => (window as unknown as PageHooks).__search.close())

  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(true)
  expect(await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))).toBe(true)

  expect(readFileSync(file, 'utf-8')).toBe(TXT_FIXTURE.replace('**粗体**', '**加粗**'))
})

test('.md 文件不回归:仍走 Markdown 模式,状态栏不显示纯文本', async () => {
  const { win } = harness!
  const file = join(makeWorkspace({ '文档.md': '# 标题\n\n**粗体**\n' }), '文档.md')

  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe(
    '文档.md'
  )

  expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.kind)).toBe('markdown')
  await expect(win.locator('#status-mode')).toBeHidden()
  await expect(win.locator('.ProseMirror h1')).toHaveCount(1)
  await expect(win.locator('.ProseMirror strong')).toHaveCount(1)

  expect(await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))).toBe(true)
  expect(readFileSync(file, 'utf-8')).toBe('# 标题\n\n**粗体**\n')
})

test('含表格的 .md 打开再保存逐字节一致:分隔行、对齐冒号原样保留', async () => {
  const { win } = harness!
  const source =
    '# 表\n\n| 左 | 中 | 右 |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |\n\n> 引用\n\n- 列表\n'
  const file = join(makeWorkspace({ '表.md': source }), '表.md')

  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe(
    '表.md'
  )
  expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(false)

  expect(await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))).toBe(true)
  expect(readFileSync(file, 'utf-8')).toBe(source)
})
