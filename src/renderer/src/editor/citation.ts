import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import type { Nodes } from 'mdast'
import type { AiSource } from '@shared/ipc'
import type { EditorView } from '@milkdown/kit/prose/view'
import { TextSelection } from '@milkdown/kit/prose/state'

const parser = unified().use(remarkParse).use(remarkGfm)
const compact = (text: string): string => text.replace(/\s/g, '')

function plain(markdown: string): string {
  function text(node: Nodes): string {
    if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') return node.value
    return 'children' in node ? node.children.map(child => text(child)).join('') : ''
  }
  return text(parser.parse(markdown))
}

export async function documentHash(markdown: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(markdown))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export type CitationMatch = 'exact' | 'partial' | 'missing'

/** 将 Markdown 引用映射到 ProseMirror 文本位置，跨强调/链接等样式边界定位。 */
export function revealCitation(
  view: EditorView, markdown: string, source: AiSource, lineContext?: string
): CitationMatch {
  const doc = view.state.doc
  const choose = (from: number, to: number): void => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, from, to)).scrollIntoView())
    view.focus()
  }
  if (source.contextKind === 'selection' && Number.isInteger(source.selectionFrom) && Number.isInteger(source.selectionTo)) {
    const from = source.selectionFrom!, to = source.selectionTo!
    if (from >= 1 && to > from && to < doc.content.size && compact(doc.textBetween(from, to, '\n')) === compact(source.snippet)) {
      choose(from, to)
      return 'exact'
    }
  }
  let rendered = ''
  const positions: number[] = []
  doc.descendants((node, position) => {
    if (!node.isText || !node.text) return
    for (let i = 0; i < node.text.length; i++) {
      if (/\s/.test(node.text[i])) continue
      rendered += node.text[i]
      positions.push(position + i)
    }
  })
  let expected = source.startLine ? compact(plain(markdown.split('\n').slice(0, source.startLine - 1).join('\n'))).length : 0
  if (source.heading) {
    const title = compact(plain(source.heading.split(' > ').at(-1)!))
    const headings: number[] = []
    doc.descendants((node, pos) => {
      if (node.type.name === 'heading' && compact(node.textContent) === title) {
        const index = positions.findIndex(position => position >= pos)
        if (index >= 0) headings.push(index)
      }
    })
    if (headings.length) expected = headings.sort((a, b) => Math.abs(a - expected) - Math.abs(b - expected))[0]
  }
  function find(quote: string, offset = 0, length = quote.length): boolean {
    if (!quote) return false
    let best = -1
    let cursor = rendered.indexOf(quote)
    while (cursor >= 0) {
      if (best < 0 || Math.abs(cursor - expected) < Math.abs(best - expected)) best = cursor
      if (cursor >= expected) break
      cursor = rendered.indexOf(quote, cursor + 1)
    }
    if (best < 0) return false
    choose(positions[best + offset], positions[best + offset + length - 1] + 1)
    return true
  }
  const quote = compact(source.contextKind === 'selection' ? source.snippet : plain(source.snippet))
  // 搜索词可能在上一行末尾也出现。先确定命中行，再只选中该行里的检索词。
  if (lineContext && quote) {
    const context = compact(plain(lineContext))
    const offset = context.indexOf(quote)
    if (offset >= 0 && find(context, offset, quote.length)) return 'exact'
  }
  if (find(quote)) return 'exact'
  // 内容已变化时只定位仍匹配的长句，并向用户明确报告部分匹配。
  const lines = source.snippet.split('\n').map(line => compact(plain(line))).filter(line => line.length >= 8).sort((a, b) => b.length - a.length)
  for (const line of lines.slice(0, 20)) if (find(line)) return 'partial'
  return 'missing'
}
