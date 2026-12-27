import { closeHistory } from '@milkdown/kit/prose/history'
import { Fragment, type Mark, type Node as ProseNode } from '@milkdown/kit/prose/model'
import { AllSelection, TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { checkParagraphs, MAX_REWRITE_LENGTH } from '@shared/rewrite'
import { inlineDiff } from '../ui/text-diff'
import { PROGRAMMATIC_SELECTION } from './format-painter'

export interface Passage {
  from: number
  to: number
  text: string
}

export interface RewriteSnapshot {
  from: number
  to: number
  revision: number
  passages: Passage[]
}

export interface RewriteEditor {
  capture: (bounds?: Pick<RewriteSnapshot, 'from' | 'to'>) => RewriteSnapshot
  current: (snapshot: RewriteSnapshot) => boolean
  apply: (snapshot: RewriteSnapshot, choices: Array<string | null>) => void
}

function trim(passages: Passage[]): Passage[] {
  const result: Passage[] = []
  for (const { from, text } of passages) {
    const value = text.trim()
    if (!value) continue
    const start = from + text.length - text.trimStart().length
    result.push({ from: start, to: start + value.length, text: value })
  }
  checkParagraphs(result.map(p => p.text))
  return result
}

export function textPassages(text: string, from: number, to: number): Passage[] {
  if (from < 0 || to > text.length || from >= to) return trim([])
  return trim(Array.from(text.slice(from, to).matchAll(/[^\r\n\u2028\u2029]+/g), match => ({
    from: from + match.index!, to: from + match.index! + match[0].length, text: match[0]
  })))
}

/** 按正文范围取文字。跳过代码和非文本节点，分隔链接边界，避免把 URL 或图片地址发给模型。 */
export function markdownPassages(doc: ProseNode, from: number, to: number): Passage[] {
  if (from < 0 || to > doc.content.size || from >= to) return trim([])
  const passages: Passage[] = []
  let previousLink: Mark | undefined
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.spec.code || node.type.name === 'code_block') return false
    if (!node.isText || !node.text || node.marks.some(m => m.type.spec.code || m.type.name === 'inlineCode')) return
    const link = node.marks.find(mark => mark.type.name === 'link')
    const begin = Math.max(from, pos)
    const end = Math.min(to, pos + node.nodeSize)
    const value = node.text.slice(begin - pos, end - pos)
    const last = passages.at(-1)
    if (last?.to === begin && (link === previousLink || (link && previousLink && link.eq(previousLink)))) {
      last.text += value
      last.to = end
    } else passages.push({ from: begin, to: end, text: value })
    previousLink = link
  })
  return trim(passages)
}

export function selectedBounds(view: EditorView): { from: number; to: number } {
  const selection = view.state.selection
  if (!(selection instanceof TextSelection || selection instanceof AllSelection)) throw new Error('请用文字选区改写正文')
  return { from: selection.from, to: selection.to }
}

export function samePassages(a: RewriteSnapshot, b: RewriteSnapshot): boolean {
  return a.passages.length === b.passages.length && a.passages.every(({ from, to, text }, i) =>
    b.passages[i].from === from && b.passages[i].to === to && b.passages[i].text === text)
}

export function acceptedPassages(snapshot: RewriteSnapshot, choices: Array<string | null>): Passage[] {
  if (snapshot.passages.length !== choices.length) throw new Error('请重新比对改写结果')
  const edits = snapshot.passages.flatMap((p, i) => {
    const next = choices[i]
    return next === null || next === p.text ? [] : [{ ...p, text: next }]
  })
  if (!edits.length) throw new Error('请先接受需要应用的改写')
  checkParagraphs(edits.map(edit => edit.text), MAX_REWRITE_LENGTH * 2)
  return edits
}

/** 复用相同文字的原始节点及其标记，替换文字继承原范围内的样式。 */
function replacement(doc: ProseNode, edit: Passage): Fragment {
  const original = doc.textBetween(edit.from, edit.to)
  if (original.length !== edit.to - edit.from) throw new Error('正文结构已变化，请重新比对')
  let offset = edit.from
  let removedAt: number | undefined
  let result = Fragment.empty
  for (const part of inlineDiff(original, edit.text)) {
    if (part.kind === 'remove') {
      removedAt = offset
      offset += part.text.length
    } else if (part.kind === 'add') {
      const at = removedAt ?? Math.min(offset, edit.to - 1)
      const marks = doc.nodeAt(at)?.marks
      result = result.append(Fragment.from(doc.type.schema.text(part.text, marks)))
      removedAt = undefined
    } else {
      result = result.append(doc.slice(offset, offset + part.text.length).content)
      offset += part.text.length
      removedAt = undefined
    }
  }
  return result
}

export function applyMarkdownRewrite(view: EditorView, edits: Passage[]): void {
  // 从后向前操作，所有位置始终以同一份原文为准。撤销边界与前后的手动输入隔离。
  const { state } = view
  const tr = closeHistory(state.tr).setMeta(PROGRAMMATIC_SELECTION, true)
  for (const edit of [...edits].reverse()) {
    tr.replaceWith(edit.from, edit.to, replacement(state.doc, edit))
  }
  tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map(edits.at(-1)!.to))))
  view.dispatch(tr.scrollIntoView())
  view.dispatch(closeHistory(view.state.tr))
  view.focus()
}

export function textReplacement(text: string, edits: Passage[]): Passage {
  const from = edits[0].from
  const to = edits.at(-1)!.to
  let value = text.slice(from, to)
  for (const edit of [...edits].reverse()) {
    value = value.slice(0, edit.from - from) + edit.text + value.slice(edit.to - from)
  }
  return { from, to, text: value }
}
