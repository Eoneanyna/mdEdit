import { createServer, type Server } from 'node:http'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

let harness: AppHarness | undefined
let server: Server
let calls: Array<{ messages: { role: string; content: string }[] }>
let suggestions: string[]
let hold: boolean
let resume: (() => void) | undefined
const undoKey = process.platform === 'darwin' ? 'Meta+z' : 'Control+z'

test.beforeEach(async () => {
  calls = []
  suggestions = []
  hold = false
  resume = undefined
  server = createServer((req, res) => {
    if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return }
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      calls.push(JSON.parse(body))
      const finish = () => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        const content = JSON.stringify({ paragraphs: suggestions })
        res.end(JSON.stringify({ choices: [{ message: { content } }] }))
      }
      if (hold) resume = finish
      else finish()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  harness = await launchApp()
  await harness.win.evaluate(async baseUrl => {
    const { __actions } = window as unknown as PageHooks
    __actions.setAutoSave(false)
    await window.api.setAiConfig({ baseUrl, provider: 'custom', model: '审阅模型', apiKey: '', useLocal: true, useWeb: true })
  }, 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1')
})
test.afterEach(async () => {
  await harness?.dispose()
  harness = undefined
  server.closeAllConnections()
  await new Promise<void>(resolve => server.close(() => resolve()))
})

async function open(content: string, name = '私密标题.md'): Promise<string> {
  const path = join(makeWorkspace({ [name]: content }), name)
  await harness!.win.evaluate(file => (window as unknown as PageHooks).__actions.openPath(file), path)
  return path
}
const markdown = () => harness!.win.evaluate(() => (window as unknown as PageHooks).__editor.getMarkdown())

async function select(first: string, last = first): Promise<void> {
  await harness!.win.evaluate(([begin, end]) => {
    const editor = (window as any).__editor
    const view = editor.getView()
    const { doc, selection, tr } = view.state
    let from = -1, to = -1
    doc.descendants((node: { isTextblock: boolean; textContent: string }, pos: number) => {
      if (!node.isTextblock) return
      if (node.textContent.includes(begin) && from < 0) from = pos + 1 + node.textContent.indexOf(begin)
      if (node.textContent.includes(end)) to = pos + 1 + node.textContent.lastIndexOf(end) + end.length
    })
    if (from < 0 || to < from) throw new Error('测试选文不存在')
    view.dispatch(tr.setSelection(selection.constructor.create(doc, from, to)))
    view.focus()
  }, [first, last])
}

async function menu(): Promise<void> {
  await harness!.app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.items.find(m => m.label === 'AI')?.submenu?.items.find(m => m.label === '改写选区…')
    if (!item) throw new Error('找不到改写入口')
    item.click()
  })
}

test('仅提交选区，逐段审阅，保留选区外文字和加粗，应用的两段可一次撤销', async () => {
  const { win } = harness!
  const input = '# 私密标题\n\n不要发送。周六去**书店**。\n\n我们会带笔记本。\n\n走到河边。不要上传。\n'
  const path = await open(input)
  const original = await markdown()
  await select('周六', '河边。')
  await win.click('#btn-ai')
  await win.click('#ai-rewrite')
  await expect(win.locator('#rewrite-destination')).toContainText('本机模型')
  await expect(win.locator('#rewrite-range')).toContainText('3 段')
  await expect(win.locator('.milkdown-toolbar').first()).toBeHidden()
  expect(await win.evaluate(() => CSS.highlights.get('mdedit-rewrite')?.size)).toBe(3)
  await expect(win.locator('#rewrite-consent')).toBeHidden()
  await win.fill('#rewrite-instruction', '精简表达')
  suggestions = ['周六逛书店。', '带上笔记本。', '沿河散步。']
  expect(calls).toHaveLength(0)
  await win.click('#rewrite-run')
  await expect(win.locator('.rewrite-item')).toHaveCount(3)
  expect(calls).toHaveLength(1)
  expect(calls[0].messages.map(m => m.role)).toEqual(['system', 'user'])
  expect(JSON.parse(calls[0].messages[1].content)).toEqual({
    instruction: '精简表达', paragraphs: ['周六去书店。', '我们会带笔记本。', '走到河边。']
  })
  expect(JSON.stringify(calls[0])).not.toMatch(/私密标题|不要发送|不要上传|tools/)
  await expect(win.locator('.rewrite-item').first().locator('del')).toHaveText('去')
  await expect(win.locator('.rewrite-item').first().locator('ins')).toHaveText('逛')
  await expect(win.locator('#rewrite-apply')).toBeDisabled()
  await win.click('#rewrite-accept-all')
  await win.locator('.rewrite-item').nth(1).locator('[data-choice="reject"]').click()
  await expect(win.locator('#rewrite-apply')).toHaveText('应用 2 段')
  await win.click('#rewrite-view')
  await expect(win.locator('.rewrite-item p:visible')).toHaveText(['周六逛书店。', '我们会带笔记本。', '沿河散步。'])
  await win.click('#rewrite-view')
  expect(await markdown()).toBe(original)
  await win.click('#rewrite-apply')
  expect(await win.evaluate(() => CSS.highlights.has('mdedit-rewrite'))).toBe(false)
  expect(await markdown()).toBe(original.replace('周六去', '周六逛').replace('走到河边', '沿河散步'))
  expect(await markdown()).toContain('**书店**')
  await win.keyboard.press(undoKey)
  await expect.poll(markdown).toBe(original)
  expect(readFileSync(path, 'utf8')).toBe(input)
  await win.click('#ai-chat')
  await expect(win.locator('.ai-answer')).toHaveCount(0)
})

