import type { ImageOrigins, OpenedDocument } from '@shared/ipc'
import { imageResourceKey } from '@shared/links'
import { markdownReferences } from '@shared/markdown-references'
import type { EditorHandle, EditorMode } from '../editor/editor'

export interface DocumentSnapshot {
  path: string | null
  name: string
  dirty: boolean
}

/** 标签切换时需要保存/恢复的文档内部状态 */
export interface DocumentInternalState {
  path: string | null
  name: string
  kind: EditableKind
  rawContent: string
  baseline: string
  /** 文件被删除或外部改动后保留的本地副本，另存之前不能视作已保存。 */
  detached?: string
  pendingImages?: ImageOrigins
  imageHistory?: ReadonlySet<string>
}

export type DocumentListener = (snapshot: DocumentSnapshot) => void

const UNTITLED = '未命名.md'
const UNTITLED_TEXT = '未命名.txt'

export type EditableKind = Extract<EditorMode, 'markdown' | 'text'>

export function remainingImageOrigins(
  state: DocumentInternalState, content: string, latest: string, source?: string
): ImageOrigins | undefined {
  if (state.kind !== 'markdown' || (!source && !state.pendingImages)) return
  const origins = new Map(state.pendingImages)
  const key = (url: string) => imageResourceKey(url, window.api.platform === 'win32')
  if (source) {
    const history = new Set(state.imageHistory)
    if (latest !== content) for (const url of markdownReferences(latest).images) history.add(url)
    if (state.rawContent !== content) for (const url of markdownReferences(state.rawContent).images) history.add(url)
    for (const url of history) {
      if (!origins.has(key(url))) origins.set(key(url), source)
    }
  }
  if (!origins.size) return
  for (const url of markdownReferences(content).images) origins.delete(key(url))
  return origins.size ? [...origins] : undefined
}

/**
 * 当前文档的状态机:路径、未保存标记,以及与编辑器内容的同步。
 *
 * 脏标记以「编辑器序列化后的内容」为基准而非文件原文 —— 所见即所得编辑器
 * 打开时会把源码规范化(例如统一列表符号),用原文对比会导致刚打开就显示未保存。
 */
export class DocumentState {
  #path: string | null = null
  #name: string = UNTITLED
  #kind: EditableKind = 'markdown'
  #rawContent: string
  #baseline: string
  #detached?: string
  #pendingImages?: ImageOrigins
  #dirty = false
  #listeners: DocumentListener[] = []

