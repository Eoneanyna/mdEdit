import { afterEach, expect, it, vi } from 'vitest'
import type { RendererApi, Result, WorkspaceSearchResult } from '@shared/ipc'
import type { EditorHandle } from '../editor/editor'
import { PlainTextEditor } from '../editor/plain-text-editor'
import { withCrepeEditor } from '../test-utils'
import { createWorkspaceSearch } from './workspace-search'

const api = window.api
afterEach(() => {
  window.api = api
  document.body.replaceChildren()
})

const file = { path: '/root/sub/a.md', relativePath: 'sub/a.md', hits: [
  { line: 3, snippet: '<img>词', offset: 5 },
  { line: 7, snippet: '词条', offset: 0 }
] }
const answer: Result<WorkspaceSearchResult> = {
  ok: true, value: { files: [file], notices: ['已跳过 1 个超过 2 MB 的文件'] }
}

function mount(workspace: string | null = '/root', editor?: EditorHandle) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const search = vi.fn<RendererApi['searchWorkspace']>().mockResolvedValue(answer)
  const cancel = vi.fn()
  window.api = { searchWorkspace: search, cancelWorkspaceSearch: cancel } as unknown as RendererApi
  const revealSource = vi.fn().mockReturnValue('exact')
  const openPath = vi.fn(async (_path: string) => {})
  const openFolder = vi.fn(async () => { workspace = '/root'; panel.workspaceChanged() })
  const panel = createWorkspaceSearch({
    container, getWorkspace: () => workspace, getActivePath: () => file.path,
    openPath, openFolder, notify: vi.fn(),
    editor: editor ?? { revealSource, focus: vi.fn() } as unknown as EditorHandle
  })
  const input = container.querySelector('input')!
  const type = (query: string) => {
    input.value = query
    input.dispatchEvent(new Event('input'))
  }
  const key = (value: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key: value }))
  return { panel, search, cancel, openPath, openFolder, revealSource, container, input, type, key }
}

it('全文按文件展示可安全渲染的片段，方向键和回车跳到对应行', async () => {
  const { panel, container, input, type, key, openPath, revealSource, search } = mount()
  panel.focus('content')
  expect(document.activeElement).toBe(input)
  expect(search).not.toHaveBeenCalled()
  type('词')
  await vi.waitFor(() => expect(search).toHaveBeenCalledOnce())
  expect(search).toHaveBeenCalledWith({ mode: 'content', query: '词' })
  expect(container.querySelectorAll('.workspace-search__hit')).toHaveLength(2)
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('mark')?.textContent).toBe('词')
  expect(container.textContent).toContain('超过 2 MB')
  key('ArrowDown')
  key('Enter')
  await vi.waitFor(() => expect(revealSource).toHaveBeenCalledOnce())
  expect(openPath).toHaveBeenCalledWith(file.path)
  expect(revealSource).toHaveBeenCalledWith(expect.objectContaining({ startLine: 7, snippet: '词' }), '词条')
})

it('快速打开允许空查询，立即回车不打开前一轮的结果', async () => {
  const { panel, type, key, search, openPath, revealSource } = mount()
  search.mockResolvedValue({ ok: true, value: { files: [{ ...file, hits: [] }], notices: [] } })
  panel.focus('files')
  expect(search).toHaveBeenCalledWith({ mode: 'files', query: '' })
  type('sub')
  key('Enter')
  await vi.waitFor(() => expect(openPath).toHaveBeenCalledOnce())
  expect(search).toHaveBeenLastCalledWith({ mode: 'files', query: 'sub' })
  expect(openPath).toHaveBeenCalledExactlyOnceWith(file.path)
  expect(revealSource).not.toHaveBeenCalled()
})

it('没有工作区时可直接打开文件夹，换工作区后丢弃旧结果', async () => {
  const { panel, search, openFolder, input, type, cancel, container } = mount(null)
  panel.focus('content')
  expect(input.disabled).toBe(true)
  container.querySelector<HTMLButtonElement>('.workspace-search__open')!.click()
  expect(openFolder).toHaveBeenCalledOnce()
  expect(input.disabled).toBe(false)
  let finish!: (result: Result<WorkspaceSearchResult>) => void
  search.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  type('词')
  await vi.waitFor(() => expect(search).toHaveBeenCalledOnce())
  panel.workspaceChanged()
  finish(answer)
  await Promise.resolve()
  expect(cancel).toHaveBeenCalledOnce()
  expect(input.value).toBe('')
  expect(container.querySelector('.workspace-search__hit')).toBeNull()
})

it('纯文本按行号定位重复文本，不更改 CRLF 内容', () => {
  const plain = new PlainTextEditor({ onInput: vi.fn() })
  const content = '一次命中\r\n第二次命中'
  plain.setContent(content)
  const source = { id: 1, type: 'local' as const, title: 'a.txt', startLine: 2, snippet: '命中' }
  expect(plain.revealSource(source)).toBe('exact')
  expect(plain.getSelection()).toEqual({ text: '命中', from: 8, to: 10 })
  expect(plain.revealSource({ ...source, startLine: 3 })).toBe('missing')
  expect(plain.getContent()).toEqual(content)
  plain.destroy()
})

it('第二行的命中离行首更远时，也应选中当前行的词而非上一行末尾', async () => {
  await withCrepeEditor('# 材料\n\n首轮验收\n\n第二阶段交付前的最终**验收**记录\n', async editor => {
    const { panel, type, search, container, key } = mount('/root', editor)
    search.mockResolvedValue({ ok: true, value: { files: [{
      ...file, hits: [
        { line: 3, snippet: '首轮验收', offset: 2 },
        { line: 5, snippet: '第二阶段交付前的最终**验收**记录', offset: 12 }
      ]
    }], notices: [] } })
    panel.focus('content')
    type('验收')
    await vi.waitFor(() => expect(container.querySelectorAll('.workspace-search__hit')).toHaveLength(2))
    key('ArrowDown')
    key('Enter')
    await vi.waitFor(() => expect(editor.getSelection().text).toBe('验收'))
    expect(editor.getView?.()?.state.selection.$from.parent.textContent).toContain('第二阶段')
  })
})
