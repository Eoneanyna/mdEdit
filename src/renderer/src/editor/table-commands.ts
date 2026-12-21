/**
 * 共享表格事务层：右键菜单、Crepe 工具栏与原生「编辑 → 表格」菜单共用同一套规则。
 * 每个用户动作只产生一个 ProseMirror transaction，一次撤销即可完整恢复。
 */
import type { Node as ProseMirrorNode, Schema } from '@milkdown/kit/prose/model'
import { Selection, TextSelection } from '@milkdown/kit/prose/state'
import {
  CellSelection,
  TableMap,
  cellAround,
  deleteTable,
  isInTable,
  selectedRect
} from '@milkdown/kit/prose/tables'
import type { EditorView } from '@milkdown/kit/prose/view'
import { closeHistory } from '@milkdown/kit/prose/history'

export type TableAlignment = 'left' | 'center' | 'right'

export interface TableRect {
  top: number
  bottom: number
  left: number
  right: number
}

export interface TableSelectionTarget {
  tablePos: number
  rect: TableRect
  axis: 'row' | 'col' | 'all'
}

export interface TableSizeOk {
  ok: true
  cols: number
  rows: number
}

export interface TableSizeError {
  ok: false
  error: string
}

export type TableSizeResult = TableSizeOk | TableSizeError

export interface InsertTableResult {
  ok: boolean
  reason?: string
}

export const MIN_TABLE_COLS = 1
export const MAX_TABLE_COLS = 10
export const MIN_TABLE_ROWS = 2
export const MAX_TABLE_ROWS = 10
export const DEFAULT_TABLE_COLS = 3
export const DEFAULT_TABLE_ROWS = 3

function isTableCell(node: ProseMirrorNode | null | undefined): boolean {
  const role = node?.type.spec.tableRole
  return role === 'cell' || role === 'header_cell'
}

/** 解析当前选区/光标所在的表格与矩形范围；不在表格内返回 null */
export function resolveTableTarget(view: EditorView): TableSelectionTarget | null {
  const { state } = view
  const { selection } = state
  if (!isInTable(state)) return null
  let rect: TableRect
  let tablePos: number
  if (selection instanceof CellSelection) {
    const table = selection.$anchorCell.node(-1)
    tablePos = selection.$anchorCell.start(-1) - 1
    const map = TableMap.get(table)
    rect = map.rectBetween(
      selection.$anchorCell.pos - selection.$anchorCell.start(-1),
      selection.$headCell.pos - selection.$headCell.start(-1)
    )
  } else {
    const $cell = cellAround(selection.$from)
    if (!$cell) return null
    const table = $cell.node(-1)
    tablePos = $cell.start(-1) - 1
    const map = TableMap.get(table)
    const cellRect = map.findCell($cell.pos - $cell.start(-1))
    rect = { top: cellRect.top, bottom: cellRect.bottom, left: cellRect.left, right: cellRect.right }
  }
  const tableNode = state.doc.nodeAt(tablePos)
  if (!tableNode) return null
  const map = TableMap.get(tableNode)
  const fullRows = rect.top === 0 && rect.bottom >= map.height
  const fullCols = rect.left === 0 && rect.right >= map.width
  const axis: 'row' | 'col' | 'all' =
    fullRows && fullCols
      ? 'all'
      : selection instanceof CellSelection
        ? selection.isRowSelection()
          ? 'row'
          : selection.isColSelection()
            ? 'col'
            : 'row'
        : 'row'
  return { tablePos, rect, axis }
}

function cellPositionsInRect(
  table: ProseMirrorNode,
  rect: TableRect
): Array<{ pos: number; row: number; col: number; node: ProseMirrorNode }> {
  const map = TableMap.get(table)
  const result: Array<{ pos: number; row: number; col: number; node: ProseMirrorNode }> = []
  const seen = new Set<number>()
  for (let row = rect.top; row < rect.bottom; row++) {
    for (let col = rect.left; col < rect.right; col++) {
      const rel = map.map[row * map.width + col]
      if (rel == null || seen.has(rel)) continue
      seen.add(rel)
      const node = table.nodeAt(rel)
      if (node) result.push({ pos: rel, row, col, node })
    }
  }
  return result
}

