import { afterEach, expect, it, vi } from 'vitest'
import { FILE_CONFLICT, type RendererApi } from '@shared/ipc'
import type { FileTree } from '../sidebar/tree'
import { createFileActions } from './file-actions'
import { createAutoSave } from './auto-save'
import { DocumentState } from '../state/document'
import type { EditorHandle, EditorSearch, MarkdownChangeHandler } from '../editor/editor'

const dialog = vi.hoisted(() => ({ showCloseTabDialog: vi.fn() }))
vi.mock('../ui/close-tab-dialog', () => dialog)

import { createTabManager } from './tab-manager'

class FakeEditor implements EditorHandle {
  content = ''
  mode: 'markdown' | 'text' = 'markdown'
  cursor = 0
  handlers: MarkdownChangeHandler[] = []
  getMarkdown(): string { return this.content }
  getText(): string { return this.content }
  setMode(mode: 'markdown' | 'text'): void { this.mode = mode }
  getMode(): 'markdown' | 'text' { return this.mode }
  insertImage(): boolean { return true }
  insertImageAt(): { ok: boolean; next: number } { return { ok: true, next: 0 } }
  getSelection() { return { text: '', from: this.cursor, to: this.cursor } }
  revealSource() { return 'missing' as const }
  setMarkdown(markdown: string): void { this.content = markdown; this.handlers.forEach(handler => handler(markdown)) }
  onChange(handler: MarkdownChangeHandler): void { this.handlers.push(handler) }
  focus(): void {}
  getCursor(): number { return this.cursor }
  setCursor(pos: number): void { this.cursor = pos }
  onFormatPainterChange(): void {}
  alignTable(): boolean { return false }
  insertTable(): { ok: boolean } { return { ok: false } }
  onTableMenuStateChange(): void {}
  destroy(): Promise<void> { return Promise.resolve() }
  search: EditorSearch = {
    setQuery: () => ({ total: 0, index: 0 }),
    next: () => ({ total: 0, index: 0 }),
    prev: () => ({ total: 0, index: 0 }),
    replaceCurrent: () => ({ total: 0, index: 0 }),
    replaceAll: () => 0,
    clear: () => undefined
  }
}

function setup() {
  const editor = new FakeEditor()
  const writeFile = vi.fn<RendererApi['writeFile']>().mockResolvedValue({ ok: true, value: null })
  window.api = {
    watchFiles: vi.fn(),
    readFile: async (path: string) => ({
      ok: true, value: { path, content: '原文\n', name: path.split('/').pop(), kind: 'markdown' }
    }),
    writeFile
  } as unknown as RendererApi
  const doc = new DocumentState(editor, '未命名.md')
  const save = vi.fn(async (_id: string) => true)
  const resetSearch = vi.fn()
  const reportState = vi.fn()
  const notify = vi.fn()
  document.body.innerHTML = '<div id="bar"></div><div id="pane"></div>'
  const tab = createTabManager({
    editor,
    doc,
    editorPane: document.querySelector<HTMLElement>('#pane')!,
    bar: document.querySelector<HTMLElement>('#bar')!,
    progress: { remember: () => {} },
    notify,
    reportState,
    save,
    resetSearch,
    afterActivate: () => {}
  })
  doc.subscribe(tab.syncCurrent)
  const files = createFileActions({
    editor, doc, tabs: tab, notify, tree: { rootPath: null } as FileTree, setWorkspace: async () => {}
  })
  return { tab, editor, doc, save, resetSearch, files, reportState, writeFile, notify }
}

afterEach(() => {
  dialog.showCloseTabDialog.mockReset()
  vi.useRealTimers()
  document.body.replaceChildren()
})

it('无法保留原文定义时不覆盖原稿，仍可另存编辑稿', async () => {
  const { tab, editor, files, doc, notify, writeFile } = setup()
  window.api.readFile = async path => ({
    ok: true, value: { path, name: '甲.md', kind: 'markdown', content: '正文\n\n[备用]: /later\n' }
  })
  await tab.open('/甲.md', false)
  editor.setMarkdown('正文改动\n')
  expect(await files.autoSave(tab.activeId()!)).toBe(false)
  expect(writeFile).not.toHaveBeenCalled()
  expect(doc.dirty).toBe(true)
  expect(notify).toHaveBeenCalledWith(expect.stringContaining('另存'))
  window.api.chooseSavePath = async () => '/副本.md'
  expect(await files.save(true)).toBe(true)
  expect(writeFile).toHaveBeenCalledWith('/副本.md', '正文改动\n', undefined)
})

