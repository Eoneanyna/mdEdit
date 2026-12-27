import { isRelativeLink, isWebLink, splitRelativeLink, type DocumentPreview } from '@shared/links'
import { el } from '../app/dom'
import type { TabManager } from '../app/tab-manager'
import type { EditorHandle } from '../editor/editor'
import type { DocumentState } from '../state/document'
import { renderMarkdown } from '../ui/markdown'
import { headingFor, headingsIn, type HeadingAnchor } from './anchors'

interface PreviewOptions {
  editor: EditorHandle
  doc: DocumentState
  tabs: TabManager
  getWorkspace: () => string | null
  openFile: (path: string) => Promise<void>
  notify: (message: string) => void
  visibility: (visible: boolean, restoreAssistant: boolean) => void
}

interface PreviewPage {
  source: string | null
  href: string
  anchor: string
  scroll?: number
}

/** 文档只读预览。主编辑器不切换内容，历史栈只保留导航信息，不缓存其他文件的正文。 */
export function createLinkPreview(options: PreviewOptions) {
  const { doc, tabs, editor, getWorkspace, notify } = options
  const drawer = el('#link-drawer')
  const editorPane = el('#editor-host')
  const content = el('#link-content')
  const subtitle = el('#link-path')
  const note = el('#link-note')
  const select = el<HTMLSelectElement>('#link-heading')
  const back = el<HTMLButtonElement>('#link-back')
  const open = el<HTMLButtonElement>('#link-open')
  const stack: PreviewPage[] = []
  let source: ReturnType<typeof capture> | null = null
  let generation = 0
  let headings: HeadingAnchor[] = []
  let current: DocumentPreview | undefined

  function capture() {
    const view = editor.getView?.()
    return {
      id: tabs.activeId(), path: doc.path, scroll: editorPane.scrollTop, workspace: getWorkspace(),
      document: view?.state.doc, selection: view?.state.selection
    }
  }

  function sameSource(): boolean {
    return !!source && source.path === doc.path && source.id === tabs.activeId() && source.workspace === getWorkspace()
  }

  function close(restoreAssistant = true, returnFocus = true): void {
    if (!source) return
    const saved = source
    const same = sameSource()
    source = null
    ++generation
    stack.length = 0
    current = undefined
    headings = []
    content.replaceChildren()
    select.replaceChildren()
    subtitle.textContent = ''
    note.textContent = ''
    drawer.inert = true
    drawer.classList.remove('is-open')
    options.visibility(false, restoreAssistant)
    if (same && returnFocus) {
      editor.focus()
      const view = editor.getView?.()
      if (view && saved.document === view.state.doc && saved.selection?.eq(view.state.selection)) {
        editorPane.scrollTop = saved.scroll
      }
    }
  }

  function point(anchor: string, savedScroll?: number): void {
    const target = headingFor(headings, anchor)
    for (const item of headings) item.element.classList.toggle('link-heading-target', item === target)
    select.value = target ? String(headings.indexOf(target)) : ''
    note.classList.toggle('is-warning', !!anchor && !target)
    note.textContent = anchor && !target ? '未找到标题「' + anchor + '」，已显示全文' : ''
    content.scrollTop = savedScroll ?? (target ? Math.max(0, target.element.offsetTop - 20) : 0)
  }

  function display(file: DocumentPreview, page: PreviewPage, memory: boolean): void {
    current = file
    const path = file.relativePath + (memory ? ' · 编辑中的副本' : '')
    subtitle.textContent = path
    subtitle.title = path
    if (file.kind === 'text') {
      const pre = document.createElement('pre')
      pre.className = 'link-text'
      pre.textContent = file.content
      content.replaceChildren(pre)
    } else {
      renderMarkdown(content, file.content, { openDocument: href => void follow(file.path || null, href) })
    }
    if (!file.content.trim()) content.textContent = '这份文档还是空的'
    headings = headingsIn(content)
    select.hidden = !headings.length
    select.replaceChildren(new Option('文档开头', ''), ...headings.map(({ text, element }, index) =>
      new Option('　'.repeat(Math.max(0, Number(element.tagName[1]) - 1)) + (text || '空标题'), String(index))))
    open.disabled = !file.path && !file.anchor
    open.textContent = file.path === (doc.path ?? '') ? '在正文定位' : '在标签页打开'
    content.focus({ preventScroll: true })
    point(page.anchor, page.scroll)
  }

  async function load(page: PreviewPage): Promise<void> {
    const ticket = ++generation
    current = undefined
    headings = []
    back.disabled = stack.length < 2
    select.hidden = true
    open.disabled = true
    subtitle.textContent = page.href
    subtitle.title = page.href
    note.textContent = ''
    content.textContent = '正在读取…'
    try {
      const link = splitRelativeLink(page.href)
      if (!link.path && page.source === doc.path) {
        display({
          path: doc.path ?? '', relativePath: doc.name, anchor: page.anchor,
          kind: 'markdown', content: editor.getMarkdown()
        }, page, doc.dirty)
        return
      }
      if (!page.source) throw new Error('请先保存当前文档，再预览相对路径')
      const result = await window.api.previewLink(page.source, page.href)
      if (ticket !== generation || !sameSource()) return
      if (!result.ok) throw new Error(result.error)
      const file = result.value
      const tab = tabs.tabs().find(item => item.path === file.path)
      const snapshot = tab && tabs.saveSnapshot(tab.id)
      const memory = !!snapshot && (!!snapshot.document.detached || snapshot.markdown !== snapshot.document.baseline)
      if (memory && snapshot) {
        file.content = snapshot.markdown
        file.kind = snapshot.document.kind
      }
      display(file, page, memory)
    } catch (error) {
      if (ticket !== generation) return
      content.replaceChildren()
      note.classList.add('is-warning')
      note.textContent = error instanceof Error ? error.message : '无法预览链接'
      el('#link-close').focus()
    }
  }

  async function follow(path: string | null, href: string): Promise<void> {
    if (!source) {
      source = capture()
      drawer.inert = false
      drawer.classList.add('is-open')
      options.visibility(true, true)
    }
    const previous = stack.at(-1)
    if (previous) previous.scroll = content.scrollTop
    let anchor = ''
    try { anchor = splitRelativeLink(href).anchor } catch { /* 读取时显示完整错误 */ }
    const page = { source: path, href, anchor }
    stack.push(page)
    if (stack.length > 32) stack.shift()
    await load(page)
  }

  async function goToDocument(): Promise<void> {
    const page = stack.at(-1)
    if (!current || !page || !sameSource()) return
    const { path } = current
    const anchor = page.anchor
    if (path !== (doc.path ?? '') && page.source) {
      const ticket = generation
      const result = await window.api.previewLink(page.source, page.href)
      if (ticket !== generation || !sameSource()) return
      if (!result.ok || result.value.path !== path) { await load(page); return }
    }
    close(false)
    if (path && doc.path !== path) await options.openFile(path)
    if ((doc.path ?? '') !== path) return
    const view = editor.getView?.()
    if (view && anchor) {
      const target = headingFor(headingsIn(view.dom), anchor)
      if (!target) { notify('未找到对应标题，已打开文档'); return }
      editor.setCursor(view.posAtDOM(target.element, 0))
      editor.focus()
      target.element.scrollIntoView({ block: 'start' })
    } else if (view) {
      editor.setCursor(0)
      editorPane.scrollTop = 0
    }
  }

  function atCursor(): void {
    const selection = editor.getView?.()?.state.selection
    const href = selection && [...selection.$from.marks(), ...(selection.$from.nodeAfter?.marks ?? [])]
      .find(mark => mark.type.name === 'link')?.attrs.href
    if (typeof href !== 'string' || !isRelativeLink(href)) {
      notify('请将光标放在文档的相对链接上')
      return
    }
    void follow(doc.path, href)
  }

  // 普通单击保留编辑能力。修饰键单击在 ProseMirror 改变光标前截获。
  const action = (event: MouseEvent): string | null => {
    if (event.button !== 0 || !(event.target instanceof Element) || doc.kind !== 'markdown') return null
    const link = event.target.closest<HTMLAnchorElement>('.ProseMirror a, .milkdown-link-preview a.link-display')
    if (!link || (!event.metaKey && !event.ctrlKey && !link.closest('.milkdown-link-preview'))) return null
    return link.getAttribute('href') ?? ''
  }
  document.addEventListener('mousedown', event => {
    if (action(event) === null) return
    event.preventDefault()
    event.stopPropagation()
  }, true)
  document.addEventListener('click', event => {
    const href = action(event)
    if (href === null) return
    event.preventDefault()
    event.stopPropagation()
    if (isRelativeLink(href)) void follow(doc.path, href)
    else if (isWebLink(href)) void window.api.openExternal(href)
    else notify('仅支持工作区相对路径或网页链接')
  }, true)
  select.onchange = () => {
    const page = stack.at(-1)
    if (!page) return
    const heading = select.value === '' ? null : headings[Number(select.value)]
    page.anchor = heading?.slug || heading?.text || ''
    point(page.anchor)
  }
  open.onclick = () => void goToDocument()
  el('#link-close').onclick = () => close()
  back.onclick = () => {
    if (stack.length < 2) return
    stack.pop()
    void load(stack.at(-1)!)
  }
  doc.subscribe(() => { if (source && !sameSource()) close(false, false) })
  return { close, atCursor, isOpen: () => source !== null }
}
