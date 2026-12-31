import { join } from 'node:path'
import { appendFileSync, readdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

let harness: AppHarness | undefined

test.beforeEach(async () => {
  harness = await launchApp()
})

test.afterEach(async () => {
  const current = harness
  harness = undefined
  if (current) await current.dispose()
})

test('打开多个文档后切换标签,未保存内容与滚动位置都保留', async () => {
  const { win } = harness!
  const long = Array.from({ length: 80 }, (_, i) => `第 ${i + 1} 行内容`).join('\n\n') + '\n'
  const dir = makeWorkspace({ '甲.md': long, '乙.md': '乙的原文\n', '丙.md': '丙的原文\n' })
  const [a, b, c] = ['甲.md', '乙.md', '丙.md'].map(name => join(dir, name))

  for (const file of [a, b, c]) {
    await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  }
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__actions.tabs.list().length)).toBe(3)

  // 在第三个标签里编辑但先不保存
  await win.evaluate(() => (window as unknown as PageHooks).__editor.setMarkdown('丙已改\n'))
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(true)

  // 切回第一个标签,滚动到中部
  const ids = await win.evaluate(() => (window as unknown as PageHooks).__actions.tabs.list().map(tab => tab.id))
  await win.evaluate((id: string) => (window as unknown as PageHooks).__actions.tabs.activate(id), ids[0])
  await win.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('.editor-pane')!
    pane.scrollTop = Math.round((pane.scrollHeight - pane.clientHeight) * 0.5)
  })
  await win.waitForTimeout(300)

  // 再切回丙:内容和脏标记都还在
  await win.evaluate((id: string) => (window as unknown as PageHooks).__actions.tabs.activate(id), ids[2])
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__editor.getMarkdown())).toBe('丙已改\n')
  expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(true)

  // 回到甲:滚动位置仍在中部
  await win.evaluate((id: string) => (window as unknown as PageHooks).__actions.tabs.activate(id), ids[0])
  await expect
    .poll(() => win.evaluate(() => document.querySelector<HTMLElement>('.editor-pane')!.scrollTop))
    .toBeGreaterThan(100)
})

test('关闭带未保存改动的标签会询问,取消可中止', async () => {
  const { win } = harness!
  const dir = makeWorkspace({ '草稿.md': '原文\n' })
  const file = join(dir, '草稿.md')
  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await win.evaluate(() => (window as unknown as PageHooks).__editor.setMarkdown('改动\n'))
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(true)

  const id = await win.evaluate(() => (window as unknown as PageHooks).__actions.tabs.active()!)
  // 先点关闭,再在对话框里取消
  const closing = win.evaluate((tabId: string) => (window as unknown as PageHooks).__actions.tabs.close(tabId), id)
  await expect(win.locator('.prompt__title')).toContainText('未保存')
  await win.locator('[data-act="cancel"]').click()
  expect(await closing).toBe(false)
  expect(await win.evaluate(() => (window as unknown as PageHooks).__actions.tabs.list().length)).toBe(1)
})

test('一次粘贴三张图片按顺序落盘,重开文档仍显示', async () => {
  const { win } = harness!
  const dir = makeWorkspace({ '图文.md': '# 图文\n\n正文\n' })
  const file = join(dir, '图文.md')
  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe('图文.md')

  // 1x1 PNG,三张不同颜色,按顺序写入 assets/
  const markdown = await win.evaluate(async () => {
    const host = document.querySelector<HTMLElement>('.ProseMirror')!
    const pixels = [
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    ]
    const files = pixels.map((base64, index) => {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
      return new File([bytes], `paste-${index}.png`, { type: 'image/png' })
    })
    const transfer = new DataTransfer()
    for (const item of files) transfer.items.add(item)
    host.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
    // 等待三张图依次落盘并插入
    for (let i = 0; i < 50; i += 1) {
      const text = (window as unknown as PageHooks).__editor.getMarkdown()
      if ((text.match(/!\[/g) ?? []).length >= 3) return text
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return (window as unknown as PageHooks).__editor.getMarkdown()
  })

  const paths = [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(match => match[1])
  expect(paths).toHaveLength(3)
  for (const path of paths) expect(path).toMatch(/^assets\/.+\.png$/)
  // 三张都必须落盘且文件名互不重复;顺序由 Markdown 中的出现次序保证
  expect(new Set(paths).size).toBe(3)
  // 同一次粘贴共用时间戳,序号按插入顺序递增
  const sequences = paths.map(path => Number(path.match(/-(\d+)\.png$/)?.[1] ?? NaN))
  expect(sequences).toEqual([1, 2, 3])

  // 保存后重新打开,图片节点仍在
  expect(await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))).toBe(true)
  await win.evaluate(() => window.__actions.tabs.close(window.__actions.tabs.list().find(tab => tab.path === window.__doc.path)!.id))
  expect(await win.evaluate(() => window.__doc.path)).not.toBe(file)
  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await expect.poll(() => win.locator('.milkdown-image-block img').count()).toBe(3)
  expect(readdirSync(join(dir, 'assets'))).toHaveLength(3)
})

test('纯文本模式粘贴图片被拒绝,文本内容不变', async () => {
  const { win } = harness!
  const dir = makeWorkspace({ '笔记.txt': '原文本\n' })
  const file = join(dir, '笔记.txt')
  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__editor.getMode())).toBe('text')

  await win.evaluate(() => {
    const host = document.querySelector<HTMLElement>('.editor-pane')!
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], 'a.png', { type: 'image/png' }))
    host.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  })
  await expect(win.locator('#status-hint')).toHaveText('纯文本模式不支持插入图片')
  expect(await win.evaluate(() => (window as unknown as PageHooks).__editor.getMarkdown())).toBe('原文本\n')
})