it.each(['https://example.org', '<>'])('即使备用定义仍在也不得静默把引用式链接改成行内：%s', async url => {
  const { tab, editor, files, writeFile } = setup()
  const content = `[链接][doc] 第一段\n\n[更多][doc]\n\n[doc]: ${url}\n`
  window.api.readFile = async path => ({
    ok: true, value: { path, name: '甲.md', kind: 'markdown', content }
  })
  await tab.open('/甲.md', false)
  editor.setMarkdown(content.replace('[链接][doc] 第一段', `[链接](${url}) 修改`))
  expect(await files.save()).toBe(false)
  expect(writeFile).not.toHaveBeenCalled()
})

it('关闭确认未结束时到期的自动保存不能抢先写入，取消后允许继续保存', async () => {
  const { tab, editor, files, writeFile } = setup()
  await tab.open('/甲.md', false)
  editor.setMarkdown('不要写入\n')
  let cancel!: () => void
  dialog.showCloseTabDialog.mockImplementation(() => new Promise(resolve => { cancel = () => resolve('cancel') }))
  const id = tab.tabs()[0].id
  const closing = tab.close(id)
  expect(await files.autoSave(id)).toBe(false)
  expect(writeFile).not.toHaveBeenCalled()
  cancel()
  expect(await closing).toBe(false)
  expect(await files.autoSave(id)).toBe(true)
})

it('导出不能覆盖另一个已打开的标签', async () => {
  const { tab, files, writeFile } = setup()
  await tab.open('/甲.txt', false)
  await tab.open('/乙.md', false)
  window.api.chooseSavePath = async () => '/甲.txt'
  await files.exportAs('text')
  expect(writeFile).not.toHaveBeenCalled()
})

it('导出等待选址期间发生冲突并切换标签，仍保护发起导出的原件', async () => {
  const { tab, files, writeFile, editor } = setup()
  await tab.open('/甲.md', false)
  editor.setMarkdown('本地改动\n')
  let choose!: () => void
  window.api.chooseSavePath = () => new Promise(resolve => { choose = () => resolve('/甲.md') })
  const exporting = files.exportAs('markdown')
  tab.keepLocalCopy('/甲.md')
  await tab.open('/乙.md', false)
  choose()
  await exporting
  expect(writeFile).not.toHaveBeenCalled()
})

it('关窗等待导出选址及写盘结束，并拒绝关闭期间新导出', async () => {
  const { tab, files, writeFile } = setup()
  await tab.open('/甲.md', false)
  const events: string[] = []
  let choose!: () => void
  let finish!: () => void
  const dialog = vi.fn(() => new Promise<string>(resolve => { choose = () => resolve('/导出.txt') }))
  window.api.chooseSavePath = dialog
  writeFile.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => { events.push('写入'); resolve({ ok: true, value: null }) }
  }))
  const exporting = files.exportAs('text')
  const closing = tab.prepareClose().then(() => { events.push('关窗') })
  choose()
  await vi.waitFor(() => expect(writeFile).toHaveBeenCalledOnce())
  expect.soft(events).toEqual([])
  finish()
  await Promise.all([exporting, closing])
  expect(events).toEqual(['写入', '关窗'])
  await files.exportAs('text')
  expect(dialog).toHaveBeenCalledOnce()
})

it('初始无标签以及关完标签后的编辑都能保留，并覆盖编辑器延迟通知的情况', async () => {
  const { tab, editor } = setup()
  expect(tab.tabs()).toHaveLength(0)
  editor.setMarkdown('语法帮助里的修改')
  expect(tab.tabs()[0].dirty).toBe(true)
  dialog.showCloseTabDialog.mockResolvedValue('discard')
  await tab.close(tab.activeId()!)
  expect(tab.tabs()).toHaveLength(0)
  editor.content = '尚未发出变更通知'
  await tab.open('/乙.md', false)
  expect(tab.tabs()).toHaveLength(2)
  await tab.activate(tab.tabs()[0].id)
  expect(editor.content).toBe('尚未发出变更通知')
})

it('后台未保存文档参与关窗检查，活动标签保持原样', async () => {
  const { tab, editor, doc, save, reportState, files } = setup()
  await tab.open('/甲.md', false)
  editor.setMarkdown('本地\n')
  await tab.open('/乙.md', false)
  expect(doc.dirty).toBe(false)
  expect(reportState).toHaveBeenLastCalledWith(['甲.md'])
  save.mockImplementation(id => files.save(false, id))
  expect(await tab.closeAllForWindow()).toBe(true)
  expect(save).toHaveBeenCalledTimes(1)
  expect(reportState).toHaveBeenLastCalledWith([])
  expect(doc.path).toBe('/乙.md')
})

