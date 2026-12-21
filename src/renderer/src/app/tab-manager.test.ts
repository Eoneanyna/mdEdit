import { afterEach, expect, it, vi } from 'vitest'
import type { RendererApi } from '@shared/ipc'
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

function setup(): {
  tab: ReturnType<typeof createTabManager>
  editor: FakeEditor
  doc: DocumentState
  save: ReturnType<typeof vi.fn>
  resetSearch: ReturnType<typeof vi.fn>
} {
  const editor = new FakeEditor()
  window.api = { watchFiles: () => {} } as unknown as RendererApi
  const doc = new DocumentState(editor, '未命名.md')
  const save = vi.fn(async () => true)
  const resetSearch = vi.fn()
  document.body.innerHTML = '<div id="bar"></div><div id="pane"></div>'
  const tab = createTabManager({
    editor,
    doc,
    editorPane: document.querySelector<HTMLElement>('#pane')!,
    bar: document.querySelector<HTMLElement>('#bar')!,
    progress: { remember: () => {} },
    notify: () => {},
    save,
    resetSearch,
    afterActivate: () => {}
  })
  return { tab, editor, doc, save, resetSearch }
}

afterEach(() => {
  dialog.showCloseTabDialog.mockReset()
  document.body.replaceChildren()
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