function buildTable(schema: Schema, cols: number, rows: number): ProseMirrorNode | null {
  const tableType = schema.nodes.table
  const headerRowType = schema.nodes.table_header_row
  const rowType = schema.nodes.table_row
  const headerType = schema.nodes.table_header
  const cellType = schema.nodes.table_cell
  if (!tableType || !headerRowType || !rowType || !headerType || !cellType) return null
  const headerCells = Array.from({ length: cols }, () => headerType.createAndFill({ alignment: null })).filter(
    (cell): cell is ProseMirrorNode => cell !== null
  )
  if (headerCells.length !== cols) return null
  const makeBodyRow = (): ProseMirrorNode | null => {
    const cells = Array.from({ length: cols }, () => cellType.createAndFill({ alignment: null })).filter(
      (cell): cell is ProseMirrorNode => cell !== null
    )
    return cells.length === cols ? rowType.create(null, cells) : null
  }
  const children = [headerRowType.create(null, headerCells)]
  for (let i = 1; i < rows; i++) {
    const row = makeBodyRow()
    if (!row) return null
    children.push(row)
  }
  return tableType.create(null, children)
}

function placeCursorInFirstCell(tr: Parameters<EditorView['dispatch']>[0], tablePos: number): void {
  const table = tr.doc.nodeAt(tablePos)
  if (!table) return
  const map = TableMap.get(table)
  const firstCellRel = map.map[0]
  if (firstCellRel == null) return
  const inside = tablePos + 1 + firstCellRel + 2
  const safe = Math.min(inside, tr.doc.content.size)
  tr.setSelection(TextSelection.create(tr.doc, safe))
}

function selectNearbyAfterDelete(tr: Parameters<EditorView['dispatch']>[0], tablePos: number, tableSize: number): void {
  const $pos = tr.doc.resolve(Math.min(tablePos, tr.doc.content.size))
  const near = Selection.findFrom($pos, 1, true) ?? Selection.findFrom($pos, -1, true)
  if (near) {
    tr.setSelection(near)
  } else {
    const safe = Math.max(0, Math.min(tablePos, tr.doc.content.size))
    tr.setSelection(TextSelection.near(tr.doc.resolve(safe)))
  }
  void tableSize
}

export interface DeleteTableSelectionOptions {
  /** 为 true 时跳过 focus 调用（由调用方在合适时机恢复焦点） */
  skipFocus?: boolean
}

/**
 * 删除表格选区：多行、多列、整表、表头提升与整表删除边界都收敛到单事务。
 */