it('文件树重命名和删除只更新对应目录，删除时保留有修改的标签', async () => {
  const { tab, editor, doc } = setup()
  await tab.open('/工作/甲.md', false)
  editor.setMarkdown('甲的修改')
  await tab.open('/工作/乙.md', false)
  await tab.open('/工作副本/丙.md', false)
  editor.setMarkdown('丙的修改')
  tab.renamePath('/工作', '/归档')
  expect(tab.tabs().map(t => t.path)).toEqual(['/归档/甲.md', '/归档/乙.md', '/工作副本/丙.md'])
  expect(tab.deletePath('/归档')).toBe(1)
  expect(tab.tabs().map(t => t.path)).toEqual([null, '/工作副本/丙.md'])
  expect(doc.path).toBe('/工作副本/丙.md')
  expect(editor.content).toBe('丙的修改')
  await tab.activate(tab.tabs()[0].id)
  expect(editor.content).toBe('甲的修改')
  expect(doc.dirty).toBe(true)
  expect(doc.path).toBeNull()
})

it('后台冲突会解除自动保存绑定，原路径仍可打开，草稿可另存', async () => {
  const { tab, editor, doc, files, writeFile, notify } = setup()
  await tab.open('/甲.md', false)
  editor.setMarkdown('本地\n')
  await tab.open('/乙.md', false)
  await tab.reload('/甲.md')
  const draft = tab.tabs()[0]
  expect(draft).toMatchObject({ path: null, dirty: true, name: '甲（本地草稿）.md' })
  expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('请另存'))
  await files.autoSave(draft.id)
  expect(writeFile).not.toHaveBeenCalled()
  expect(doc.path).toBe('/乙.md')
  await tab.open('/甲.md', false)
  expect(editor.content).toBe('原文\n')
  await tab.activate(draft.id)
  expect(editor.content).toBe('本地\n')
  window.api.chooseSavePath = async () => '/副本.md'
  expect(await files.save()).toBe(true)
  expect(doc.path).toBe('/副本.md')
  expect(doc.dirty).toBe(false)
  expect(writeFile).toHaveBeenCalledWith('/副本.md', '本地\n', undefined, {
    kind: 'copy', exclusive: true, imageSource: undefined, scope: undefined
  })
})

it('写盘时发现磁盘已变，保留内容为本地草稿', async () => {
  const { tab, editor, doc, files, writeFile } = setup()
  await tab.open('/甲.md', false)
  editor.setMarkdown('我的版本')
  writeFile.mockResolvedValueOnce({ ok: false, error: FILE_CONFLICT })
  expect(await files.save()).toBe(false)
  expect(doc.path).toBeNull()
  expect(doc.dirty).toBe(true)
  expect(editor.content).toBe('我的版本')
})

it('慢写期间新输入和切换标签不会被旧回执覆盖，下一次保存按顺序写入', async () => {
  const { tab, editor, doc, files, writeFile } = setup()
  await tab.open('/甲.md', false)
  let finish!: () => void
  writeFile.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true, value: null })
  }))
  editor.setMarkdown('第一版\n')
  const first = files.save()
  editor.setMarkdown('第二版\n')
  const second = files.save()
  await tab.open('/乙.md', false)
  expect(writeFile).toHaveBeenCalledTimes(1)
  finish()
  expect(await first).toBe(false)
  expect(await second).toBe(true)
  expect(writeFile.mock.calls).toEqual([['/甲.md', '第一版\n', '原文\n'], ['/甲.md', '第二版\n', '第一版\n']])
  expect(doc.path).toBe('/乙.md')
  expect(editor.content).toBe('原文\n')
  await tab.activate(tab.tabs()[0].id)
  expect(editor.content).toBe('第二版\n')
  expect(doc.dirty).toBe(false)
})

it('自动保存计时按标签独立运行，关闭自动保存时取消全部计时', async () => {
  vi.useFakeTimers()
  const { tab, editor, files, writeFile } = setup()
  const auto = createAutoSave(tab.activeId, files.autoSave, 2000)
  auto.setEnabled(true)
  await tab.open('/甲.md', false)
  editor.setMarkdown('甲的编辑')
  auto.schedule()
  await vi.advanceTimersByTimeAsync(1000)
  await tab.open('/乙.md', false)
  editor.setMarkdown('乙的编辑')
  auto.schedule()
  await vi.advanceTimersByTimeAsync(1000)
  expect(writeFile.mock.calls).toEqual([['/甲.md', '甲的编辑', '原文\n']])
  auto.setEnabled(false)
  await vi.advanceTimersByTimeAsync(3000)
  expect(writeFile).toHaveBeenCalledTimes(1)
})

