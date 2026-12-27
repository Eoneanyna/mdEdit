import { history, undo, undoDepth } from '@milkdown/kit/prose/history'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState, type Transaction } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { expect, it } from 'vitest'
import { acceptedPassages, applyMarkdownRewrite, markdownPassages, samePassages, textPassages, textReplacement } from './rewrite'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    code_block: { content: 'text*', group: 'block', code: true },
    image: { inline: true, group: 'inline' },
    text: { group: 'inline' }
  },
  marks: { strong: {}, inlineCode: {}, link: { attrs: { href: {} } } }
})
const doc = schema.node('doc', null, [
  schema.node('paragraph', null, [
    schema.text('外部。去'), schema.text('书店', [schema.mark('strong')]), schema.text('。'),
    schema.text('链接', [schema.mark('link', { href: '私人路径' })]),
    schema.node('image'), schema.text('内联代码', [schema.mark('inlineCode')]), schema.text('尾部')
  ]),
  schema.node('code_block', null, [schema.text('保密代码')]),
  schema.node('paragraph', null, [schema.text('  另一段。  ')])
])
const sample = { from: 4, to: doc.content.size, revision: 0, passages: markdownPassages(doc, 4, doc.content.size) }

it('保留标记边界和选区内的图片、代码，不发送它们的内容', () => {
  expect(sample.passages.map(p => p.text)).toEqual(['去书店。', '链接', '尾部', '另一段。'])
  expect(JSON.stringify(sample)).not.toMatch(/私人路径|代码|外部/)
  expect(samePassages(sample, { ...sample, revision: 45 })).toBe(true)
  expect(samePassages(sample, { ...sample, passages: sample.passages.map(p => ({ ...p, from: p.from + 1 })) })).toBe(false)
})

it('多段选择在同一事务写回，不与前后键入合并，原有链接、强调和节点保持可用', () => {
  let state = EditorState.create({ doc, plugins: [history()] })
  const dispatch = (tr: Transaction) => { state = state.apply(tr) }
  const view = { get state() { return state }, dispatch, focus() {} } as unknown as EditorView
  dispatch(state.tr.insertText('！', doc.content.size - 1))
  const initial = state.doc
  const edits = acceptedPassages(sample, ['逛书店。', '导航', null, '新段落。'])
  applyMarkdownRewrite(view, edits)
  expect(state.doc.textContent).toBe('外部。逛书店。导航内联代码尾部保密代码  新段落。  ！')
  expect(state.doc.child(0).child(1).marks[0].type.name).toBe('strong')
  expect(state.doc.child(0).child(3).marks[0].attrs.href).toBe('私人路径')
  expect(state.doc.child(0).child(4).type.name).toBe('image')
  expect(undoDepth(state)).toBe(2)
  dispatch(state.tr.insertText('续'))
  expect(undoDepth(state)).toBe(3)
  undo(state, dispatch)
  undo(state, dispatch)
  expect(state.doc.eq(initial)).toBe(true)
})

it('纯文本只写入接受的范围，保留原缩进与空行，禁止空替换和不匹配的条数', () => {
  const original = '行首  甲\n\n  乙  \n丙  行尾'
  const passages = textPassages(original, 2, original.length - 2)
  const snapshot = { ...sample, passages }
  expect(passages.map(p => p.text)).toEqual(['甲', '乙', '丙'])
  const edits = acceptedPassages(snapshot, ['一', null, '三'])
  const { from, to, text } = textReplacement(original, edits)
  expect(original.slice(0, from) + text + original.slice(to)).toBe('行首  一\n\n  乙  \n三  行尾')
  expect(() => acceptedPassages(snapshot, ['', null, null])).toThrow()
  expect(() => acceptedPassages(snapshot, ['修改'])).toThrow()
  expect(() => acceptedPassages(snapshot, [null, null, null])).toThrow()
})
