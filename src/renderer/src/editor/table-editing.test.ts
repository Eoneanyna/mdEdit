import { describe, expect, it } from 'vitest'
import { redo, undo } from '@milkdown/kit/prose/history'
import { TextSelection } from '@milkdown/kit/prose/state'
import { addColumnAfter, CellSelection, TableMap } from '@milkdown/kit/prose/tables'
import type { EditorView } from '@milkdown/kit/prose/view'
import { editorViewCtx } from '@milkdown/kit/core'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { Table } from 'mdast'
import { withCrepeEditor } from '../test-utils'
import type { EditorHandle } from './editor'
import {
  alignTableColumns,
  deleteSelection,
  deleteTableSelection,
  insertTable,
  validateTableSize
} from './table-commands'
import { dismissPopup } from '../ui/popup'

const THREE_BY_FOUR = [
  '| A | B | C |',
  '| --- | --- | --- |',
  '| 1 | 2 | 3 |',
  '| 4 | 5 | 6 |',
  '| 7 | 8 | 9 |',
  ''
].join('\n')

function parseTable(markdown: string): Table | null {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown)
  for (const child of tree.children) {
    if (child.type === 'table') return child
  }
  return null
}

function tableTexts(markdown: string): string[][] {
  const table = parseTable(markdown)
  if (!table) return []
  return table.children.map((row) => row.children.map((cell) => cell.children.map((child) => ('value' in child ? child.value : '')).join('')))
}

function firstTablePos(view: EditorView): number {
  let found = -1
  view.state.doc.descendants((node, pos) => {
    if (found < 0 && node.type.name === 'table') {
      found = pos
      return false
    }
    return found < 0
  })
  return found
}

function allTablePositions(view: EditorView): number[] {
  const positions: number[] = []
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'table') positions.push(pos)
    return true
  })
  return positions
}

function viewOf(editor: EditorHandle): EditorView {
  const view = editor.getView?.() ?? editor.getEditorContext?.().get(editorViewCtx)
  if (!view) throw new Error('missing getView test seam')
  return view
}

function selectCells(
  view: EditorView,
  tablePos: number,
  anchorRow: number,
  anchorCol: number,
  headRow: number,
  headCol: number
): CellSelection {
  const table = view.state.doc.nodeAt(tablePos)
  if (!table) throw new Error('missing table')
  const map = TableMap.get(table)
  const start = tablePos + 1
  const anchor = view.state.doc.resolve(start + map.positionAt(anchorRow, anchorCol, table))
  const head = view.state.doc.resolve(start + map.positionAt(headRow, headCol, table))
  const selection = new CellSelection(anchor, head)
  view.dispatch(view.state.tr.setSelection(selection))
  return selection
}

function placeCursor(view: EditorView, tablePos: number, row: number, col: number): void {
  const table = view.state.doc.nodeAt(tablePos)
  if (!table) throw new Error('missing table')
  const map = TableMap.get(table)
  const cellPos = tablePos + 1 + map.positionAt(row, col, table)
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cellPos + 2)))
}

function cellNode(view: EditorView, tablePos: number, row: number, col: number) {
  const table = view.state.doc.nodeAt(tablePos)
  if (!table) throw new Error('missing table')
  const map = TableMap.get(table)
  const cellPos = tablePos + 1 + map.positionAt(row, col, table)
  return { pos: cellPos, node: view.state.doc.nodeAt(cellPos)! }
}

function rightClick(target: Element): void {
  target.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true }))
  target.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }))
}

function clickPopup(label: string): void {
  const items = Array.from(document.querySelectorAll<HTMLButtonElement>('.popup__item'))
  const item = items.find((button) => button.textContent?.includes(label))
  if (!item) throw new Error(`popup item not found: ${label}`)
  item.click()
}

