/**
 * 多标签页装配:标签栏、每标签内容/光标/滚动快照、关闭顺序与脏检查。
 *
 * 编辑器只有一份实例;切标签时保存内容与位置,再恢复目标标签,
 * 避免为 10 个中等文档创建 10 份 Crepe/ProseMirror。
 */
import { kindOf, type ImageOrigins, type OpenedDocument, type ReadingProgress } from '@shared/ipc'
import type { EditorHandle } from '../editor/editor'
import type { DocumentInternalState, DocumentState, EditableKind } from '../state/document'
import { MAX_TABS, TabStore, type TabState } from '../state/tabs'
import { baseName, isPathInside } from '../utils/path'
import { showCloseTabDialog } from '../ui/close-tab-dialog'
import { restoreReadingProgress, type ReadingProgressTracker } from './reading-progress'
import { SaveQueue } from './save-queue'

export interface TabSnapshot {
  restoreSession?: () => void
  document: DocumentInternalState
  markdown: string
  cursor: number
  ratio: number
  kind: EditableKind
  /** 后台重读的原文在首次激活时再由编辑器生成规范化基线。 */
  fromDisk?: boolean
}

export interface SaveSnapshot {
  id: string
  document: DocumentInternalState
  markdown: string
}

export interface TabManagerOptions {
  editor: EditorHandle
  doc: DocumentState
  editorPane: HTMLElement
  bar: HTMLElement
  progress: ReadingProgressTracker
  notify: (message: string) => void
  save: (id: string) => Promise<boolean>
  scheduleAutoSave?: (id: string) => void
  reportState?: (unsavedNames: string[]) => void
  /** 切换标签后清空查找状态;由宿主接到查找栏 */
  resetSearch?: () => void
  /** 标签激活后刷新状态栏、大纲与字数 */
  afterActivate: () => void
}

export interface TabManager {
  saves: SaveQueue
  /** 打开或切换到指定文件;返回 true 表示已接管 */
  open: (filePath: string, restoreReading?: boolean) => Promise<boolean>
  activate: (id: string) => Promise<void>
  close: (id: string) => Promise<boolean>
  prepareClose: () => Promise<boolean>
  resumeAutoSave: () => void
  closeAllForWindow: () => Promise<boolean>
  next: () => Promise<void>
  previous: () => Promise<void>
  /** 保存、改名或外部变更后同步当前标签 */
  syncCurrent: () => void
  saveSnapshot: (id?: string) => SaveSnapshot | null
  commitSave: (saved: SaveSnapshot, target: string, content: string, pendingImages?: ImageOrigins) => boolean
  renamePath: (oldPath: string, newPath: string) => void
  deletePath: (path: string) => number
  keepLocalCopy: (filePath: string) => void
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

function affected(path: string, entry: string): boolean {
  // Windows 可忽略大小写，POSIX 下同名不同大小写的文件必须分别处理。
  if (entry.includes('\\')) return isPathInside(entry, path)
  return path === entry || path.startsWith(entry + '/')
}

export function createTabManager(options: TabManagerOptions): TabManager {
  const { editor, doc, editorPane, bar, progress, notify } = options
  const store = new TabStore()
  const snapshots = new Map<string, TabSnapshot>()
  const saves = new SaveQueue(report)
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
    // 初始语法帮助及最后一个标签关闭后的空白页也能输入。切换前同步
    // 读取编辑器，防止延迟的内容变化事件晚于打开文件操作。
    const markdown = doc.currentContent
    const state = doc.exportState()
    const dirty = !!state.detached || markdown !== state.baseline
    if (!store.activeId && dirty) store.add({ path: doc.path, name: doc.name, dirty })
    const id = store.activeId
    if (!id) return
    const existing = snapshots.get(id)
    // 切标签瞬间浏览器可能已把滚动位置归零;保留离开前记录过的比例
    const ratio = currentRatio() || existing?.ratio || 0
    snapshots.set(id, {
      restoreSession: editor.captureSession?.(),
      document: state,
      markdown,
      cursor: editor.getCursor(),
      ratio,
      kind: editor.getMode()
    })
    store.update(id, { dirty, name: doc.name, path: doc.path })
    if (doc.path && dirty && !saves.isClosing(id)) options.scheduleAutoSave?.(id)
  }

  function report(): void {
    options.reportState?.(store.tabs.filter(tab => tab.dirty || saves.busy(tab.id)).map(tab => tab.name))
  }

