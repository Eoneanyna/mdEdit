import { TEXT_UNDO_DEPTH } from '@shared/history'

interface TextEdit {
  start: number
  removed: string
  inserted: string
}

export class PlainTextHistory {
  private readonly undo: TextEdit[] = []
  private readonly redo: TextEdit[] = []

  constructor(public value: string) {}

  record(next: string): void {
    const previous = this.value
    if (previous === next) return
    let start = 0
    while (previous[start] === next[start]) start++
    let end = previous.length
    let nextEnd = next.length
    while (end > start && nextEnd > start && previous[end - 1] === next[nextEnd - 1]) {
      end--
      nextEnd--
    }
    this.undo.push({ start, removed: previous.slice(start, end), inserted: next.slice(start, nextEnd) })
    if (this.undo.length > TEXT_UNDO_DEPTH) this.undo.shift()
    this.redo.length = 0
    this.value = next
  }

  move(forward: boolean): number | undefined {
    const edit = (forward ? this.redo : this.undo).pop()
    if (!edit) return
    const { start, removed, inserted } = edit
    const text = forward ? inserted : removed
    const end = start + (forward ? removed : inserted).length
    this.value = this.value.slice(0, start) + text + this.value.slice(end)
    const destination = forward ? this.undo : this.redo
    destination.push(edit)
    return start + text.length
  }
}
