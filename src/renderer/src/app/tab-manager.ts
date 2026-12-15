/**
 * 多标签页装配:标签栏、每标签内容/光标/滚动快照、关闭顺序与脏检查。
 *
 * 编辑器只有一份实例;切标签时保存内容与位置,再恢复目标标签,
 * 避免为 10 个中等文档创建 10 份 Crepe/ProseMirror。
 */
import { kindOf, type OpenedDocument, type ReadingProgress } from '@shared/ipc'
import type { EditorHandle } from '../editor/editor'
import type { DocumentInternalState, DocumentState, EditableKind } from '../state/document'
import { MAX_TABS, TabStore, type TabState } from '../state/tabs'
import { baseName } from '../utils/path'
import { showCloseTabDialog } from '../ui/close-tab-dialog'
import { restoreReadingProgress, type ReadingProgressTracker } from './reading-progress'

export interface TabSnapshot {
  document: DocumentInternalState
  markdown: string
  cursor: number
  ratio: number
  kind: EditableKind
}

export interface TabManagerOptions {
  editor: EditorHandle
  doc: DocumentState
  editorPane: HTMLElement
  bar: HTMLElement
  progress: ReadingProgressTracker
  notify: (message: string) => void
  save: () => Promise<boolean>
  /** 切换标签后清空查找状态;由宿主接到查找栏 */
  resetSearch?: () => void
  /** 标签激活后刷新状态栏、大纲与字数 */
  afterActivate: () => void
}

export interface TabManager {
  /** 打开或切换到指定文件;返回 true 表示已接管 */
  open: (filePath: string, restoreReading?: boolean) => Promise<boolean>
  activate: (id: string) => Promise<void>
  close: (id: string) => Promise<boolean>
  closeAllForWindow: () => Promise<boolean>
  next: () => Promise<void>
  previous: () => Promise<void>
  /** 保存、改名或外部变更后同步当前标签 */
  syncCurrent: () => void
  /** 新建文档:先保存当前标签快照,再追加一个空白标签 */
  addBlank: (kind: EditableKind) => void
  tabs: () => readonly TabState[]
  activeId: () => string | null
  /** 某标签对应的磁盘文件被外部修改后重新载入 */
  reload: (filePath: string) => Promise<void>
  /** 测试钩子:查看当前标签快照的滚动比例 */
  snapshotRatio: (id: string) => number | undefined
}

function editableKindOf(name: string): EditableKind {
  return kindOf(name) === 'text' ? 'text' : 'markdown'
}

