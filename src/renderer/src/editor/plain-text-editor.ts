import type { EditorSearch } from './editor'
import type { CitationMatch } from './citation'
import type { AiSource } from '@shared/ipc'
import { findTextMatches, type TextMatch } from '../search/text-match'
import type { SearchSnapshot } from '../search/search-plugin'
import { PlainTextHistory } from './plain-text-history'

type Eol = '\n' | '\r\n' | '\r'

function detectEol(content: string): Eol {
  if (content.includes('\r\n')) return '\r\n'
  if (content.includes('\r')) return '\r'
  return '\n'
}

function toEditingText(content: string): string {
  return content.replace(/\r\n?/g, '\n')
}

function fromEditingText(content: string, eol: Eol): string {
  return eol === '\n' ? content : content.replace(/\n/g, eol)
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export interface PlainTextEditorOptions {
  onInput: (content: string) => void
}

export class PlainTextEditor {
  readonly element: HTMLDivElement
  readonly search: EditorSearch
  #textarea: HTMLTextAreaElement
  #backdrop: HTMLDivElement
  #eol: Eol = '\n'
  #history = new PlainTextHistory('')
  #query = ''
  #matches: TextMatch[] = []
  #index = 0
  #onInput: PlainTextEditorOptions['onInput']
  #resizeObserver: ResizeObserver | undefined

  constructor(options: PlainTextEditorOptions) {
    this.#onInput = options.onInput

    this.element = document.createElement('div')
    this.element.className = 'plain-text-editor'

    this.#backdrop = document.createElement('div')
    this.#backdrop.className = 'plain-text-editor__backdrop'
    this.#backdrop.setAttribute('aria-hidden', 'true')

    this.#textarea = document.createElement('textarea')
    this.#textarea.className = 'plain-text-editor__input'
    this.#textarea.setAttribute('aria-label', '纯文本编辑区')
    this.#textarea.spellcheck = false

    this.element.append(this.#backdrop, this.#textarea)
    this.#textarea.addEventListener('keydown', event => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      event.preventDefault()
      this.#moveHistory(key === 'y' || event.shiftKey)
    })
    this.#textarea.addEventListener('beforeinput', event => {
      if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return
      event.preventDefault()
      this.#moveHistory(event.inputType === 'historyRedo')
    })
    this.#textarea.addEventListener('input', () => {
      this.#history.record(this.#textarea.value)
      if (this.#query) this.#rebuild(this.#index)
      else this.#renderHighlights()
      this.#onInput(this.getContent())
    })
    this.#textarea.addEventListener('scroll', () => this.#syncScroll())

    if (typeof ResizeObserver !== 'undefined') {
      this.#resizeObserver = new ResizeObserver(() => this.#syncWidth())
      this.#resizeObserver.observe(this.element)
    }

    this.search = {
      setQuery: (query) => {
        this.#query = query
        this.#rebuild(0)
        this.#reveal()
        return this.#snapshot()
      },
      next: () => this.#move(1),
      prev: () => this.#move(-1),
      replaceCurrent: (replacement) => this.#replaceCurrent(replacement),
      replaceAll: (replacement) => this.#replaceAll(replacement),
      clear: () => {
        this.#query = ''
        this.#matches = []
        this.#index = 0
        this.#renderHighlights()
      }
    }
  }

  setContent(content: string): void {
    this.#eol = detectEol(content)
    this.#textarea.value = toEditingText(content)
    this.#history = new PlainTextHistory(this.#textarea.value)
    if (this.#query) this.#rebuild(0)
    else this.#renderHighlights()
    this.#syncScroll()
  }

  captureSession(): () => void {
    const history = this.#history
    const eol = this.#eol
    return () => {
      this.#history = history
      this.#eol = eol
      this.#textarea.value = history.value
      this.search.clear()
    }
  }

  #moveHistory(forward: boolean): void {
    const cursor = this.#history.move(forward)
    if (cursor === undefined) return
    this.#textarea.value = this.#history.value
    this.setCursor(cursor)
    this.#textarea.dispatchEvent(new Event('input', { bubbles: true }))
  }

  getContent(): string {
    return fromEditingText(this.#textarea.value, this.#eol)
  }

  getEditingText(): string {
    return this.#textarea.value
  }

  focus(): void {
    this.#textarea.focus()
  }

  getSelection(): { text: string; from: number; to: number } {
    const from = this.#textarea.selectionStart
    const to = this.#textarea.selectionEnd
    return { from, to, text: this.#textarea.value.slice(from, to) }
  }

  getCursor(): number {
    return this.#textarea.selectionStart
  }

  /** 通过 Chromium 的编辑命令合并为一次原生撤销，不读写系统剪贴板。 */
  applyRewrite({ from, to, text }: { from: number; to: number; text: string }): void {
    this.focus()
    this.#textarea.setSelectionRange(from, to)
    if (document.activeElement !== this.#textarea || !document.execCommand('insertText', false, text)) {
      throw new Error('无法应用改写，请重新选择正文')
    }
  }

  /** 文本框统一用 LF；同一片段多次出现时，从命中的行开始找。 */
  revealSource(source: AiSource): CitationMatch {
    const text = this.#editingText()
    const quote = toEditingText(source.snippet)
    if (!quote) return 'missing'
    let start = 0
    for (let i = 1; i < (source.startLine ?? 1); i++) {
      start = text.indexOf('\n', start) + 1
      if (start === 0) return 'missing'
    }
    const from = text.indexOf(quote, start)
    if (from < 0 || (source.startLine && text.slice(start, from).includes('\n'))) return 'missing'
    this.focus()
    this.#select(from, from + quote.length)
    return 'exact'
  }

  setCursor(pos: number): void {
    const safe = Math.max(0, Math.min(pos, this.#textarea.value.length))
    this.#textarea.setSelectionRange(safe, safe)
  }

  syncLayout(): void {
    this.#syncWidth()
    this.#syncScroll()
  }

  destroy(): void {
    this.#resizeObserver?.disconnect()
    this.element.remove()
  }

  #editingText(): string {
    return this.#textarea.value
  }

  #rebuild(rawIndex: number): void {
    this.#matches = findTextMatches(this.#editingText(), this.#query)
    this.#index =
      this.#matches.length === 0
        ? 0
        : ((rawIndex % this.#matches.length) + this.#matches.length) % this.#matches.length
    this.#renderHighlights()
  }

  #snapshot(): SearchSnapshot {
    return {
      total: this.#matches.length,
      index: this.#matches.length === 0 ? 0 : this.#index + 1
    }
  }

  #move(delta: number): SearchSnapshot {
    if (this.#matches.length === 0) return this.#snapshot()
    this.#index = ((this.#index + delta) % this.#matches.length + this.#matches.length) % this.#matches.length
    this.#renderHighlights()
    this.#reveal()
    return this.#snapshot()
  }

  #replaceCurrent(replacement: string): SearchSnapshot {
    const match = this.#matches[this.#index]
    if (!match) return this.#snapshot()
    const index = this.#index
    this.#textarea.setRangeText(replacement, match.from, match.to, 'end')
    this.#history.record(this.#textarea.value)
    this.#rebuild(index)
    this.#reveal()
    this.#onInput(this.getContent())
    return this.#snapshot()
  }

  #replaceAll(replacement: string): number {
    if (this.#matches.length === 0) return 0
    const count = this.#matches.length
    let next = this.#editingText()
    for (let i = this.#matches.length - 1; i >= 0; i--) {
      const match = this.#matches[i]!
      next = next.slice(0, match.from) + replacement + next.slice(match.to)
    }
    this.#textarea.value = next
    this.#history.record(next)
    this.#rebuild(0)
    this.#onInput(this.getContent())
    return count
  }

  #renderHighlights(): void {
    const text = this.#editingText()
    if (!this.#query || this.#matches.length === 0) {
      this.#backdrop.textContent = text
      if (text.endsWith('\n')) this.#backdrop.textContent += ' '
      return
    }

    let html = ''
    let cursor = 0
    for (let i = 0; i < this.#matches.length; i++) {
      const match = this.#matches[i]!
      html += escapeHtml(text.slice(cursor, match.from))
      const className = i === this.#index ? 'search-hit search-hit--current' : 'search-hit'
      html += `<mark class="${className}">${escapeHtml(text.slice(match.from, match.to))}</mark>`
      cursor = match.to
    }
    html += escapeHtml(text.slice(cursor))
    if (text.endsWith('\n')) html += ' '
    this.#backdrop.innerHTML = html
  }

  #reveal(): void {
    const match = this.#matches[this.#index]
    if (!match) return
    this.#select(match.from, match.to)
  }

  #select(from: number, to: number): void {
    this.#textarea.setSelectionRange(from, to)
    const line = this.#editingText().slice(0, from).split('\n').length - 1
    const lineHeight = Number.parseFloat(getComputedStyle(this.#textarea).lineHeight) || 24
    const target = line * lineHeight - this.#textarea.clientHeight / 3
    if (Number.isFinite(target)) {
      this.#textarea.scrollTop = Math.max(0, target)
    }
  }

  #syncWidth(): void {
    this.#backdrop.style.width = `${this.#textarea.clientWidth}px`
  }

  #syncScroll(): void {
    this.#backdrop.style.transform = `translate(${-this.#textarea.scrollLeft}px, ${-this.#textarea.scrollTop}px)`
  }
}
