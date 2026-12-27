import type { EditorHandle } from '../editor/editor'
import { createWorkspaceSearch } from '../search/workspace-search'
import { createLinkPreview } from '../links/preview'
import type { TabManager } from './tab-manager'
import type { DocumentState } from '../state/document'
import { icon } from '../ui/icons'
import { showPopup } from '../ui/popup'
import { baseName, dirName } from '../utils/path'
import type { AiPanelWiring } from './ai-panel-wiring'
import { el } from './dom'
import type { FileActions } from './file-actions'

type Panel = 'files' | 'outline' | 'search'
interface WorkbenchOptions {
  doc: DocumentState
  editor: EditorHandle
  tabs: TabManager
  ai: AiPanelWiring
  files: FileActions
  openFolder: () => Promise<void>
  getWorkspace: () => string | null
  refreshOutline: () => void
  newDocument: () => void
  openFind: () => void
  notify: (message: string) => void
}

/** 快捷键、原生菜单和窗口内按钮共用相同的切换行为。 */
export function createWorkbench(options: WorkbenchOptions) {
  const { editor, doc, files, ai, openFolder, notify } = options
  const shell = el('.app')
  const sidebar = el('#sidebar')
  const sidebarButton = el('#btn-sidebar')
  const focusButton = el('#btn-focus')
  const drawer = el('#ai-drawer')
  const preview = el<HTMLDialogElement>('#source-dialog')
  const compact = window.matchMedia('(max-width: 1099px)')
  const mac = window.api.platform === 'darwin'
  let panel: Panel = 'files'
  let collapsed = false
  let focused = false
  let reopenAssistant = false
  let assistantBeforePreview = false

  const search = createWorkspaceSearch({
    container: el('#workspace-search'),
    getWorkspace: options.getWorkspace,
    getActivePath: () => doc.path,
    openPath: path => files.openPath(path, false, false),
    openFolder,
    editor,
    notify
  })

  const renderLayout = (): void => {
    const sideOpen = shell.querySelector('.side-drawer.is-open') !== null
    sidebar.hidden = collapsed || focused || (compact.matches && sideOpen)
    shell.classList.toggle('is-focused', focused)
    sidebarButton.setAttribute('aria-expanded', String(!sidebar.hidden))
    focusButton.setAttribute('aria-pressed', String(focused))
    focusButton.title = (focused ? '退出专注' : '专注写作') + (mac ? ' (⌘⇧J)' : ' (Ctrl+Shift+J)')
    focusButton.setAttribute('aria-label', focused ? '退出专注' : '专注写作')
  }
  const links = createLinkPreview({
    doc, editor, tabs: options.tabs, getWorkspace: options.getWorkspace, notify,
    openFile: path => files.openPath(path, false, false),
    visibility: (visible, restore) => {
      if (visible) {
        assistantBeforePreview = drawer.classList.contains('is-open')
        if (assistantBeforePreview) ai.toggle(false)
      } else {
        if (restore && assistantBeforePreview) ai.toggle(true)
        assistantBeforePreview = false
      }
      renderLayout()
    }
  })
  function setFocus(value: boolean): void {
    if (focused === value) return
    links.close()
    focused = value
    if (focused) {
      reopenAssistant = drawer.classList.contains('is-open')
      if (reopenAssistant) ai.toggle(false)
    } else if (reopenAssistant) {
      ai.toggle(true)
    }
    renderLayout()
    editor.focus()
  }
  function showSidebar(): void {
    setFocus(false)
    if (compact.matches) links.close(false)
    if (compact.matches && drawer.classList.contains('is-open')) ai.toggle(false)
    collapsed = false
    renderLayout()
  }
  function toggleSidebar(): void {
    if (sidebar.hidden) showSidebar()
    else { collapsed = true; renderLayout(); editor.focus() }
  }
  function setTab(tab: Panel, mode: 'files' | 'content' = 'content'): void {
    showSidebar()
    panel = tab
    for (const button of shell.querySelectorAll<HTMLElement>('.sidebar__tab')) {
      const active = button.dataset.tab === tab
      button.classList.toggle('is-active', active)
      button.setAttribute('aria-pressed', String(active))
    }
    for (const node of shell.querySelectorAll<HTMLElement>('.sidebar__panel')) {
      node.classList.toggle('is-hidden', node.dataset.panel !== tab)
    }
    if (tab === 'outline') options.refreshOutline()
    if (tab === 'search') search.focus(mode)
  }
  function toggleAi(): void {
    links.close(false)
    if (focused) { reopenAssistant = false; setFocus(false) }
    ai.toggle()
    renderLayout()
  }
  function rewrite(): void {
    links.close(false)
    if (focused) { reopenAssistant = false; setFocus(false) }
    ai.toggle(true, 'rewrite')
    renderLayout()
  }
  function openSource(): void {
    if (doc.kind === 'text') return
    const source = el<HTMLTextAreaElement>('#source-text')
    source.value = doc.contentForSave()
    source.setSelectionRange(0, 0)
    el('#copy-source').textContent = '复制源码'
    preview.showModal()
    source.scrollTop = 0
    source.focus()
  }
  el('#close-source').addEventListener('click', () => preview.close())
  preview.addEventListener('close', () => {
    el<HTMLTextAreaElement>('#source-text').value = ''
    editor.focus()
  })
  el('#copy-source').addEventListener('click', async () => {
    const source = el<HTMLTextAreaElement>('#source-text')
    try {
      await navigator.clipboard.writeText(source.value)
      el('#copy-source').textContent = '已复制'
    } catch {
      source.select()
      el('#copy-source').textContent = mac ? '请按 ⌘C' : '请按 Ctrl+C'
    }
  })

  const openFileDialog = async (): Promise<void> => {
    const path = await window.api.chooseFile()
    if (path) await files.openPath(path)
  }
  const quickOpen = (): void => setTab('search', 'files')
  const toggleFocus = (): void => setFocus(!focused)
  const toggleOutline = (): void => setTab(!sidebar.hidden && panel === 'outline' ? 'files' : 'outline')
  function workspaceChanged(): void {
    links.close(false, false)
    search.workspaceChanged()
  }

  for (const button of shell.querySelectorAll<HTMLElement>('.sidebar__tab')) {
    button.addEventListener('click', () => setTab(button.dataset.tab as Panel))
  }
  el('#quick-key').textContent = mac ? '⌘ P' : 'Ctrl P'
  el('#quick-open').addEventListener('click', quickOpen)
  el('#btn-new').addEventListener('click', options.newDocument)
  el('#add-tab').addEventListener('click', options.newDocument)
  el('#btn-open-folder').addEventListener('click', () => void openFolder())
  el('#choose-folder').addEventListener('click', () => void openFolder())
  el('#choose-file').addEventListener('click', () => void openFileDialog())
  el('#save-state').addEventListener('click', () => void files.save())
  el('#btn-source').addEventListener('click', openSource)
  el('#btn-find').addEventListener('click', options.openFind)
  sidebarButton.addEventListener('click', toggleSidebar)
  focusButton.addEventListener('click', toggleFocus)
  el('#btn-ai').addEventListener('click', toggleAi)
  el('#ai-drawer-close').addEventListener('click', renderLayout)
  compact.addEventListener('change', renderLayout)
  // ProseMirror 会先消费 Escape。只在没有更具体的关闭目标时接管专注退出。
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing ||
        document.querySelector('dialog[open], :popover-open, .popup, .prompt-mask, .table-picker-overlay, .search-bar:not([hidden])')) return
    if (links.isOpen()) {
      event.preventDefault()
      event.stopPropagation()
      links.close()
    } else if (focused) {
      if (document.querySelector('.mdedit-painter-active, .milkdown-slash-menu[data-show="true"], .milkdown-toolbar[data-show="true"], .milkdown-link-edit[data-show="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      setFocus(false)
    }
    else if (drawer.contains(event.target as Node)) toggleAi()
    else if (sidebar.contains(event.target as Node) && event.target !== el('#workspace-search-input')) editor.focus()
  }, true)
  const recent = el('#btn-recent')
  recent.addEventListener('click', async () => {
    const paths = await window.api.getRecentFiles()
    if (!paths.length) return notify('暂无最近打开的文档')
    showPopup(recent, () => paths.map(path => ({
      label: baseName(path), hint: dirName(path) ?? path, action: () => files.openPath(path)
    })))
  })
  const updateRecent = async (): Promise<void> => {
    const paths = await window.api.getRecentFiles()
    const list = el('#recent-files')
    list.replaceChildren(...paths.slice(0, 6).map(path => {
      const button = document.createElement('button')
      button.title = path
      button.innerHTML = icon('file')
      const label = document.createElement('span')
      label.textContent = baseName(path)
      button.appendChild(label)
      button.addEventListener('click', () => void files.openPath(path))
      return button
    }))
    if (!paths.length) list.textContent = '打开过的文档会显示在这里'
  }
  let lastPath: string | null | undefined
  doc.subscribe(({ path }) => {
    if (path !== lastPath && !options.getWorkspace()) void updateRecent()
    lastPath = path
  })
  renderLayout()
  return { setTab, toggleOutline, toggleAi, rewrite, toggleSidebar, toggleFocus, quickOpen, openFileDialog, previewLink: links.atCursor,
    workspaceChanged, searchWorkspace: () => setTab('search') }
}