export function createTabManager(options: TabManagerOptions): TabManager {
  const { editor, doc, editorPane, bar, progress, notify } = options
  const store = new TabStore()
  const snapshots = new Map<string, TabSnapshot>()
  let switching = false

  function currentRatio(): number {
    const max = editorPane.scrollHeight - editorPane.clientHeight
    return max > 0 ? Math.min(1, Math.max(0, editorPane.scrollTop / max)) : 0
  }

  function restoreRatio(ratio: number): void {
    if (ratio <= 0) return
    let attempts = 0
    const apply = (): void => {
      const max = editorPane.scrollHeight - editorPane.clientHeight
      if (max > 0) {
        editorPane.scrollTop = Math.min(1, Math.max(0, ratio)) * max
        return
      }
      // 切换后 ProseMirror 重新排版,高度可能还没就绪;最多等 10 帧
      if (++attempts < 10) requestAnimationFrame(apply)
    }
    requestAnimationFrame(apply)
  }

  function capture(): void {
    const id = store.activeId
    if (!id) return
    const existing = snapshots.get(id)
    // 切标签瞬间浏览器可能已把滚动位置归零;保留离开前记录过的比例
    const ratio = currentRatio() || existing?.ratio || 0
    snapshots.set(id, {
      document: doc.exportState(),
      markdown: editor.getMarkdown(),
      cursor: editor.getCursor(),
      ratio,
      kind: editor.getMode()
    })
    store.update(id, { dirty: doc.dirty, name: doc.name, path: doc.path })
  }

  function render(): void {
    bar.replaceChildren(...store.tabs.map(tab => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'tab' + (tab.id === store.activeId ? ' is-active' : '')
      button.dataset.tabId = tab.id
      button.title = tab.path ?? tab.name
      button.setAttribute('role', 'tab')
      button.setAttribute('aria-selected', String(tab.id === store.activeId))

      const label = document.createElement('span')
      label.className = 'tab__label'
      label.textContent = (tab.dirty ? '● ' : '') + tab.name
      const close = document.createElement('span')
      close.className = 'tab__close'
      close.dataset.closeTab = tab.id
      close.textContent = '×'
      close.setAttribute('role', 'button')
      close.setAttribute('aria-label', `关闭 ${tab.name}`)
      button.append(label, close)

      button.addEventListener('click', event => {
        const target = event.target as HTMLElement
        if (target.dataset.closeTab) void closeTab(target.dataset.closeTab)
        else void activateTab(tab.id)
      })
      button.addEventListener('auxclick', event => {
        if (event.button === 1) { event.preventDefault(); void closeTab(tab.id) }
      })
      return button
    }))
  }

  /** 把当前所有标签路径同步给主进程监听,任一文件变动都能定位到对应标签 */
  function syncWatch(): void {
    window.api.watchFiles(store.tabs.map(tab => tab.path).filter((path): path is string => path !== null))
  }

  function apply(snapshot: TabSnapshot): void {
    editor.setMode(snapshot.kind)
    editor.setMarkdown(snapshot.markdown)
    // 先让编辑器载入内容,再恢复基线;否则脏标记会按旧内容计算
    doc.restoreState(snapshot.document)
    editor.setCursor(snapshot.cursor)
    restoreRatio(snapshot.ratio)
  }

  function resetSearch(): void {
    options.resetSearch?.()
  }

  async function activateTab(id: string): Promise<void> {
    if (switching || id === store.activeId) return
    const target = store.tabs.find(tab => tab.id === id)
    if (!target) return
    switching = true
    try {
      progress.remember()
      capture()
      store.activate(id)
      const snapshot = snapshots.get(id)
      if (snapshot) apply(snapshot)
      resetSearch()
      syncWatch()
      render()
      options.afterActivate()
      editor.focus()
    } finally {
      switching = false
    }
  }

  /** 关闭脏标签:保存成功后继续,放弃则直接关,取消则中止 */
  async function confirmDirty(tab: TabState): Promise<boolean> {
    const choice = await showCloseTabDialog(tab.name)
    if (choice === 'cancel') return false
    if (choice === 'discard') return true
    if (tab.id === store.activeId) return options.save()
    // 非当前标签:先切过去再保存,保证保存的是这个标签
    await activateTab(tab.id)
    return options.save()
  }

  async function closeTab(id: string): Promise<boolean> {
    const target = store.tabs.find(tab => tab.id === id)
    if (!target) return true
    const dirty = id === store.activeId ? doc.dirty : target.dirty
    if (dirty) {
      const ok = await confirmDirty(target)
      if (!ok) return false
    }
    const wasActive = id === store.activeId
    if (wasActive) {
      progress.remember()
      capture()
    }
    const next = store.close(id)
    snapshots.delete(id)
    if (wasActive && next) {
      switching = true
      try {
        const snapshot = snapshots.get(next.id)
        if (snapshot) apply(snapshot)
        resetSearch()
        syncWatch()
        options.afterActivate()
      } finally {
        switching = false
      }
    } else if (!next) {
      doc.reset('', 'markdown')
      resetSearch()
      syncWatch()
      options.afterActivate()
    }
    render()
    return true
  }

  async function open(filePath: string, restoreReading = true): Promise<boolean> {
    const existing = store.findPath(filePath)
    if (existing) {
      await activateTab(existing.id)
      return true
    }
    if (store.tabs.length >= MAX_TABS) {
      notify(`最多同时打开 ${MAX_TABS} 个标签,请先关闭部分标签`)
      return true
    }
    const result = await window.api.readFile(filePath)
    if (!result.ok) {
      notify(`打开失败:${result.error}`)
      return true
    }
    const opened: OpenedDocument = result.value
    progress.remember()
    capture()
    const tab = store.add({ path: opened.path, name: opened.name })
    if (!tab) return true
    const kind = editableKindOf(opened.name)
    doc.open(opened)
    snapshots.set(tab.id, {
      document: doc.exportState(),
      markdown: opened.content,
      cursor: 0,
      ratio: 0,
      kind
    })
    store.update(tab.id, { dirty: false })
    resetSearch()
    syncWatch()
    render()
    options.afterActivate()
    if (restoreReading) {
      const saved: ReadingProgress | null = await window.api.getReadingProgress(opened.path)
      if (saved) restoreReadingProgress(editor, editorPane, saved)
    }
    editor.focus()
    notify(`已打开 ${opened.name}`)
    return true
  }

  async function next(): Promise<void> {
    const index = store.tabs.findIndex(tab => tab.id === store.activeId)
    if (index < 0 || store.tabs.length < 2) return
    await activateTab(store.tabs[(index + 1) % store.tabs.length].id)
  }

  async function previous(): Promise<void> {
    const index = store.tabs.findIndex(tab => tab.id === store.activeId)
    if (index < 0 || store.tabs.length < 2) return
    await activateTab(store.tabs[(index - 1 + store.tabs.length) % store.tabs.length].id)
  }

  function syncCurrent(): void {
    const id = store.activeId
    if (!id) return
    store.update(id, { dirty: doc.dirty, name: doc.name, path: doc.path })
    const snapshot = snapshots.get(id)
    if (snapshot) {
      snapshot.document = doc.exportState()
      snapshot.markdown = editor.getMarkdown()
      snapshot.kind = editor.getMode()
      snapshot.cursor = editor.getCursor()
    }
    render()
  }

  /** 新建:先保存当前标签快照,再追加空白标签并清空编辑器 */
  function addBlank(kind: EditableKind): void {
    capture()
    const name = kind === 'text' ? '未命名.txt' : '未命名.md'
    const tab = store.add({ path: null, name })
    if (!tab) return
    doc.reset('', kind)
    snapshots.set(tab.id, {
      document: doc.exportState(),
      markdown: '',
      cursor: 0,
      ratio: 0,
      kind
    })
    resetSearch()
    syncWatch()
    render()
    options.afterActivate()
  }

  async function closeAllForWindow(): Promise<boolean> {
    // 关窗拦截:逐个处理脏标签,但不移除标签本身(窗口马上要关)
    const original = store.activeId
    try {
      for (const tab of [...store.tabs]) {
        if (tab.id !== store.activeId) await activateTab(tab.id)
        if (!doc.dirty) continue
        // 关窗没有「放弃」选项:保存成功才继续,取消或失败都中止关闭
        const ok = await options.save()
        if (!ok) return false
      }
      return true
    } finally {
      if (original && original !== store.activeId) await activateTab(original)
    }
  }

  /** 外部变更只重载对应标签;不在标签里则忽略 */
  async function reload(filePath: string): Promise<void> {
    const tab = store.findPath(filePath)
    if (!tab) return
    const wasActive = tab.id === store.activeId
    const result = await window.api.readFile(filePath)
    if (!result.ok) { notify(`重新载入失败:${result.error}`); return }
    const kind = editableKindOf(result.value.name)
    const snapshot: TabSnapshot = {
      document: { path: result.value.path, name: result.value.name, kind, rawContent: result.value.content, baseline: result.value.content },
      markdown: result.value.content,
      cursor: 0,
      ratio: wasActive ? currentRatio() : 0,
      kind
    }
    snapshots.set(tab.id, snapshot)
    store.update(tab.id, { dirty: false, name: result.value.name, path: result.value.path })
    if (wasActive) {
      apply(snapshot)
      options.afterActivate()
    }
    render()
  }

  return { open, activate: activateTab, close: closeTab, closeAllForWindow, next, previous, syncCurrent, addBlank, reload,
    tabs: () => store.tabs, activeId: () => store.activeId, snapshotRatio: id => snapshots.get(id)?.ratio }
}