it('另存写入未结束时不允许关闭或从另一标签抢占同一目标', async () => {
  const { tab, files, writeFile, doc, reportState } = setup()
  await tab.open('/甲.md', false)
  const first = tab.tabs()[0]
  window.api.chooseSavePath = async () => '/副本.md'
  let finish!: () => void
  writeFile.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true, value: null })
  }))
  const saving = files.save(true)
  await vi.waitFor(() => expect(writeFile).toHaveBeenCalledOnce())
  await tab.open('/乙.md', false)
  const closing = tab.close(first.id)
  await Promise.resolve()
  expect(tab.tabs()).toContain(first)
  expect(reportState).toHaveBeenLastCalledWith(['甲.md'])
  expect(await files.save(true)).toBe(false)
  expect(writeFile).toHaveBeenCalledOnce()
  finish()
  expect(await saving).toBe(true)
  expect(await closing).toBe(true)
  expect(doc.path).toBe('/乙.md')
  expect(tab.tabs()).toHaveLength(1)
})

it('写入中撤回至旧基线后关窗，必须按新磁盘基线补存撤回内容', async () => {
  const { tab, editor, save, files, writeFile } = setup()
  await tab.open('/甲.md', false)
  save.mockImplementation(id => files.save(false, id))
  let finish!: () => void
  writeFile.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true, value: null })
  }))
  editor.setMarkdown('第一版\n')
  const writing = files.autoSave(tab.activeId()!)
  editor.setMarkdown('原文\n')
  const closing = tab.closeAllForWindow()
  finish()
  await writing
  expect(await closing).toBe(true)
  expect(writeFile).toHaveBeenLastCalledWith('/甲.md', '原文\n', '第一版\n')
})

it('aborts closing a dirty tab when the dialog is cancelled', async () => {
  const { tab, editor, doc } = setup()
  tab.addBlank('markdown')
  editor.setMarkdown('未保存内容\n')
  expect(doc.dirty).toBe(true)
  dialog.showCloseTabDialog.mockResolvedValue('cancel')

  expect(await tab.close(tab.activeId()!)).toBe(false)
  expect(tab.tabs()).toHaveLength(1)
})

it('closes a dirty tab after the user chooses discard', async () => {
  const { tab, editor } = setup()
  tab.addBlank('markdown')
  editor.setMarkdown('未保存内容\n')
  dialog.showCloseTabDialog.mockResolvedValue('discard')

  expect(await tab.close(tab.activeId()!)).toBe(true)
  expect(tab.tabs()).toHaveLength(0)
})

it('saves before closing when the user chooses save', async () => {
  const { tab, editor, save } = setup()
  tab.addBlank('markdown')
  editor.setMarkdown('未保存内容\n')
  dialog.showCloseTabDialog.mockResolvedValue('save')

  expect(await tab.close(tab.activeId()!)).toBe(true)
  expect(save).toHaveBeenCalledTimes(1)
})

it('clears the search state whenever the active tab changes', async () => {
  const { tab, editor, resetSearch } = setup()
  tab.addBlank('markdown')
  editor.setMarkdown('甲\n')
  resetSearch.mockClear()

  tab.addBlank('markdown')
  expect(resetSearch).toHaveBeenCalledTimes(1)

  await tab.activate(tab.tabs()[0].id)
  expect(resetSearch).toHaveBeenCalledTimes(2)
})

it('aborts the whole window close when a later save is cancelled, keeping every tab', async () => {
  const { tab, editor, doc, save } = setup()
  // 两个脏标签:第一个保存成功,第二个取消;整个关窗应中止且标签一个不少
  save.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

  tab.addBlank('markdown')
  editor.setMarkdown('甲\n')
  tab.addBlank('markdown')
  editor.setMarkdown('乙\n')
  const active = tab.activeId()!

  expect(await tab.closeAllForWindow()).toBe(false)
  expect(save).toHaveBeenCalledTimes(2)
  expect(tab.tabs()).toHaveLength(2)
  // 取消后回到原标签,且内容没有被清掉
  expect(tab.activeId()).toBe(active)
  expect(doc.dirty).toBe(true)
  expect(editor.getMarkdown()).toBe('乙\n')
})
