import type {
  WorkspaceSearchFile, WorkspaceSearchHit, WorkspaceSearchRequest, WorkspaceSearchResult
} from '@shared/ipc'
import type { EditorHandle } from '../editor/editor'
import { baseName } from '../utils/path'

type Mode = WorkspaceSearchRequest['mode']
interface WorkspaceSearchOptions {
  container: HTMLElement
  getWorkspace: () => string | null
  getActivePath?: () => string | null
  openPath: (path: string) => Promise<void>
  openFolder: () => Promise<void>
  editor: EditorHandle
  notify: (message: string) => void
}

/** 文件名与全文共用左栏和键盘导航。只给主进程发检索词，不接受任意搜索路径。 */
export function createWorkspaceSearch(options: WorkspaceSearchOptions): {
  focus: (mode: Mode) => void
  workspaceChanged: () => void
} {
  const { container, getWorkspace, getActivePath, openPath, openFolder, editor, notify } = options
  container.classList.add('workspace-search')
  container.innerHTML = `
    <div class="workspace-search__controls">
      <div class="workspace-search__modes" role="group" aria-label="搜索方式">
        <button type="button" data-search-mode="content">全文搜索</button>
        <button type="button" data-search-mode="files">快速打开</button>
      </div>
      <input id="workspace-search-input" type="search" role="combobox" autocomplete="off" spellcheck="false"
        aria-autocomplete="list" aria-controls="workspace-search-results" aria-expanded="false" maxlength="256" />
      <div class="workspace-search__status" role="status"></div>
      <button type="button" class="workspace-search__open" hidden>打开文件夹</button>
    </div>
    <div id="workspace-search-results" role="listbox" aria-label="搜索结果"></div>`

  const input = container.querySelector<HTMLInputElement>('#workspace-search-input')!
  const status = container.querySelector<HTMLElement>('.workspace-search__status')!
  const openButton = container.querySelector<HTMLButtonElement>('.workspace-search__open')!
  const modes = container.querySelectorAll<HTMLButtonElement>('[data-search-mode]')
  const results = container.querySelector<HTMLElement>('#workspace-search-results')!
  const queries = { files: '', content: '' }
  const rows: HTMLButtonElement[] = []
  let mode: Mode = 'content'
  let index = -1
  let generation = 0
  let timer: number | undefined
  let busy = false
  let openFirst = false

  function clear(): void {
    generation++
    if (busy) window.api.cancelWorkspaceSearch()
    busy = false
    openFirst = false
    window.clearTimeout(timer)
    timer = undefined
    input.setAttribute('aria-expanded', 'false')
    input.removeAttribute('aria-activedescendant')
    index = -1
    rows.length = 0
    results.replaceChildren()
    results.scrollTop = 0
  }

  function select(next: number): void {
    if (!rows.length) return
    rows[index]?.setAttribute('aria-selected', 'false')
    index = (next + rows.length) % rows.length
    const row = rows[index]!
    row.setAttribute('aria-selected', 'true')
    input.setAttribute('aria-activedescendant', row.id)
    row.scrollIntoView?.({ block: 'nearest' })
  }

  async function open(file: WorkspaceSearchFile, hit?: WorkspaceSearchHit): Promise<void> {
    const current = generation
    const workspace = getWorkspace()
    try {
      await openPath(file.path)
      if (current !== generation || workspace !== getWorkspace() || (getActivePath && getActivePath() !== file.path)) return
      if (hit) {
        const source = {
          id: 1, type: 'local' as const, title: baseName(file.path), path: file.path,
          snippet: hit.snippet.slice(hit.offset, hit.offset + input.value.length),
          startLine: hit.line, endLine: hit.line
        }
        // 某些 Markdown 标记在所见即所得视图中不可见，改用该行上下文定位。
        if (editor.revealSource(source, hit.snippet) === 'missing' &&
            editor.revealSource({ ...source, snippet: hit.snippet }) === 'missing') {
          notify(`无法在当前内容中定位第 ${hit.line} 行，请核对磁盘版本`)
        }
      }
      editor.focus()
    } catch {
      notify('打开搜索结果失败，请重新搜索')
    }
  }

  function option(file: WorkspaceSearchFile, hit?: WorkspaceSearchHit): HTMLButtonElement {
    const row = document.createElement('button')
    row.type = 'button'
    row.id = `workspace-search-row-${rows.length}`
    row.className = hit ? 'workspace-search__hit' : 'workspace-search__file'
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', 'false')
    row.tabIndex = -1
    const position = rows.length
    row.addEventListener('click', () => {
      select(position)
      void open(file, hit)
    })
    rows.push(row)
    return row
  }

  function render(data: WorkspaceSearchResult): void {
    for (const file of data.files) {
      const group = mode === 'files' ? option(file) : document.createElement('div')
      if (mode === 'content') {
        group.className = 'workspace-search__group'
        group.setAttribute('role', 'group')
        group.setAttribute('aria-label', file.relativePath)
      }
      const title = document.createElement('strong')
      title.textContent = baseName(file.path)
      group.appendChild(title)
      group.title = file.relativePath
      const slash = file.relativePath.lastIndexOf('/')
      if (slash >= 0) {
        const folder = document.createElement('small')
        folder.textContent = file.relativePath.slice(0, slash)
        group.appendChild(folder)
      }
      for (const hit of file.hits) {
        const row = option(file, hit)
        const number = document.createElement('span')
        number.textContent = String(hit.line)
        const preview = document.createElement('span')
        const mark = document.createElement('mark')
        const end = hit.offset + input.value.length
        mark.textContent = hit.snippet.slice(hit.offset, end)
        preview.append(hit.snippet.slice(0, hit.offset), mark, hit.snippet.slice(end))
        row.append(number, preview)
        row.title = `${file.relativePath} · 第 ${hit.line} 行\n${hit.snippet}`
        group.appendChild(row)
      }
      results.appendChild(group)
    }
    const summary = rows.length
      ? `${data.files.length} 个文件` + (mode === 'content' ? ` · ${rows.length} 行` : '')
      : '没有匹配结果'
    status.textContent = [summary, ...data.notices].join('\n')
    input.setAttribute('aria-expanded', String(rows.length > 0))
    select(0)
    if (openFirst && document.activeElement === input) rows[0]?.click()
  }

  async function search(): Promise<void> {
    timer = undefined
    const current = generation
    busy = true
    status.textContent = '正在搜索…'
    try {
      const result = await window.api.searchWorkspace({ mode, query: input.value })
      if (current !== generation) return
      if (result.ok) render(result.value)
      else status.textContent = result.error
    } catch {
      if (current === generation) status.textContent = '搜索失败，请重试'
    } finally {
      if (current === generation) { busy = false; openFirst = false }
    }
  }

  function refresh(delay = 0): void {
    clear()
    input.disabled = !getWorkspace()
    openButton.hidden = !input.disabled
    if (input.disabled) {
      status.textContent = '打开文件夹后，即可搜索其中的 Markdown 和纯文本文件。'
    } else if (mode === 'content' && !input.value) {
      status.textContent = '搜索已保存的 Markdown 和纯文本，忽略大小写。'
    } else if (delay) {
      status.textContent = '正在搜索…'
      timer = window.setTimeout(() => void search(), delay)
    } else void search()
  }

  function focus(next: Mode): void {
    mode = next
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.searchMode === mode))
    input.placeholder = mode === 'content' ? '搜索工作区内容' : '输入文件名或路径'
    input.setAttribute('aria-label', input.placeholder)
    input.value = queries[mode]
    refresh()
    if (input.disabled) openButton.focus()
    else { input.focus(); input.select() }
  }

  for (const button of modes) button.addEventListener('click', () => focus(button.dataset.searchMode as Mode))
  openButton.addEventListener('click', async () => {
    await openFolder()
    if (getWorkspace()) input.focus()
  })
  function changed(): void {
    queries[mode] = input.value
    refresh(160)
  }
  input.addEventListener('compositionstart', clear)
  input.addEventListener('compositionend', changed)
  input.addEventListener('input', event => { if (!(event as InputEvent).isComposing) changed() })
  input.addEventListener('keydown', event => {
    if (event.isComposing) return
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      select(index + (event.key === 'ArrowUp' ? -1 : 1))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (rows[index]) rows[index].click()
      else if (!input.disabled && (input.value || mode === 'files')) {
        openFirst = true
        window.clearTimeout(timer)
        if (!busy) void search()
      }
    } else if (event.key === 'Escape') {
      event.preventDefault()
      if (busy || timer !== undefined) {
        clear()
        status.textContent = '搜索已取消，按 Enter 重试'
      } else editor.focus()
    }
  })

  function workspaceChanged(): void {
    queries.files = queries.content = input.value = ''
    if (container.closest('.is-hidden')) clear()
    else refresh()
  }

  // 初始状态不抢编辑器焦点，也不遍历工作区。
  modes[0]?.setAttribute('aria-pressed', 'true')
  input.placeholder = '搜索工作区内容'
  input.setAttribute('aria-label', input.placeholder)
  refresh()
  return { focus, workspaceChanged }
}