  function render(): void {
    report()
    bar.replaceChildren(...store.tabs.map(tab => {
      const item = document.createElement('div')
      item.className = 'tab' + (tab.id === store.activeId ? ' is-active' : '')
      item.dataset.tabId = tab.id
      item.title = tab.path ?? tab.name
      const label = document.createElement('button')
      label.type = 'button'
      label.className = 'tab__label'
      label.setAttribute('role', 'tab')
      label.setAttribute('aria-selected', String(tab.id === store.activeId))
      label.textContent = (tab.dirty ? '● ' : '') + tab.name
      label.addEventListener('keydown', event => {
        if (event.key !== 'Delete') return
        event.preventDefault()
        void closeTab(tab.id)
      })
      const close = document.createElement('button')
      close.type = 'button'
      close.className = 'tab__close'
      close.dataset.closeTab = tab.id
      close.textContent = '×'
      close.setAttribute('aria-label', `关闭 ${tab.name}`)
      item.append(label, close)

      item.addEventListener('click', event => {
        if (event.target === close) void closeTab(tab.id)
        else void activateTab(tab.id)
      })
      item.addEventListener('auxclick', event => {
        if (event.button === 1) { event.preventDefault(); void closeTab(tab.id) }
      })
      return item
    }))
    const active = bar.querySelector<HTMLElement>('.tab.is-active')
    active?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }

  /** 把当前所有标签路径同步给主进程监听,任一文件变动都能定位到对应标签 */
  function syncWatch(): void {
    window.api.watchFiles(store.tabs.map(tab => tab.path).filter((path): path is string => path !== null))
  }

  function apply(snapshot: TabSnapshot): void {
    const { path, name, rawContent, kind } = snapshot.document
    if (snapshot.fromDisk && path) {
      doc.open({ path, name, content: rawContent, kind })
    } else {
      doc.restoreState(snapshot.document, snapshot.markdown, snapshot.restoreSession)
    }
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
    return options.save(tab.id)
  }

  async function closeTab(id: string): Promise<boolean> {
    const closed = await saves.close(id, () => closeSettledTab(id))
    if (!closed && store.tabs.some(tab => tab.id === id && tab.dirty && tab.path)) options.scheduleAutoSave?.(id)
    return closed
  }