describe('F1 表格选区删除共享命令', () => {
  it('删除多行选区只删除选中行，结果合法 GFM', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 2, 0, 3, 2)
      expect(deleteTableSelection(view, { tablePos: pos, rect: { top: 2, bottom: 4, left: 0, right: 3 }, axis: 'row' })).toBe(true)
      const texts = tableTexts(editor.getMarkdown())
      expect(texts).toEqual([
        ['A', 'B', 'C'],
        ['1', '2', '3']
      ])
    })
  })

  it('删除多列选区只删除选中列', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 0, 0, 3, 1)
      expect(deleteTableSelection(view, { tablePos: pos, rect: { top: 0, bottom: 4, left: 0, right: 2 }, axis: 'col' })).toBe(true)
      expect(tableTexts(editor.getMarkdown())).toEqual([['C'], ['3'], ['6'], ['9']])
    })
  })

  it('删除表头后下一行提升为表头并保留对齐属性', async () => {
    const source = '| A | B |\n| --- | ---: |\n| 1 | 2 |\n| 3 | 4 |\n'
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 0, 0, 0, 1)
      expect(deleteTableSelection(view, { tablePos: pos, rect: { top: 0, bottom: 1, left: 0, right: 2 }, axis: 'row' })).toBe(true)
      const table = view.state.doc.nodeAt(pos)!
      const headerRow = table.child(0)
      expect(headerRow.type.name).toBe('table_header_row')
      expect(headerRow.child(0).type.name).toBe('table_header')
      expect(headerRow.child(1).type.name).toBe('table_header')
      expect(headerRow.child(1).attrs.alignment).toBe('right')
      expect(table.childCount).toBe(2)
      expect(tableTexts(editor.getMarkdown())).toEqual([
        ['1', '2'],
        ['3', '4']
      ])
      expect(parseTable(editor.getMarkdown())?.align).toEqual([null, 'right'])
    })
  })

  it('表头提升保留行内粗体/斜体样式', async () => {
    const source = '| 标题 | 值 |\n| --- | --- |\n| **粗体** | *斜体* |\n| 3 | 4 |\n'
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 0, 0, 0, 1)
      expect(deleteTableSelection(view, { tablePos: pos, rect: { top: 0, bottom: 1, left: 0, right: 2 }, axis: 'row' })).toBe(true)
      const table = view.state.doc.nodeAt(pos)!
      const headerRow = table.child(0)
      expect(headerRow.type.name).toBe('table_header_row')
      const first = headerRow.child(0)
      const second = headerRow.child(1)
      expect(first.textContent).toBe('粗体')
      const hasMark = (cell: typeof first, name: string): boolean => {
        let found = false
        cell.descendants((node) => {
          if (node.marks.some((mark) => mark.type.name === name)) found = true
          return !found
        })
        return found
      }
      expect(hasMark(first, 'strong')).toBe(true)
      expect(second.textContent).toBe('斜体')
      expect(hasMark(second, 'emphasis')).toBe(true)
      expect(editor.getMarkdown()).toContain('**粗体**')
      expect(editor.getMarkdown()).toContain('*斜体*')
    })
  })

  it('删除表头与首行数据后，剩余第一行成为新表头', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 0, 0, 1, 2)
      expect(deleteTableSelection(view, { tablePos: pos, rect: { top: 0, bottom: 2, left: 0, right: 3 }, axis: 'row' })).toBe(true)
      expect(tableTexts(editor.getMarkdown())).toEqual([
        ['4', '5', '6'],
        ['7', '8', '9']
      ])
      expect(view.state.doc.nodeAt(pos)!.child(0).type.name).toBe('table_header_row')
    })
  })

  it('删除最后一行数据行会删除整张表，并可一次撤销/重做', async () => {
    const source = '| A | B |\n| --- | --- |\n| 1 | 2 |\n'
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 1, 0, 1, 1)
      expect(deleteTableSelection(view, { tablePos: pos, rect: { top: 1, bottom: 2, left: 0, right: 2 }, axis: 'row' })).toBe(true)
      expect(firstTablePos(view)).toBe(-1)
      expect(() => view.state.doc.check()).not.toThrow()
      undo(view.state, view.dispatch)
      expect(tableTexts(editor.getMarkdown())).toEqual([
        ['A', 'B'],
        ['1', '2']
      ])
      redo(view.state, view.dispatch)
      expect(firstTablePos(view)).toBe(-1)
    })
  })

  it('删除最后一列会删除整张表', async () => {
    const source = '| A |\n| --- |\n| 1 |\n'
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 0, 0, 1, 0)
      expect(deleteTableSelection(view, { tablePos: pos, rect: { top: 0, bottom: 2, left: 0, right: 1 }, axis: 'col' })).toBe(true)
      expect(firstTablePos(view)).toBe(-1)
    })
  })

  it('删除表头且没有剩余数据行时删除整张表', async () => {
    const source = '| A | B |\n| --- | --- |\n| 1 | 2 |\n'
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 0, 0, 0, 1)
      expect(deleteTableSelection(view, { tablePos: pos, rect: { top: 0, bottom: 1, left: 0, right: 2 }, axis: 'row' })).toBe(true)
      expect(firstTablePos(view)).toBe(-1)
    })
  })

  it('删除后焦点位于表格内邻近单元格', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 1, 0, 1, 2)
      expect(deleteTableSelection(view, { tablePos: pos, rect: { top: 1, bottom: 2, left: 0, right: 3 }, axis: 'row' })).toBe(true)
      expect(document.activeElement).toBe(view.dom)
      const $from = view.state.selection.$from
      let insideCell = false
      for (let depth = $from.depth; depth > 0; depth--) {
        const name = $from.node(depth).type.name
        if (name === 'table_cell' || name === 'table_header') insideCell = true
      }
      expect(insideCell).toBe(true)
    })
  })

  it('选区内右键保留选区并显示数量文案，点击后按选区删除', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 2, 0, 3, 2)
      const td = view.dom.querySelectorAll('tbody tr')[2]!.children[1]!
      const mouseDown = new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true })
      td.dispatchEvent(mouseDown)
      expect(mouseDown.defaultPrevented).toBe(true)
      expect(view.state.selection).toBeInstanceOf(CellSelection)
      td.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }))
      const labels = Array.from(document.querySelectorAll('.popup__item')).map((item) => item.textContent)
      expect(labels).toContain('删除选中的 2 行')
      expect(view.state.selection).toBeInstanceOf(CellSelection)
      clickPopup('删除选中的 2 行')
      dismissPopup()
      expect(tableTexts(editor.getMarkdown())).toEqual([
        ['A', 'B', 'C'],
        ['1', '2', '3']
      ])
    })
  })

  it('选区外右键只删除落点所在列', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 0, 1, 3, 1)
      const td = view.dom.querySelectorAll('tbody tr')[1]!.children[2]!
      rightClick(td)
      const labels = Array.from(document.querySelectorAll('.popup__item')).map((item) => item.textContent)
      expect(labels).toContain('删除当前列')
      expect(labels).not.toContain('删除整张表格')
      clickPopup('删除当前列')
      dismissPopup()
      expect(tableTexts(editor.getMarkdown())).toEqual([
        ['A', 'B'],
        ['1', '2'],
        ['4', '5'],
        ['7', '8']
      ])
    })
  })

  it('表格外右键不弹表格菜单', async () => {
    const source = '正文段落\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n'
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      const p = view.dom.querySelector('p')!
      rightClick(p)
      expect(document.querySelector('.popup')).toBeNull()
    })
  })

  it('Crepe 工具栏对齐与删除按钮走共享规则', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 0, 1, 3, 1)
      const colButtons = view.dom.querySelectorAll<HTMLButtonElement>('[data-role="col-drag-handle"] .button-group button')
      expect(colButtons.length).toBe(4)
      colButtons[1]!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
      expect(parseTable(editor.getMarkdown())?.align).toEqual([null, 'center', null])
      for (let row = 0; row < 4; row++) {
        expect(cellNode(view, firstTablePos(view), row, 1).node.attrs.alignment).toBe('center')
      }

      const currentPos = firstTablePos(view)
      selectCells(view, currentPos, 2, 0, 3, 2)
      const rowButton = view.dom.querySelector<HTMLButtonElement>('[data-role="row-drag-handle"] .button-group button')!
      rowButton.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
      expect(tableTexts(editor.getMarkdown())).toEqual([
        ['A', 'B', 'C'],
        ['1', '2', '3']
      ])
    })
  })
})

