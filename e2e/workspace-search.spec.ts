import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

type SearchHooks = PageHooks & {
  __actions: { setWorkspace: (directory: string) => Promise<void> }
  __editor: { getSelection: () => { from: number; to: number; text: string } }
}

let harness: AppHarness
test.beforeEach(async () => { harness = await launchApp() })
test.afterEach(async () => { await harness?.dispose() })

test('工作区全文按文件分组，键盘选中重复词所在的 Markdown 行，点击可返回第一处', async () => {
  const { win } = harness
  const markdown = '# 材料\n\n首轮验收\n\n第二阶段交付前的最终**验收**记录\n'
  const dir = makeWorkspace({
    '项目/交付.md': markdown,
    '会议.txt': '另一个文件\n',
    'dist/副本.md': '验收\n',
    '.private/副本.txt': '验收\n'
  })
  await win.evaluate(path => (window as unknown as SearchHooks).__actions.setWorkspace(path), dir)
  await win.locator('[data-tab="search"]').click()
  const input = win.locator('#workspace-search-input')
  await expect(input).toBeFocused()
  await input.fill('验收')
  await expect(win.locator('.workspace-search__status')).toContainText('1 个文件 · 2 行')
  await expect(win.locator('.workspace-search__group')).toHaveCount(1)
  await expect(win.locator('.workspace-search__group')).toContainText('交付.md')
  const hits = win.locator('.workspace-search__hit')
  await expect(hits.locator('mark')).toHaveText(['验收', '验收'])
  await expect(hits.locator('span:first-child')).toHaveText(['3', '5'])
  await input.press('ArrowDown')
  await expect(hits.nth(1)).toHaveAttribute('aria-selected', 'true')
  await input.press('Enter')

  const activeParagraph = () => win.evaluate(() => {
    const selection = window.getSelection()
    return selection?.anchorNode?.parentElement?.closest('p')?.textContent
  })
  // 第一段末尾的“验收”离第二段开头更近，仅按行首估算会选错。
  await expect.poll(activeParagraph).toContain('第二阶段交付前的最终验收记录')
  await expect.poll(() => win.evaluate(() => (window as unknown as SearchHooks).__editor.getSelection().text)).toBe('验收')
  await hits.first().click()
  await expect.poll(activeParagraph).toBe('首轮验收')
  expect(await win.evaluate(() => (window as unknown as SearchHooks).__actions.tabs.list().length)).toBe(1)
  expect(readFileSync(join(dir, '项目/交付.md'), 'utf8')).toBe(markdown)
})

test('快速打开支持路径过滤和键盘选择，纯文本命中跳到正确行，切换工作区清空旧结果', async () => {
  const { win } = harness
  const dir = makeWorkspace({ 'sub/a.txt': '一号\r\n二号\r\n', 'sub/b.txt': '一号\r\n二号\r\n', 'other/a.txt': '三号' })
  await win.locator('#quick-open').click()
  await expect(win.locator('.workspace-search__open')).toBeVisible()
  await win.evaluate(path => (window as unknown as SearchHooks).__actions.setWorkspace(path), dir)
  const input = win.locator('#workspace-search-input')
  await input.fill('SUB/')
  await expect(win.locator('.workspace-search__file strong')).toHaveText(['a.txt', 'b.txt'])
  await input.press('ArrowUp')
  await input.press('Enter')
  await expect.poll(() => win.evaluate(() => (window as unknown as SearchHooks).__doc.name)).toBe('b.txt')
  await win.locator('[data-search-mode="content"]').click()
  await input.fill('号')
  await expect(win.locator('.workspace-search__group')).toHaveCount(3)
  const target = win.locator('.workspace-search__group[aria-label="sub/b.txt"] .workspace-search__hit')
  await target.nth(1).click()
  await expect.poll(() => win.evaluate(() => (window as unknown as SearchHooks).__editor.getSelection()))
    .toEqual({ text: '号', from: 4, to: 5 })
  const other = makeWorkspace({ 'notes.md': '全新的内容' })
  await win.evaluate(path => (window as unknown as SearchHooks).__actions.setWorkspace(path), other)
  await expect(input).toHaveValue('')
  await expect(win.locator('.workspace-search__hit')).toHaveCount(0)
  await input.fill('号')
  await expect(win.locator('.workspace-search__status')).toHaveText('没有匹配结果')
})
