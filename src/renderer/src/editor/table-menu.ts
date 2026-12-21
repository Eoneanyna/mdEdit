/**
 * 表格右键菜单：插入行/列与删除选区/当前行/当前列。
 * 删除与 Crepe 工具栏、原生菜单共用 table-commands 的共享事务层。
 */
import type { Ctx } from '@milkdown/kit/ctx'
import { commandsCtx } from '@milkdown/kit/core'
import {
  addColAfterCommand,
  addColBeforeCommand,
  addRowAfterCommand,
  addRowBeforeCommand,
  selectColCommand,
  selectRowCommand
} from '@milkdown/kit/preset/gfm'
import { TextSelection } from '@milkdown/kit/prose/state'
import { CellSelection, TableMap } from '@milkdown/kit/prose/tables'
import type { EditorView } from '@milkdown/kit/prose/view'
import { DIVIDER, showPopup, type PopupItem } from '../ui/popup'
import { deleteTableSelection, type TableRect } from './table-commands'

export interface TableCellTarget {
  rowIndex: number
  colIndex: number
  /** 表格内的一个文档位置，供 selectRow/selectCol 反查所在表格 */
  pos: number
  /** 表格节点在文档中的起始位置 */
  tablePos: number
  /** 被点击单元格节点在文档中的位置 */
  cellPos: number
}

export type TableAction =
  | 'row-before'
  | 'row-after'
  | 'col-before'
  | 'col-after'
  | 'row-delete'
  | 'col-delete'

export interface TableMenuDeleteTarget {
  rect: TableRect
  axis: 'row' | 'col' | 'all'
  rowLabel: string
  colLabel: string
}

/** 从右键落点解析出单元格所在行列；不在表格内时返回 null */
export function findTableCell(view: EditorView, event: MouseEvent): TableCellTarget | null {
  const target = event.target
  if (!(target instanceof Element)) return null
  const cell = target.closest('td, th')
  if (!(cell instanceof HTMLTableCellElement)) return null
  const table = cell.closest('table')
  if (!table) return null

  // 表格可能由 NodeView 渲染在 shadow root 内，用宿主节点判断是否属于本编辑器
  const root = table.getRootNode()
  const host = root instanceof ShadowRoot ? root.host : table
  if (!view.dom.contains(host)) return null

  const row = cell.parentElement
  if (!(row instanceof HTMLTableRowElement)) return null
  const rowIndex = Array.from(table.rows).indexOf(row)
  const colIndex = Array.from(row.cells).indexOf(cell)
  if (rowIndex < 0 || colIndex < 0) return null

  // 从单元格 DOM 反查文档位置，比鼠标坐标可靠：点在单元格边缘时
  // posAtCoords 可能落到表格外，导致行列命令作用在别处甚至整篇文档。
  let cellPos: number
  try {
    cellPos = view.posAtDOM(cell, 0)
  } catch {
    return null
  }

  const $pos = view.state.doc.resolve(cellPos)
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.name === 'table') {
      const tablePos = $pos.before(depth)
      const table = $pos.node(depth)
      const map = TableMap.get(table)
      const rel = map.map[rowIndex * map.width + colIndex]
      return {
        rowIndex,
        colIndex,
        pos: $pos.start(depth) + 1,
        tablePos,
        cellPos: rel == null ? cellPos : tablePos + 1 + rel
      }
    }
  }
  return null
}

export function runTableAction(ctx: Ctx, view: EditorView, target: TableCellTarget, action: TableAction): void {
  if (!view.editable) return
  const commands = ctx.get(commandsCtx)
  const isRow = action.startsWith('row')

  if (action === 'row-delete' || action === 'col-delete') {
    const table = view.state.doc.nodeAt(target.tablePos)
    if (!table || table.type.name !== 'table') return
    const map = TableMap.get(table)
    const rel = map.map[target.rowIndex * map.width + target.colIndex]
    const cellRect = rel != null ? map.findCell(rel) : { left: target.colIndex, right: target.colIndex + 1, top: target.rowIndex, bottom: target.rowIndex + 1 }
    const rect: TableRect = action === 'row-delete'
      ? { top: cellRect.top, bottom: cellRect.bottom, left: 0, right: map.width }
      : { top: 0, bottom: map.height, left: cellRect.left, right: cellRect.right }
    deleteTableSelection(view, { tablePos: target.tablePos, rect, axis: action === 'row-delete' ? 'row' : 'col' })
    return
  }

  // 所有行列插入命令都以「先选中整行/整列」为前提
  if (isRow) commands.call(selectRowCommand.key, { pos: target.pos, index: target.rowIndex })
  else commands.call(selectColCommand.key, { pos: target.pos, index: target.colIndex })

  switch (action) {
    case 'row-before':
      commands.call(addRowBeforeCommand.key)
      break
    case 'row-after':
      commands.call(addRowAfterCommand.key)
      break
    case 'col-before':
      commands.call(addColBeforeCommand.key)
      break
    case 'col-after':
      commands.call(addColAfterCommand.key)
      break
  }

  view.focus()
}

const INSERT_ITEMS: Array<{ label: string; action: TableAction }> = [
  { label: '在上方插入行', action: 'row-before' },
  { label: '在下方插入行', action: 'row-after' },
  { label: '在左侧插入列', action: 'col-before' },
  { label: '在右侧插入列', action: 'col-after' }
]