test('外部修改非当前标签时只提示该标签,当前编辑不被打断', async () => {
  const { win } = harness!
  const dir = makeWorkspace({ '甲.md': '甲的原文\n', '乙.md': '乙的原文\n' })
  const [a, b] = ['甲.md', '乙.md'].map(name => join(dir, name))
  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), a)
  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), b)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__actions.tabs.list().length)).toBe(2)

  // 当前停在乙;改甲只应更新甲的快照并给出提示
  appendFileSync(a, '甲的外部新增\n', 'utf-8')
  await expect(win.locator('#status-hint')).toContainText('外部修改')
  expect(await win.evaluate(() => (window as unknown as PageHooks).__editor.getMarkdown())).toBe('乙的原文\n')

  const ids = await win.evaluate(() => (window as unknown as PageHooks).__actions.tabs.list().map(tab => tab.id))
  await win.evaluate((id: string) => (window as unknown as PageHooks).__actions.tabs.activate(id), ids[0])
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__editor.getMarkdown())).toContain('甲的外部新增')
})

test('切换标签会清空查找词与高亮', async () => {
  const { win } = harness!
  const dir = makeWorkspace({ '甲.md': '# 甲\n\n重点一 重点二\n', '乙.md': '# 乙\n\n重点三\n' })
  const [a, b] = ['甲.md', '乙.md'].map(name => join(dir, name))
  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), a)
  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), b)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__actions.tabs.list().length)).toBe(2)

  const ids = await win.evaluate(() => (window as unknown as PageHooks).__actions.tabs.list().map(tab => tab.id))
  await win.evaluate((id: string) => (window as unknown as PageHooks).__actions.tabs.activate(id), ids[0])
  await win.evaluate(() => (window as unknown as PageHooks).__search.open())
  const input = win.locator('.search-bar [data-role="query"]')
  await input.fill('重点')
  await expect(win.locator('.search-hit')).toHaveCount(2)
  await expect(win.locator('.search-bar__count')).toHaveText('1/2')

  await win.evaluate((id: string) => (window as unknown as PageHooks).__actions.tabs.activate(id), ids[1])
  await expect(input).toHaveValue('')
  await expect(win.locator('.search-bar__count')).toHaveText('0/0')
  await expect(win.locator('.search-hit')).toHaveCount(0)
})

test('点击图片用系统默认程序打开原始文件', async () => {
  const { win, app } = harness!
  const dir = makeWorkspace({ '图文.md': '# 图文\n\n正文\n' })
  const file = join(dir, '图文.md')
  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe('图文.md')

  // 主进程侧记录 shell.openPath 的入参,验证点击真的走了系统打开
  await app.evaluate(({ shell }) => {
    const opened: string[] = []
    ;(shell as unknown as { __openedImages: string[] }).__openedImages = opened
    shell.openPath = async (target: string) => {
      opened.push(target)
      return ''
    }
  })

  const markdown = await win.evaluate(async () => {
    const hooks = window as unknown as { __editor: { getMarkdown(): string } }
    const host = document.querySelector<HTMLElement>('.editor-pane')!
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], 'click.png', { type: 'image/png' }))
    host.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
    for (let i = 0; i < 50; i += 1) {
      const text = hooks.__editor.getMarkdown()
      if (text.includes('![')) return text
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return hooks.__editor.getMarkdown()
  })
  const relative = markdown.match(/!\[[^\]]*\]\(([^)]+)\)/)?.[1]
  expect(relative).toMatch(/^assets\/.+\.png$/)

  // 图片实际由 .image-wrapper 覆盖,点 wrapper 等价于用户单击图片
  await win.locator('.milkdown-image-block .image-wrapper').first().click()
  await expect.poll(() => app.evaluate(({ shell }) =>
    (shell as unknown as { __openedImages?: string[] }).__openedImages ?? []
  )).toEqual([join(dir, 'assets', decodeURIComponent(relative!.split('/').at(-1)!))])
  // 单击不应把正文改脏
  expect(await win.evaluate(() => (window as unknown as PageHooks).__editor.getMarkdown())).toContain(relative!)
})