test('生成期间和审阅后修改原文，必须重新比对，选区变动后不得直接复用结果', async () => {
  const { win } = harness!
  await open('第一段文字。\n\n保留本段。\n')
  await select('第一段文字。')
  await menu()
  hold = true
  suggestions = ['改写后的第一段。']
  await win.click('#rewrite-run')
  await expect.poll(() => !!resume).toBeTruthy()
  await win.evaluate(() => (window as unknown as PageHooks).__editor.setMarkdown('第一段文字。\n\n新的第二段。\n'))
  resume!()
  await expect(win.locator('#rewrite-status')).toContainText('原文已变化')
  await expect(win.locator('#rewrite-apply')).toBeHidden()
  await expect(win.locator('#rewrite-accept-all')).toBeDisabled()
  await win.click('#rewrite-compare')
  await expect(win.locator('#rewrite-apply')).toBeDisabled()
  await win.click('#rewrite-accept-all')
  await expect(win.locator('#rewrite-apply')).toBeEnabled()
  expect(calls).toHaveLength(1)
  await win.evaluate(() => (window as unknown as PageHooks).__editor.setMarkdown('已经换了内容。\n\n新的第二段。\n'))
  await expect(win.locator('#rewrite-apply')).toBeHidden()
  await win.click('#rewrite-compare')
  await expect(win.locator('#rewrite-status')).toContainText('已改动或移动')
  expect(await markdown()).toContain('已经换了内容。')
  await select('已经换了内容。')
  await win.click('#rewrite-reset')
  await expect(win.locator('#rewrite-original')).toHaveText('已经换了内容。')
  await expect(win.locator('#rewrite-run')).toBeDisabled()
  await win.check('#rewrite-allow')
  hold = false
  suggestions = ['新选择。']
  await win.click('#rewrite-run')
  await win.click('#rewrite-accept-all')
  await win.click('#rewrite-apply')
  expect(await markdown()).toBe('新选择。\n\n新的第二段。\n')
  await win.keyboard.press(undoKey)
  await expect.poll(markdown).toBe('已经换了内容。\n\n新的第二段。\n')
})

test('纯文本原生撤销，保留缩进、空行和 CRLF', async () => {
  const { win } = harness!
  const original = '开头  第一行  \r\n\r\n  第二行\t结尾'
  await open(original, '笔记.txt')
  await win.locator('.plain-text-editor__input').evaluate((node: HTMLTextAreaElement) => {
    node.focus(); node.setSelectionRange(2, node.value.indexOf('结尾'))
  })
  await menu()
  suggestions = ['改动一', '改动二']
  await win.click('#rewrite-run')
  await win.click('#rewrite-accept-all')
  await win.click('#rewrite-apply')
  expect(await markdown()).toBe(original.replace('第一行', '改动一').replace('第二行', '改动二'))
  await win.keyboard.press(undoKey)
  await expect.poll(markdown).toBe(original)
})

test('未选择不发送，模型结构错误、取消、切换文档均不覆盖正文', async () => {
  const { win } = harness!
  await open('第一份内容。\n')
  await menu()
  await expect(win.locator('#rewrite-run')).toBeDisabled()
  expect(calls).toHaveLength(0)
  await select('第一份内容。')
  await win.click('#rewrite-read')
  suggestions = ['多', '出']
  await win.click('#rewrite-run')
  await expect(win.locator('#rewrite-status')).toContainText('段落格式或数量不符')
  expect(await markdown()).toBe('第一份内容。\n')
  hold = true
  await win.click('#rewrite-run')
  await expect.poll(() => calls.length).toBe(2)
  await win.click('#rewrite-stop')
  await expect(win.locator('#rewrite-status')).toContainText('已停止')
  hold = false
  suggestions = ['<img src=x onerror=alert(1)>']
  await win.click('#rewrite-run')
  await expect(win.locator('.rewrite-item p:visible')).toContainText('onerror')
  await expect(win.locator('.rewrite-item img')).toHaveCount(0)
  await win.click('#rewrite-reject-all')
  await expect(win.locator('#rewrite-apply')).toBeDisabled()
  await win.click('#rewrite-accept-all')
  await open('第二份内容。\n', '另一份.md')
  await expect(win.locator('#rewrite-apply')).toBeHidden()
  await expect(win.locator('#rewrite-original')).toContainText('文档已切换')
  expect(await markdown()).toBe('第二份内容。\n')
})