export function deleteTableSelection(
  view: EditorView,
  target: TableSelectionTarget,
  options: DeleteTableSelectionOptions = {}
): boolean {
  if (!view.editable) return false
  const { state } = view
  const table = state.doc.nodeAt(target.tablePos)
  if (!table || table.type.name !== 'table') return false
  const map = TableMap.get(table)
  const { rect } = target
  const clamped: TableRect = {
    top: Math.max(0, Math.min(rect.top, map.height - 1)),
    bottom: Math.max(1, Math.min(rect.bottom, map.height)),
    left: Math.max(0, Math.min(rect.left, map.width - 1)),
    right: Math.max(1, Math.min(rect.right, map.width))
  }
  if (clamped.bottom <= clamped.top || clamped.right <= clamped.left) return false

  const fullRows = clamped.top === 0 && clamped.bottom >= map.height
  const fullCols = clamped.left === 0 && clamped.right >= map.width
  const deletingRows = target.axis !== 'col'
  const deletingCols = target.axis === 'col' || target.axis === 'all'
  const rowCount = clamped.bottom - clamped.top
  const colCount = clamped.right - clamped.left
  const wholeTable = (deletingRows && fullRows) || (deletingCols && fullCols)

  const tr = state.tr
  if (wholeTable) {
    tr.delete(target.tablePos, target.tablePos + table.nodeSize)
    selectNearbyAfterDelete(tr, target.tablePos, table.nodeSize)
    tr.scrollIntoView()
    view.dispatch(closeHistory(tr))
    if (!options.skipFocus) view.focus()
    return true
  }

  if (deletingCols) {
    if (rowCount === map.height && colCount === map.width) {
      tr.delete(target.tablePos, target.tablePos + table.nodeSize)
      selectNearbyAfterDelete(tr, target.tablePos, table.nodeSize)
      view.dispatch(closeHistory(tr))
      if (!options.skipFocus) view.focus()
      return true
    }
    const cols = Array.from({ length: colCount }, (_, i) => clamped.left + i)
    // 每一列都从原始文档计算位置；删除时通过 mapping 映射到最新文档，
    // 并从右到左处理，避免前面的列删除影响后面列的坐标。
    for (const col of cols.sort((a, b) => b - a)) {
      const cells = cellPositionsInRect(table, {
        top: 0,
        bottom: map.height,
        left: col,
        right: col + 1
      })
      const positions = cells
        .map((cell) => target.tablePos + 1 + cell.pos)
        .sort((a, b) => b - a)
      for (const pos of positions) {
        const mapped = tr.mapping.map(pos)
        const node = tr.doc.nodeAt(mapped)
        if (!node) continue
        tr.delete(mapped, mapped + node.nodeSize)
      }
    }
    const afterTable = tr.doc.nodeAt(target.tablePos)
    if (!afterTable || afterTable.type.name !== 'table') {
      selectNearbyAfterDelete(tr, target.tablePos, table.nodeSize)
    } else {
      const newMap = TableMap.get(afterTable)
      const row = Math.min(clamped.top, newMap.height - 1)
      const col = Math.min(clamped.left, newMap.width - 1)
      const rel = newMap.map[row * newMap.width + col]
      if (rel != null) {
        const cellPos = target.tablePos + 1 + rel + 2
        tr.setSelection(TextSelection.create(tr.doc, Math.min(cellPos, tr.doc.content.size)))
      }
    }
    tr.scrollIntoView()
    view.dispatch(closeHistory(tr))
    if (!options.skipFocus) view.focus()
    return true
  }

  // 删除行
  const deletingHeader = clamped.top === 0
  const remainingRows = map.height - rowCount
  // 删除后必须仍满足 table_header_row table_row+（至少 1 个表头 + 1 个数据行）；
  // 否则按 F1.4/D3 删除整张表。
  if (remainingRows < 2) {
    tr.delete(target.tablePos, target.tablePos + table.nodeSize)
    selectNearbyAfterDelete(tr, target.tablePos, table.nodeSize)
    tr.scrollIntoView()
    view.dispatch(closeHistory(tr))
    if (!options.skipFocus) view.focus()
    return true
  }

  // 收集保留的行节点（删除范围之外）
  const keptRows: ProseMirrorNode[] = []
  for (let i = 0; i < map.height; i++) {
    if (i >= clamped.top && i < clamped.bottom) continue
    keptRows.push(table.child(i))
  }
  if (deletingHeader && keptRows.length > 0) {
    const schema = state.schema
    const headerRowType = schema.nodes.table_header_row
    const headerType = schema.nodes.table_header
    const promoted = keptRows[0]!
    const cells: ProseMirrorNode[] = []
    for (let i = 0; i < promoted.childCount; i++) {
      const cell = promoted.child(i)
      cells.push(headerType.create({ ...cell.attrs, alignment: cell.attrs.alignment }, cell.content, cell.marks))
    }
    keptRows[0] = headerRowType.create({ ...promoted.attrs }, cells, promoted.marks)
  }
  const tableType = table.type
  const newTable = tableType.create(table.attrs, keptRows)
  tr.replaceWith(target.tablePos, target.tablePos + table.nodeSize, newTable)
  const cursorRow = Math.min(clamped.top, keptRows.length - 1)
  const cursorCol = Math.min(clamped.left, Math.max(0, (keptRows[cursorRow]?.childCount ?? 1) - 1))
  const map2 = TableMap.get(newTable)
  const rel = map2.map[cursorRow * map2.width + cursorCol]
  if (rel != null) {
    const cellPos = target.tablePos + 1 + rel + 2
    tr.setSelection(TextSelection.create(tr.doc, Math.min(cellPos, tr.doc.content.size)))
  }
  tr.scrollIntoView()
  view.dispatch(closeHistory(tr))
  if (!options.skipFocus) view.focus()
  return true
}

/** 根据当前选区（CellSelection / 光标 / 单元格内文本选区）执行删除 */
export function deleteSelection(view: EditorView): boolean {
  const target = resolveTableTarget(view)
  if (!target) return false
  return deleteTableSelection(view, target)
}

/**
 * 整列对齐（方案 A）：CellSelection 覆盖的每一列，或单格/文本光标所在列，
 * 在单个事务里把表头行与全部数据行的 alignment 写齐。
 */
export function alignTableColumns(view: EditorView, alignment: TableAlignment): boolean {
  if (!view.editable) return false
  const { state } = view
  if (!isInTable(state)) return false
  const target = resolveTableTarget(view)
  if (!target) return false
  const table = state.doc.nodeAt(target.tablePos)
  if (!table || table.type.name !== 'table') return false
  const map = TableMap.get(table)
  const left = Math.max(0, Math.min(target.rect.left, map.width - 1))
  const right = Math.max(left + 1, Math.min(target.rect.right, map.width))
  const cells = cellPositionsInRect(table, { top: 0, bottom: map.height, left, right })
  const tr = state.tr
  let changed = false
  for (const cell of cells) {
    const pos = target.tablePos + 1 + cell.pos
    const current = tr.doc.nodeAt(pos)
    if (!current) continue
    if (current.attrs.alignment === alignment) continue
    tr.setNodeMarkup(pos, undefined, { ...current.attrs, alignment })
    changed = true
  }
  if (!changed) return false
  view.dispatch(closeHistory(tr))
  return true
}