/**
 * 解析右键时的删除目标与文案：
 * - 右键落在当前 CellSelection 矩形内：保留选区，删除范围等于选区；
 * - 落在选区外/无多格选区：目标切换为落点单元格所在行/列。
 */
export function resolveTableMenuDeleteTarget(view: EditorView, target: TableCellTarget): TableMenuDeleteTarget | null {
  const table = view.state.doc.nodeAt(target.tablePos)
  if (!table || table.type.name !== 'table') return null
  const map = TableMap.get(table)
  const rel = map.map[target.rowIndex * map.width + target.colIndex]
  if (rel == null) return null
  const clickedRect = map.findCell(rel)

  const selection = view.state.selection
  if (selection instanceof CellSelection && selection.$anchorCell.start(-1) - 1 === target.tablePos) {
    const selTable = selection.$anchorCell.node(-1)
    const selMap = TableMap.get(selTable)
    const rect = selMap.rectBetween(
      selection.$anchorCell.pos - selection.$anchorCell.start(-1),
      selection.$headCell.pos - selection.$headCell.start(-1)
    )
    const inside =
      clickedRect.left >= rect.left &&
      clickedRect.right <= rect.right &&
      clickedRect.top >= rect.top &&
      clickedRect.bottom <= rect.bottom
    if (inside) {
      const allRows = rect.top === 0 && rect.bottom >= selMap.height
      const allCols = rect.left === 0 && rect.right >= selMap.width
      const axis: 'row' | 'col' | 'all' = allRows && allCols ? 'all' : selection.isRowSelection() ? 'row' : selection.isColSelection() ? 'col' : 'row'
      const rowCount = rect.bottom - rect.top
      const colCount = rect.right - rect.left
      // 删除行：选区覆盖全部行时整表消失；删除列：选区覆盖全部列时整表消失。
      const rowLabel = allRows
        ? '删除整张表格'
        : rowCount > 1
          ? `删除选中的 ${rowCount} 行`
          : '删除当前行'
      const colLabel = allCols
        ? '删除整张表格'
        : colCount > 1
          ? `删除选中的 ${colCount} 列`
          : '删除当前列'
      return { rect, axis, rowLabel, colLabel }
    }
  }

  // 选区外或单格光标：按落点单元格所在行/列处理
  return {
    rect: { top: clickedRect.top, bottom: clickedRect.bottom, left: clickedRect.left, right: clickedRect.right },
    axis: 'row',
    rowLabel: '删除当前行',
    colLabel: '删除当前列'
  }
}

function selectClickedCell(view: EditorView, target: TableCellTarget): void {
  const { state } = view
  if (!(state.selection instanceof CellSelection)) return
  const inside = Math.min(target.cellPos + 2, state.doc.content.size)
  view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(inside))))
}

/** 在编辑器 DOM 上安装右键菜单，返回卸载函数 */
export function attachTableContextMenu(view: EditorView, getCtx: () => Ctx): () => void {
  // 捕获阶段保护：右键点击单元格时，若当前是多格 CellSelection，
  // 阻止浏览器折叠 DOM 选区以及 ProseMirror 把折叠后的选区读成 TextSelection。
  // Chromium 在右键 mousedown 默认行为中会立即折叠选区，所以必须 preventDefault。
  const onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 2) return
    const target = event.target
    if (!(target instanceof Element) || !target.closest('td, th')) return
    if (!(view.state.selection instanceof CellSelection)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  const handler = (event: MouseEvent): void => {
    const target = findTableCell(view, event)
    if (!target) return

    // 表格区域由本菜单接管，避免同时弹出系统菜单或块菜单
    event.preventDefault()
    event.stopPropagation()
    if (!view.editable) return

    const deleteTarget = resolveTableMenuDeleteTarget(view, target)
    if (!deleteTarget) return
    const hadCellSelection = view.state.selection instanceof CellSelection
    // 落点在选区外（或当前不是多格选区）：把选区切到落点单元格，避免旧选区残留
    if (hadCellSelection && deleteTarget.rowLabel === '删除当前行' && deleteTarget.colLabel === '删除当前列') {
      selectClickedCell(view, target)
    }

    const runDelete = (kind: 'row' | 'col'): void => {
      if (!view.editable) return
      const table = view.state.doc.nodeAt(target.tablePos)
      if (!table || table.type.name !== 'table') return
      const map = TableMap.get(table)
      const rect: TableRect = kind === 'row'
        ? { top: deleteTarget.rect.top, bottom: deleteTarget.rect.bottom, left: 0, right: map.width }
        : { top: 0, bottom: map.height, left: deleteTarget.rect.left, right: deleteTarget.rect.right }
      deleteTableSelection(view, { tablePos: target.tablePos, rect, axis: kind })
    }

    const items: PopupItem[] = [
      ...INSERT_ITEMS.map((item) => ({
        label: item.label,
        action: () => runTableAction(getCtx(), view, target, item.action)
      })),
      DIVIDER,
      { label: deleteTarget.rowLabel, action: () => runDelete('row') },
      { label: deleteTarget.colLabel, action: () => runDelete('col') }
    ]

    showPopup({ x: event.clientX, y: event.clientY }, () => items, () => {
      if (view.editable) view.focus()
    })
  }

  view.dom.addEventListener('mousedown', onMouseDown, true)
  view.dom.addEventListener('contextmenu', handler, true)
  return () => {
    view.dom.removeEventListener('mousedown', onMouseDown, true)
    view.dom.removeEventListener('contextmenu', handler, true)
  }
}
