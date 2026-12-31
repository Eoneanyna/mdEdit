import { documentSerializerCtx, editorStateCtx, editorViewCtx, markdownSourceKey, parserCtx, serializerCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import type { EditorState } from '@milkdown/kit/prose/state'
import { closeHistory } from '@milkdown/kit/prose/history'
import { replaceAll } from '@milkdown/kit/utils'
import { extractTableBlocks, preserveOriginalTables } from './table-preserve'

function withoutImagePlaceholders(state: EditorState, images: Set<string>, original?: ProseNode): ProseNode {
  const placeholders: Array<{ node: ProseNode; pos: number }> = []
  state.doc.descendants((node, pos) => {
    if (node.type.name !== 'image-block' && node.type.name !== 'image') return
    if (node.attrs.src) images.add(node.attrs.src)
    else placeholders.push({ node, pos })
  })
  if (!placeholders.length) return state.doc
  const existing = new Set<ProseNode>()
  original?.descendants(node => { if (!node.attrs.src && node.isAtom) existing.add(node) })
  const transaction = state.tr
  for (const { node, pos } of placeholders.reverse()) {
    if (!existing.has(node)) transaction.delete(pos, pos + node.nodeSize)
  }
  return transaction.doc
}

function textRuns(doc: ProseNode, crlf: boolean): string[] {
  const runs: string[] = []
  doc.descendants(node => {
    if (node.text) runs.push(crlf ? node.text.replace(/\r?\n/g, '\r\n') : node.text)
  })
  return runs
}

function preserveTextEdit(ctx: Ctx, source: string, before: ProseNode, after: ProseNode, crlf: boolean): string | null {
  const original = textRuns(before, crlf)
  const current = textRuns(after, crlf)
  if (original.length !== current.length) return null
  const index = original.findIndex((value, at) => value !== current[at])
  if (index < 0 || original.some((value, at) => at !== index && value !== current[at])) return null
  const text = original[index]
  const start = source.indexOf(text)
  if (start < 0 || start !== source.lastIndexOf(text)) return null
  const candidate = source.slice(0, start) + current[index] + source.slice(start + text.length)
  const serialize = ctx.get(serializerCtx)
  return serialize(ctx.get(parserCtx)(candidate)) === serialize(after) ? candidate : null
}

export function createMarkdownSession(ctx: Ctx, initial: string) {
  const view = ctx.get(editorViewCtx)
  let tables = extractTableBlocks(initial)
  let preserve = false
  let images = new Set<string>()
  let cached: { doc: ProseNode; source?: string; normalized?: string } | undefined

  function serialize(state: EditorState, sourceMode: boolean): string {
    const sources = markdownSourceKey.getState(state)
    const original = sources?.current
    const output = withoutImagePlaceholders(state, images, original?.doc)
    if (!sourceMode || !preserve || !original) {
      const normalized = ctx.get(serializerCtx)(output).replace(/\n+$/, '\n')
      return preserveOriginalTables(tables, normalized)
    }
    const { source, doc } = original
    if (output === doc) return source
    const crlf = source.includes('\r\n') && !/(^|[^\r])\n/.test(source)
    if (source.includes(']:')) {
      const edited = preserveTextEdit(ctx, source, doc, output, crlf)
      if (edited !== null) return edited
    }
    const markdown = ctx.get(documentSerializerCtx)(output, sources)
    return crlf ? markdown.replace(/\r?\n/g, '\r\n') : markdown
  }

  return {
    imageHistory: (): ReadonlySet<string> => images,
    read(sourceMode: boolean): string {
      const { state } = view
      if (cached?.doc !== state.doc) cached = { doc: state.doc }
      return cached[sourceMode ? 'source' : 'normalized'] ??= serialize(state, sourceMode)
    },
    replace(markdown: string, newDocument: boolean): void {
      if (newDocument) {
        preserve = !!markdown
        images = new Set()
      }
      tables = markdown.includes('|') ? extractTableBlocks(markdown) : []
      cached = undefined
      if (!newDocument) view.dispatch(closeHistory(view.state.tr))
      replaceAll(markdown, newDocument)(ctx)
      if (newDocument) {
        view.dispatch(view.state.tr.setMeta('addToHistory', false))
        ctx.set(editorStateCtx, view.state)
      } else view.dispatch(closeHistory(view.state.tr))
    },
    capture(): () => void {
      const snapshot = { state: view.state, tables, preserve, cached, images }
      return () => {
        tables = snapshot.tables
        preserve = snapshot.preserve
        cached = snapshot.cached
        images = snapshot.images
        ctx.set(editorStateCtx, snapshot.state)
        view.updateState(snapshot.state)
      }
    }
  }
}