describe('F2 整列对齐与保真', () => {
  it('单格光标对齐整列（含表头与全部数据格），其余列不变', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      placeCursor(view, pos, 1, 1)
      expect(alignTableColumns(view, 'center')).toBe(true)
      for (let row = 0; row < 4; row++) {
        expect(cellNode(view, pos, row, 1).node.attrs.alignment).toBe('center')
      }
      expect(parseTable(editor.getMarkdown())?.align).toEqual([null, 'center', null])
      const domCells = view.dom.querySelectorAll('tbody tr')
      for (const row of Array.from(domCells)) {
        expect((row.children[1] as HTMLElement).style.textAlign).toBe('center')
      }
    })
  })

  it('多列选区逐列对齐，未选列不变', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 0, 0, 3, 1)
      expect(alignTableColumns(view, 'right')).toBe(true)
      expect(parseTable(editor.getMarkdown())?.align).toEqual(['right', 'right', null])
    })
  })

  it('单元格内文本选区对齐所在整列，不扩展到其他列', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      const cell = cellNode(view, pos, 1, 2)
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cell.pos + 2, cell.pos + 3)))
      expect(alignTableColumns(view, 'right')).toBe(true)
      expect(parseTable(editor.getMarkdown())?.align).toEqual([null, null, 'right'])
      for (let row = 0; row < 4; row++) {
        expect(cellNode(view, pos, row, 2).node.attrs.alignment).toBe('right')
      }
    })
  })

  it('左/中/右三种语义均写出合法 GFM', async () => {
    for (const alignment of ['left', 'center', 'right'] as const) {
      await withCrepeEditor(THREE_BY_FOUR, (editor) => {
        const view = viewOf(editor)
        placeCursor(view, firstTablePos(view), 2, 0)
        expect(alignTableColumns(view, alignment)).toBe(true)
        const markdown = editor.getMarkdown()
        expect(parseTable(markdown)?.align).toEqual([alignment, null, null])
        const separators = markdown
          .split('\n')[1]!
          .split('|')
          .slice(1, -1)
          .map((cell) => cell.trim())
        expect(separators[0]).toMatch(
          alignment === 'left' ? /^:\s*-+/ : alignment === 'center' ? /^:\s*-+:/ : /^-+:$/
        )
        expect(separators[1]).not.toContain(':')
        expect(separators[2]).not.toContain(':')
      })
    }
  })

  it('光标不在表格内时对齐不执行也不抛错', async () => {
    const source = '正文\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n'
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      const before = editor.getMarkdown()
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
      expect(alignTableColumns(view, 'center')).toBe(false)
      expect(editor.getMarkdown()).toBe(before)
    })
  })

  it('对齐后继续编辑与新增列：既有整列一致，新列无显式对齐', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      let pos = firstTablePos(view)
      placeCursor(view, pos, 1, 1)
      expect(alignTableColumns(view, 'center')).toBe(true)
      const cell = cellNode(view, pos, 2, 1)
      view.dispatch(view.state.tr.insertText('X', cell.pos + 2))
      for (let row = 0; row < 4; row++) {
        expect(cellNode(view, pos, row, 1).node.attrs.alignment).toBe('center')
      }
      pos = firstTablePos(view)
      placeCursor(view, pos, 1, 0)
      expect(addColumnAfter(view.state, view.dispatch)).toBe(true)
      pos = firstTablePos(view)
      const table = view.state.doc.nodeAt(pos)!
      expect(table.child(0).childCount).toBe(4)
      expect(table.child(0).child(1).attrs.alignment).toBeNull()
      expect(table.child(1).child(1).attrs.alignment).toBeNull()
      for (let row = 0; row < 4; row++) {
        expect(cellNode(view, pos, row, 2).node.attrs.alignment).toBe('center')
      }
      expect(parseTable(editor.getMarkdown())?.align).toEqual([null, null, 'center', null])
    })
  })

  it('只改第一个表格时第二个表格逐字节保留，保存幂等', async () => {
    const second = '| 名称   | 值 |\n| ------ | --- |\n| 甲     | 1 |\n'
    const first = '| A | B |\n| --- | --- |\n| 1 | 2 |\n'
    const source = `${first}\n${second}`
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      placeCursor(view, firstTablePos(view), 1, 1)
      expect(alignTableColumns(view, 'center')).toBe(true)
      const out = editor.getMarkdown()
      expect(out.endsWith(second)).toBe(true)
      expect(parseTable(out)?.align).toEqual([null, 'center'])
      editor.setMarkdown(out)
      expect(editor.getMarkdown()).toBe(out)
    })
  })

  it('不编辑直接保存时非规范表格逐字节不变', async () => {
    const source = '| A   | B |\n| :-- | --- |\n| 1 | 2 |\n'
    await withCrepeEditor(source, (editor) => {
      expect(editor.getMarkdown()).toBe(source)
    })
  })
})