  /** initialName 用于首屏的语法帮助;用户新建文档后一律回到「未命名.md」 */
  constructor(
    private readonly editor: EditorHandle,
    initialName: string = UNTITLED,
    initialKind: EditableKind = 'markdown'
  ) {
    this.#name = initialName
    this.#kind = initialKind
    editor.setMode(initialKind)
    this.#rawContent = this.currentContent
    this.#baseline = this.#rawContent
    editor.onChange(() => this.#recompute())
  }

  get path(): string | null {
    return this.#path
  }

  get pendingImages(): ImageOrigins | undefined {
    return this.#pendingImages
  }

  imagePath(url: string): string | null {
    const key = imageResourceKey(url, window.api.platform === 'win32')
    return this.#pendingImages?.find(([name]) => name === key)?.[1] ?? this.#path ?? this.#detached ?? null
  }

  get name(): string {
    return this.#name
  }

  get kind(): EditableKind {
    return this.#kind
  }

  get baseline(): string {
    return this.#baseline
  }

  get rawContent(): string {
    return this.#rawContent
  }

  get currentContent(): string {
    return this.editor.getMarkdown('source')
  }

  get dirty(): boolean {
    // 编辑器变更通知可能延迟；发送上下文、切换文件等操作必须读取即时状态。
    return !!this.#detached || this.currentContent !== this.#baseline
  }

  /** 保存时使用的内容：没有实际编辑时原样回写磁盘字节，避免序列化改写 */
  contentForSave(): string {
    const current = this.currentContent
    return current === this.#baseline ? this.#rawContent : current
  }

  subscribe(listener: DocumentListener): void {
    this.#listeners.push(listener)
    listener(this.#snapshot())
  }

  exportState(): DocumentInternalState {
    return {
      path: this.#path,
      name: this.#name,
      kind: this.#kind,
      rawContent: this.#rawContent,
      baseline: this.#baseline,
      detached: this.#detached,
      imageHistory: this.#kind === 'markdown' ? this.editor.imageHistory?.() : undefined,
      pendingImages: this.#pendingImages
    }
  }

  restoreState(state: DocumentInternalState, markdown?: string, restoreSession?: () => void): void {
    this.#path = state.path
    this.#detached = state.detached
    this.#pendingImages = state.pendingImages
    if (markdown !== undefined) {
      this.editor.setMode(state.kind)
      if (restoreSession) restoreSession()
      else this.editor.setMarkdown(markdown, true)
    }
    this.#name = state.name
    this.#kind = state.kind
    this.#rawContent = state.rawContent
    this.#baseline = state.baseline
    this.#dirty = this.dirty
    this.#emit()
  }

  /** 载入一个已读取的文件 */
  open(doc: OpenedDocument): void {
    const kind: EditableKind = doc.kind === 'text' ? 'text' : 'markdown'
    this.#path = doc.path
    this.#detached = undefined
    this.#pendingImages = undefined
    this.editor.setMode(kind)
    this.editor.setMarkdown(doc.content, true)
    this.#kind = kind
    this.#name = doc.name
    this.#rawContent = doc.content
    this.#baseline = this.currentContent
    this.#dirty = false
    this.#emit()
  }

  /** 新建空白文档 */
  reset(template = '', kind: EditableKind = 'markdown'): void {
    this.#path = null
    this.editor.setMode(kind)
    this.editor.setMarkdown(template, true)
    this.#kind = kind
    this.#name = kind === 'text' ? UNTITLED_TEXT : UNTITLED
    this.#rawContent = template
    this.#detached = undefined
    this.#pendingImages = undefined
    this.#baseline = this.currentContent
    this.#dirty = false
    this.#emit()
  }

  /**
   * 当前文件在磁盘上被改名后,只更新路径与显示名。
   * 不重新载入内容 —— 否则未保存的改动会丢失。
   */
  renamed(newPath: string, newName: string): void {
    if (this.#path === null) return
    const nextKind = this.#kindOfName(newName)
    if (nextKind !== this.#kind && !this.dirty) {
      const content = this.#rawContent
      this.#kind = nextKind
      this.editor.setMode(nextKind)
      this.editor.setMarkdown(content, true)
      this.#baseline = this.currentContent
    }
    this.#path = newPath
    this.#name = newName
    this.#emit()
  }

  /** 保存成功后调用,刷新基准内容 */
  markSaved(
    path: string,
    name: string,
    content: string,
    kind: EditableKind = this.#kind,
    savedMarkdown = this.currentContent,
    pendingImages?: ImageOrigins
  ): void {
    // 磁盘上是发起保存时的版本，等待写入期间新增的文字仍需保存。
    const changed = this.currentContent !== savedMarkdown
    this.#path = path
    this.#name = name
    if (!changed && kind !== this.#kind) {
      this.#kind = kind
      this.editor.setMode(kind)
      this.editor.setMarkdown(content, true)
      savedMarkdown = this.currentContent
    }
    this.#rawContent = content
    this.#detached = undefined
    this.#pendingImages = pendingImages
    this.#baseline = savedMarkdown
    this.#dirty = changed
    this.#emit()
  }

  #recompute(): void {
    const dirty = this.dirty
    if (dirty === this.#dirty) return
    this.#dirty = dirty
    this.#emit()
  }

  #kindOfName(name: string): EditableKind {
    const lower = name.toLowerCase()
    if (lower.endsWith('.txt')) return 'text'
    if (/\.(md|markdown|mdown|mkd)$/.test(lower)) return 'markdown'
    return this.#kind
  }

  #snapshot(): DocumentSnapshot {
    return { path: this.#path, name: this.#name, dirty: this.#dirty }
  }

  #emit(): void {
    const snapshot = this.#snapshot()
    for (const listener of this.#listeners) listener(snapshot)
  }
}
