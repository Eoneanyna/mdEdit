import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

// 允许为空:launchApp 失败时不能让 afterEach 拿着上一轮的陈旧 harness 再 dispose 一次,
// 那样会抛 "Cannot read properties of undefined",把真正的失败原因盖掉。
let harness: AppHarness | undefined

test.beforeEach(async () => {
  harness = await launchApp()
})

test.afterEach(async () => {
  const current = harness
  harness = undefined
  if (current) await current.dispose()
})

test('查找替换走真实 UI:计数、跳转、全部替换后落盘', async () => {
  const { win } = harness!
  const file = join(makeWorkspace({ '查找.md': 'alpha beta alpha gamma alpha\n' }), '查找.md')

  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe(
    '查找.md'
  )

  await win.evaluate(() => (window as unknown as PageHooks).__search.open())
  const bar = win.locator('.search-bar')
  const count = bar.locator('[data-role="count"]')

  await bar.locator('[data-role="query"]').fill('alpha')
  await expect(count).toHaveText('1/3')

  await bar.locator('[data-act="next"]').click()
  await expect(count).toHaveText('2/3')

  await bar.locator('[data-role="replace"]').fill('omega')
  await bar.locator('[data-act="replace-all"]').click()
  await expect(count).toHaveText('0/0')

  await win.evaluate(() => (window as unknown as PageHooks).__search.close())
  expect(await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))).toBe(true)
  expect(readFileSync(file, 'utf-8')).toBe('omega beta omega gamma omega\n')
})

test('查找跨粗体、斜体边界,全部替换后样式与周围文字不乱', async () => {
  const { win } = harness!
  const source = '重**点** 与 **重**点 与 重*点*\n'
  const file = join(makeWorkspace({ '跨样式.md': source }), '跨样式.md')

  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe(
    '跨样式.md'
  )

  await win.evaluate(() => (window as unknown as PageHooks).__search.open())
  const bar = win.locator('.search-bar')
  await bar.locator('[data-role="query"]').fill('重点')
  await expect(bar.locator('[data-role="count"]')).toHaveText('1/3')
  // 跨节点命中的 decoration 会按文本节点切片(一处命中可能拆成多个 span),
  // 故断言:当前项有高亮、且总高亮多于当前项,而不是按 DOM 节点数精确计数
  expect(await win.locator('.ProseMirror .search-hit--current').count()).toBeGreaterThanOrEqual(1)
  const totalHits = await win.locator('.ProseMirror .search-hit').count()
  const currentHits = await win.locator('.ProseMirror .search-hit--current').count()
  expect(totalHits).toBeGreaterThan(currentHits)
  expect(totalHits).toBeGreaterThanOrEqual(3)

  await bar.locator('[data-act="next"]').click()
  await expect(bar.locator('[data-role="count"]')).toHaveText('2/3')

  await bar.locator('[data-role="replace"]').fill('关键')
  await bar.locator('[data-act="replace-all"]').click()
  await expect(bar.locator('[data-role="count"]')).toHaveText('0/0')

  await win.evaluate(() => (window as unknown as PageHooks).__search.close())
  expect(await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))).toBe(true)
  // 替换文本沿用「命中起始处」的样式:
  // 重**点** 起点是普通文字 -> 关键; **重**点 起点在粗体内 -> **关键**; 重*点* 起点普通 -> 关键
  expect(readFileSync(file, 'utf-8')).toBe('关键 与 **关键** 与 关键\n')
})