describe('F3 插入表格共享规则', () => {
  it('尺寸校验覆盖默认/最小/最大与非法输入', () => {
    expect(validateTableSize('3', '3')).toEqual({ ok: true, cols: 3, rows: 3 })
    expect(validateTableSize('1', '2')).toEqual({ ok: true, cols: 1, rows: 2 })
    expect(validateTableSize('10', '10')).toEqual({ ok: true, cols: 10, rows: 10 })
    for (const [cols, rows] of [
      ['0', '3'],
      ['3', '1'],
      ['11', '3'],
      ['3', '11'],
      ['-1', '3'],
      ['2.5', '3'],
      ['abc', '3'],
      ['3', '']
    ]) {
      const result = validateTableSize(cols!, rows!)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0)
    }
  })

  it('默认插入 3 列 × 3 行，无显式对齐，一次撤销移除整表', async () => {
    await withCrepeEditor('段落\n', (editor) => {
      const view = viewOf(editor)
      const before = editor.getMarkdown()
      const result = insertTable(view, 3, 3)
      expect(result.ok).toBe(true)
      const markdown = editor.getMarkdown()
      const table = parseTable(markdown)
      expect(table?.children.length).toBe(3)
      expect(table?.children[0]?.children.length).toBe(3)
      expect(table?.align).toEqual([null, null, null])
      // remark-stringify 对空单元格表格输出短横线 `| - | - | - |`，关键是分隔行合法且无显式对齐冒号
      const separator = markdown.split('\n')[1]!
      expect(separator).toMatch(/^\|\s*-+\s*\|\s*-+\s*\|\s*-+\s*\|$/)
      expect(separator).not.toContain(':')
      expect(markdown).not.toContain(':---')
      expect(() => view.state.doc.check()).not.toThrow()
      undo(view.state, view.dispatch)
      expect(editor.getMarkdown()).toBe(before)
      redo(view.state, view.dispatch)
      expect(parseTable(editor.getMarkdown())?.children.length).toBe(3)
    })
  })

  it('自定义 5 列 × 2 行插入 1 表头 + 1 数据行', async () => {
    await withCrepeEditor('', (editor) => {
      const view = viewOf(editor)
      expect(insertTable(view, 5, 2).ok).toBe(true)
      const table = parseTable(editor.getMarkdown())
      expect(table?.children.length).toBe(2)
      expect(table?.children[0]?.children.length).toBe(5)
    })
  })

  it('光标在已有表格内时在当前表之后插入新表，不嵌套', async () => {
    await withCrepeEditor(THREE_BY_FOUR, (editor) => {
      const view = viewOf(editor)
      const firstPos = firstTablePos(view)
      placeCursor(view, firstPos, 1, 1)
      expect(insertTable(view, 2, 2).ok).toBe(true)
      const positions = allTablePositions(view)
      expect(positions.length).toBe(2)
      expect(positions[1]).toBeGreaterThan(firstPos)
      const first = view.state.doc.nodeAt(firstPos)!
      expect(first.childCount).toBe(4)
      expect(first.child(1).child(1).textContent).toBe('2')
      const second = view.state.doc.nodeAt(positions[1])!
      expect(second.childCount).toBe(2)
      expect(second.child(0).childCount).toBe(2)
      expect(second.type.name).toBe('table')
      const $from = view.state.selection.$from
      let tableDepth = -1
      for (let depth = $from.depth; depth > 0; depth--) {
        if ($from.node(depth).type.name === 'table') {
          tableDepth = depth
          break
        }
      }
      expect(tableDepth).toBeGreaterThan(0)
      expect($from.before(tableDepth)).toBe(positions[1])
    })
  })

  it('常规选区被表格替换，一次撤销恢复原文字', async () => {
    const source = '前缀 选中文字 后缀\n'
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      const text = view.state.doc.textContent
      const from = text.indexOf('选中文字') + 1
      const to = from + '选中文字'.length
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)))
      expect(insertTable(view, 2, 2).ok).toBe(true)
      expect(editor.getMarkdown()).not.toContain('选中文字')
      expect(allTablePositions(view).length).toBe(1)
      undo(view.state, view.dispatch)
      expect(editor.getMarkdown()).toBe(source)
    })
  })

  it('代码块内不产生非法结构并返回可读原因', async () => {
    const source = '```\ncode\n```\n'
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      const before = editor.getMarkdown()
      let codePos = -1
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === 'code_block') codePos = pos
        return codePos < 0
      })
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, codePos + 2)))
      const result = insertTable(view, 3, 3)
      expect(result.ok).toBe(false)
      expect(result.reason?.length).toBeGreaterThan(0)
      expect(editor.getMarkdown()).toBe(before)
    })
  })

  it('引用内按 schema 允许位置插入，文档保持合法', async () => {
    const source = '> 引用文字\n'
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
      const result = insertTable(view, 2, 2)
      expect(result.ok).toBe(true)
      expect(() => view.state.doc.check()).not.toThrow()
      expect(allTablePositions(view).length).toBe(1)
    })
  })
})

describe('deleteSelection 共享入口', () => {
  it('对整列选区执行删除整表', async () => {
    const source = '| A | B |\n| --- | --- |\n| 1 | 2 |\n'
    await withCrepeEditor(source, (editor) => {
      const view = viewOf(editor)
      const pos = firstTablePos(view)
      selectCells(view, pos, 0, 0, 1, 1)
      expect(deleteSelection(view)).toBe(true)
      expect(firstTablePos(view)).toBe(-1)
    })
  })
})
