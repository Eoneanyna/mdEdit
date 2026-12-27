import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

type Hooks = PageHooks & {
  clickedAt: number
  __editor: { setCursor: (pos: number) => void; getCursor: () => number; focus: () => void }
  __actions: { setWorkspace: (path: string) => Promise<void> }
}
let harness: AppHarness | undefined
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
test.beforeEach(async () => { harness = await launchApp() })
test.afterEach(async () => {
  const current = harness
  harness = undefined
  await current?.dispose()
})

async function openSource(win: Page, source: string, files: Record<string, string>) {
  const dir = makeWorkspace({ '甲/说明.md': source, ...files })
  await win.evaluate(async ([root, name]) => {
    const { __actions } = window as unknown as Hooks
    __actions.setAutoSave(false)
    await __actions.setWorkspace(root)
    await __actions.openPath(name)
  }, [dir, join(dir, '甲', '说明.md')])
  return dir
}

test('中文相对链接按目录定位同名文件和重复标题，继续预览再返回，光标及滚动保持不变', async () => {
  const { win } = harness!
  const source = '# 说明\n\n' + '保留当前段落\n\n'.repeat(48) + '[去乙](../乙/项目%20笔记.md#参考-1)\n\n' + '后续段落\n\n'.repeat(20)
  const dir = await openSource(win, source, {
    '甲/项目 笔记.md': '同名的甲文件',
    '乙/项目 笔记.md': '# 乙的笔记\n\n## 参考\n\n第一处\n\n## 参考\n\n第二处\n\n[读记录](记录.txt)',
    '乙/记录.txt': '# 这是纯文本\n'
  })
  const link = win.locator('.ProseMirror a').first()
  await win.evaluate(() => {
    const { __editor } = window as unknown as Hooks
    __editor.setCursor(3)
    __editor.focus()
  })
  // locator.click 会在链接浮层出现时自行滚动重试，返回位置以用户实际按下鼠标时为准。
  await link.evaluate(node => {
    node.scrollIntoView({ block: 'center' })
    node.addEventListener('pointerdown', () => {
      const hooks = window as unknown as Hooks
      hooks.clickedAt = document.querySelector('#editor-host')!.scrollTop
    }, { once: true })
  })
  const inspect = () => win.evaluate(() => {
    const { __doc, __actions, __editor } = window as unknown as Hooks
    return { cursor: __editor.getCursor(), dirty: __doc.dirty, count: __actions.tabs.list().length,
      top: document.querySelector('#editor-host')!.scrollTop }
  })
  const before = await inspect()
  expect(before.top).toBeGreaterThan(100)
  await link.click({ modifiers: [mod] })
  const clickedAt = await win.evaluate(() => (window as unknown as Hooks).clickedAt)
  expect(clickedAt).toBeGreaterThan(100)
  await expect(win.locator('#link-path')).toHaveText('乙/项目 笔记.md')
  await expect(win.locator('#link-content h2').last()).toHaveClass(/link-heading-target/)
  await expect(win.locator('#link-content h2').first()).not.toHaveClass(/link-heading-target/)
  await win.locator('#link-content a').click()
  await expect(win.locator('#link-content pre')).toHaveText('# 这是纯文本')
  await win.locator('#link-back').click()
  await expect(win.locator('#link-content h2').last()).toHaveClass(/link-heading-target/)
  await win.keyboard.press('Escape')
  await expect(win.locator('#link-drawer')).toBeHidden()
  await expect.poll(inspect).toEqual({ ...before, top: clickedAt })
  expect(readFileSync(join(dir, '甲', '说明.md'), 'utf8')).toBe(source)
})

test('失效锚点显示全文，允许改选标题后打开，失效文件和越界路径不打开标签', async () => {
  const { win } = harness!
  await openSource(win, '[失效](../目标.md#已经改名)\n\n[丢失](missing.md)\n\n[越界](../../outside.md)', {
    '目标.md': '# 正确标题\n\n可读内容\n\n## 末节\n\n参考'
  })
  const links = win.locator('.ProseMirror a')
  await links.nth(1).click({ modifiers: [mod] })
  await expect(win.locator('#link-note')).toContainText('找不到')
  await expect(win.locator('#link-open')).toBeDisabled()
  await links.nth(2).click({ modifiers: [mod] })
  await expect(win.locator('#link-note')).toContainText('工作区之外')
  await expect(win.locator('.tab__label')).toHaveCount(1)
  await links.first().click({ modifiers: [mod] })
  await expect(win.locator('#link-note')).toContainText('未找到标题')
  await expect(win.locator('#link-content')).toContainText('可读内容')
  await win.selectOption('#link-heading', '1')
  await expect(win.locator('#link-content .link-heading-target')).toHaveText('末节')
  await win.locator('#link-open').click()
  await expect(win.locator('#link-drawer')).toBeHidden()
  await expect(win.locator('.tab.is-active .tab__label')).toHaveText('目标.md')
  await expect.poll(() => win.evaluate(() => getSelection()?.anchorNode?.parentElement?.closest('h2')?.textContent)).toBe('末节')
})

test('光标处预览本页编辑稿，窄窗与助手切换不会挤压编辑器', async () => {
  const { win, app } = harness!
  await openSource(win, '[翻到此处](#标题)\n\n## 标题\n\n原文\n', {})
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(720, 530))
  await win.evaluate(() => {
    const { __editor } = window as unknown as Hooks
    __editor.setMarkdown('[翻到此处](#标题)\n\n## 标题\n\n未保存的文字\n')
    __editor.setCursor(2)
  })
  await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.items.find(m => m.label === '视图')?.submenu?.items.find(m => m.label === '预览光标处的链接')
    if (!item) throw new Error('缺少链接预览菜单')
    item.click()
  })
  await expect(win.locator('#link-content')).toContainText('未保存的文字')
  await expect(win.locator('#link-path')).toContainText('编辑中的副本')
  await expect(win.locator('#sidebar')).toBeHidden()
  await expect(win.locator('#link-close')).toBeInViewport()
  await win.keyboard.press('Escape')
  await expect(win.locator('#sidebar')).toBeVisible()
  await expect(win.locator('#save-label')).toHaveText('未保存')
})