  async function closeSettledTab(id: string): Promise<boolean> {
    const target = store.tabs.find(tab => tab.id === id)
    if (!target) return true
    const dirty = id === store.activeId ? doc.dirty : target.dirty
    if (dirty) {
      const ok = await confirmDirty(target)
      if (!ok || saves.busy(id)) return false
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
        options.afterActivate()
      } finally {
        switching = false
      }
    } else if (!next) {
      switching = true
      try {
        doc.reset('', 'markdown')
      } finally {
        switching = false
      }
      resetSearch()
      options.afterActivate()
    }
    syncWatch()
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
    if (saves.reserved(filePath)) {
      notify('该文件正在另存，请稍后打开')
      return false
    }
    const result = await window.api.readFile(filePath)
    if (!result.ok) {
      notify(`打开失败:${result.error}`)
      return true
    }
    const opened: OpenedDocument = result.value
    if (saves.reserved(opened.path)) {
      notify('该文件正在另存，请稍后打开')
      return false
    }
    const alreadyOpened = store.findPath(opened.path)
    if (alreadyOpened) {
      await activateTab(alreadyOpened.id)
      return true
    }
    progress.remember()
    capture()
    const tab = store.add({ path: opened.path, name: opened.name })
    if (!tab) return true
    const kind = editableKindOf(opened.name)
    doc.open(opened)
    editor.setCursor(0)
    editorPane.scrollTop = 0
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
      if (saved && store.activeId === tab.id) restoreReadingProgress(editor, editorPane, saved)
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
    if (switching) return
    if (!store.activeId && doc.dirty) capture()
    const id = store.activeId
    if (id) store.update(id, { dirty: doc.dirty, name: doc.name, path: doc.path })
    render()
  }

  /** 写盘时固定标签和编辑版本，回执到达时可能已切到另一篇。 */
  function saveSnapshot(id?: string): SaveSnapshot | null {
    if (!id && !store.activeId) {
      store.add({ path: doc.path, name: doc.name, dirty: doc.dirty })
      capture()
      render()
    }
    const key = id ?? store.activeId
    if (!key) return null
    if (key === store.activeId) return { id: key, document: doc.exportState(), markdown: doc.currentContent }
    const snapshot = snapshots.get(key)
    return snapshot ? { id: key, document: { ...snapshot.document }, markdown: snapshot.markdown } : null
  }

  function commitSave(saved: SaveSnapshot, target: string, content: string, pendingImages?: ImageOrigins): boolean {
    const tab = store.tabs.find(item => item.id === saved.id)
    if (!tab || tab.path !== saved.document.path) return false
    const name = baseName(target)
    const kind = editableKindOf(name)
    if (tab.id === store.activeId) {
      doc.markSaved(target, name, content, kind, saved.markdown, pendingImages)
      store.update(tab.id, { path: target, name, dirty: doc.dirty })
      if (kind !== saved.document.kind) options.afterActivate()
    } else {
      const snapshot = snapshots.get(tab.id)
      if (!snapshot) return false
      const dirty = snapshot.markdown !== saved.markdown
      if (!dirty && snapshot.kind !== kind) {
        snapshot.kind = kind
        snapshot.fromDisk = true
      }
      snapshot.document = { path: target, name, kind: snapshot.kind, rawContent: content, baseline: saved.markdown,
        pendingImages, imageHistory: snapshot.document.imageHistory }
      store.update(tab.id, { path: target, name, dirty })
    }
    if (saved.document.path !== target) syncWatch()
    if (tab.dirty) options.scheduleAutoSave?.(tab.id)
    render()
    return !tab.dirty
  }

  function renamePath(oldPath: string, newPath: string): void {
    for (const tab of store.tabs) {
      if (!tab.path || !affected(tab.path, oldPath)) continue
      const path = newPath + tab.path.slice(oldPath.length)
      const name = baseName(path)
      if (tab.id === store.activeId) {
        doc.renamed(path, name)
        options.afterActivate()
      } else {
        const snapshot = snapshots.get(tab.id)!
        const kind = editableKindOf(name)
        if (!tab.dirty && kind !== snapshot.kind) {
          snapshot.kind = kind
          snapshot.fromDisk = true
        }
        Object.assign(snapshot.document, { path, name, kind: snapshot.kind })
      }
      store.update(tab.id, { path, name })
    }
    syncWatch()
    render()
  }

  function detach(tab: TabState): void {
    const name = tab.name.replace(/(\.[^.]+)?$/, '（本地草稿）$1')
    const patch = { path: null, name, detached: tab.path ?? undefined }
    if (tab.id === store.activeId) doc.restoreState({ ...doc.exportState(), ...patch })
    else Object.assign(snapshots.get(tab.id)!.document, patch)
    store.update(tab.id, { path: null, name, dirty: true })
  }

  function deletePath(path: string): number {
    let kept = 0
    for (const tab of [...store.tabs]) {
      if (!tab.path || !affected(tab.path, path)) continue
      if (tab.id === store.activeId ? doc.dirty : tab.dirty) {
        detach(tab)
        kept++
      } else {
        void closeTab(tab.id)
      }
    }
    syncWatch()
    render()
    return kept
  }

  function keepLocalCopy(filePath: string): void {
    const tab = store.findPath(filePath)
    if (!tab) return
    detach(tab)
    syncWatch()
    render()
    notify(`「${baseName(filePath)}」已在外部更改，本地草稿请另存。重新打开原文件可查看磁盘版本。`)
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
    await saves.settle()
    syncCurrent()
    for (const tab of [...store.tabs]) {
      if (tab.dirty && !(await options.save(tab.id))) return false
    }
    return !doc.dirty && !store.tabs.some(tab => tab.dirty || saves.busy(tab.id))
  }

  async function prepareClose(): Promise<boolean> {
    saves.windowClosing = true
    await saves.settle()
    syncCurrent()
    return true
  }

  function resumeAutoSave(): void {
    saves.windowClosing = false
    for (const tab of store.tabs) {
      if (tab.dirty && tab.path) options.scheduleAutoSave?.(tab.id)
    }
  }

  /** 外部变更只重载对应标签;不在标签里则忽略 */
  async function reload(filePath: string): Promise<void> {
    const tab = store.findPath(filePath)
    if (!tab) return
    const dirty = (): boolean => tab.id === store.activeId ? doc.dirty : tab.dirty
    if (dirty()) return keepLocalCopy(filePath)
    const result = await window.api.readFile(filePath)
    if (store.findPath(filePath) !== tab) return
    if (dirty()) return keepLocalCopy(filePath)
    if (!result.ok) { notify(`重新载入失败:${result.error}`); return }
    const active = tab.id === store.activeId
    const kind = editableKindOf(result.value.name)
    const snapshot: TabSnapshot = {
      document: { path: result.value.path, name: result.value.name, kind, rawContent: result.value.content, baseline: result.value.content },
      markdown: result.value.content,
      cursor: 0,
      ratio: active ? currentRatio() : snapshots.get(tab.id)?.ratio ?? 0,
      fromDisk: true,
      kind
    }
    snapshots.set(tab.id, snapshot)
    store.update(tab.id, { dirty: false, name: result.value.name, path: result.value.path })
    if (active) {
      apply(snapshot)
      options.afterActivate()
    } else notify(`「${tab.name}」已在外部修改，切到该标签可查看最新内容`)
    render()
  }

  return { saves, open, activate: activateTab, close: closeTab, prepareClose, resumeAutoSave, closeAllForWindow, next, previous, syncCurrent, addBlank, reload,
    saveSnapshot, commitSave, renamePath, deletePath, keepLocalCopy,
    tabs: () => store.tabs, activeId: () => store.activeId, snapshotRatio: id => snapshots.get(id)?.ratio }
}