export function validateTableSize(colsRaw: string | number, rowsRaw: string | number): TableSizeResult {
  const parse = (value: string | number): number | null => {
    const text = String(value).trim()
    if (!/^-?\d+$/.test(text)) return null
    const num = Number(text)
    if (!Number.isInteger(num)) return null
    return num
  }
  const cols = parse(colsRaw)
  const rows = parse(rowsRaw)
  if (cols === null || rows === null) {
    return { ok: false, error: '请输入整数行列数' }
  }
  if (cols < MIN_TABLE_COLS || cols > MAX_TABLE_COLS) {
    return { ok: false, error: `列数需在 ${MIN_TABLE_COLS}–${MAX_TABLE_COLS} 之间` }
  }
  if (rows < MIN_TABLE_ROWS || rows > MAX_TABLE_ROWS) {
    return { ok: false, error: `行数需在 ${MIN_TABLE_ROWS}–${MAX_TABLE_ROWS} 之间（含表头）` }
  }
  return { ok: true, cols, rows }
}

/**
 * 插入表格：默认无显式对齐（alignment: null），单事务插入并可一次撤销。
 * 光标在已有表格内时，在所属表格之后插入新的块级表格（不嵌套）。
 */
export function insertTable(view: EditorView, cols: number, rows: number): InsertTableResult {
  if (!view.editable) return { ok: false, reason: '当前编辑器不可编辑' }
  const checked = validateTableSize(cols, rows)
  if (!checked.ok) return { ok: false, reason: checked.error }
  const { state } = view
  const schema = state.schema
  const table = buildTable(schema, checked.cols, checked.rows)
  if (!table) return { ok: false, reason: '当前文档不支持插入表格' }

  const tr = state.tr
  let insertedAt = -1
  if (isInTable(state)) {
    const target = resolveTableTarget(view)
    const tableNode = target ? state.doc.nodeAt(target.tablePos) : null
    if (target && tableNode && tableNode.type.name === 'table') {
      const insertPos = target.tablePos + tableNode.nodeSize
      tr.insert(insertPos, table)
      insertedAt = insertPos
    }
  }

  if (insertedAt < 0) {
    const { selection } = state
    const { $from, $to } = selection
    // 文本块内（代码块等不允许块级内容的节点）不产生非法结构，直接给出可读原因
    const ancestorNames: string[] = []
    for (let depth = $from.depth; depth > 0; depth--) ancestorNames.push($from.node(depth).type.name)
    if (ancestorNames.includes('code_block') || ancestorNames.includes('math_block')) {
      return { ok: false, reason: '代码块内不支持插入表格' }
    }

    if (selection instanceof TextSelection && selection.empty && $from.parent.isTextblock) {
      if ($from.parent.content.size === 0) {
        // 空段落：整块替换为表格，避免留下多余空段落
        const start = $from.before($from.depth)
        const end = $from.after($from.depth)
        const $start = state.doc.resolve(start)
        if ($start.parent.canReplaceWith($start.index(), $start.index() + 1, table.type)) {
          tr.replaceWith(start, end, table)
          insertedAt = start
        }
      } else {
        // 非空段落的光标位置：在光标处拆分为表格前后的文本块
        try {
          tr.replaceRangeWith(selection.from, selection.from, table)
        } catch {
          return { ok: false, reason: '当前位置不支持插入表格' }
        }
      }
    } else {
      // 有选区或光标不在文本块内：直接用表格替换当前选区范围
      try {
        tr.replaceRangeWith(selection.from, selection.to, table)
      } catch {
        return { ok: false, reason: '当前位置不支持插入表格' }
      }
    }
  }

  if (insertedAt < 0) {
    if (!tr.docChanged) return { ok: false, reason: '当前位置不支持插入表格' }
    // replaceRangeWith 可能把插入点移动到段落前后（insertPoint），
    // 以原光标映射后的位置为锚，找距离最近的新表格
    const anchor = tr.mapping.map(state.selection.from)
    let bestDist = Number.POSITIVE_INFINITY
    let bestPos = -1
    tr.doc.descendants((node, pos) => {
      if (node.type.name !== 'table') return true
      const dist = anchor < pos ? pos - anchor : anchor > pos + node.nodeSize ? anchor - (pos + node.nodeSize) : 0
      if (dist < bestDist) {
        bestDist = dist
        bestPos = pos
      }
      return true
    })
    insertedAt = bestPos
  }
  if (insertedAt < 0) return { ok: false, reason: '当前位置不支持插入表格' }
  const newTablePos = insertedAt
  const inserted = tr.doc.nodeAt(newTablePos)
  if (!inserted || inserted.type.name !== 'table') {
    return { ok: false, reason: '当前位置不支持插入表格' }
  }
  placeCursorInFirstCell(tr, newTablePos)
  tr.scrollIntoView()
  view.dispatch(closeHistory(tr))
  view.focus()
  return { ok: true }
}
