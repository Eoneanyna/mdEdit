/**
 * 插入表格的图形化网格选择器（P-1 方案 B）：
 * 10×10 可悬停网格 + 自定义列/行输入（默认 3 列 × 3 行，含表头）。
 * Esc / 点击外部关闭且不改文档；确认、回车或点击网格即提交。
 */
import {
  DEFAULT_TABLE_COLS,
  DEFAULT_TABLE_ROWS,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  validateTableSize
} from '../editor/table-commands'

export interface TableGridPickerOptions {
  /** 打开时的锚点：优先贴在编辑器附近，缺省时居中 */
  anchor?: HTMLElement
  /** 点击网格或确认时回调；调用方负责插入并恢复焦点 */
  onPick: (cols: number, rows: number) => void
  /** 关闭（Esc / 取消 / 点击外部 / 提交后）时恢复焦点 */
  onClose?: () => void
}

export interface TableGridPickerHandle {
  close: () => void
  element: HTMLElement
}

let current: TableGridPickerHandle | null = null

export function isTableGridPickerOpen(): boolean {
  return current !== null
}

export function closeTableGridPicker(): void {
  current?.close()
}

export function openTableGridPicker(options: TableGridPickerOptions): TableGridPickerHandle {
  closeTableGridPicker()

  const overlay = document.createElement('div')
  overlay.className = 'table-picker-overlay'

  const panel = document.createElement('div')
  panel.className = 'table-picker'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')
  panel.setAttribute('aria-label', '插入表格')
  overlay.appendChild(panel)

  const sizeLine = document.createElement('div')
  sizeLine.className = 'table-picker__size'
  sizeLine.dataset.role = 'size'
  sizeLine.setAttribute('aria-live', 'polite')
  panel.appendChild(sizeLine)

  const grid = document.createElement('div')
  grid.className = 'table-picker__grid'
  grid.setAttribute('role', 'grid')
  grid.setAttribute('aria-label', '选择表格行列')
  panel.appendChild(grid)

  let hoverCols = DEFAULT_TABLE_COLS
  let hoverRows = DEFAULT_TABLE_ROWS

  const colsInput = document.createElement('input')
  colsInput.className = 'table-picker__input'
  colsInput.type = 'number'
  colsInput.min = '1'
  colsInput.max = String(MAX_TABLE_COLS)
  colsInput.step = '1'
  colsInput.value = String(DEFAULT_TABLE_COLS)
  colsInput.dataset.role = 'cols'
  colsInput.setAttribute('aria-label', '列数')

  const rowsInput = document.createElement('input')
  rowsInput.className = 'table-picker__input'
  rowsInput.type = 'number'
  rowsInput.min = '2'
  rowsInput.max = String(MAX_TABLE_ROWS)
  rowsInput.step = '1'
  rowsInput.value = String(DEFAULT_TABLE_ROWS)
  rowsInput.dataset.role = 'rows'
  rowsInput.setAttribute('aria-label', '行数（含表头）')

  const inputsRow = document.createElement('div')
  inputsRow.className = 'table-picker__row'
  const colsLabel = document.createElement('label')
  colsLabel.className = 'table-picker__field'
  colsLabel.append('列 ', colsInput)
  const rowsLabel = document.createElement('label')
  rowsLabel.className = 'table-picker__field'
  rowsLabel.append('行 ', rowsInput)
  inputsRow.append(colsLabel, rowsLabel)
  panel.appendChild(inputsRow)

  const errorEl = document.createElement('div')
  errorEl.className = 'table-picker__error'
  errorEl.dataset.role = 'error'
  errorEl.setAttribute('role', 'alert')
  panel.appendChild(errorEl)

  const actions = document.createElement('div')
  actions.className = 'table-picker__actions'
  const cancelButton = document.createElement('button')
  cancelButton.type = 'button'
  cancelButton.className = 'prompt__btn'
  cancelButton.dataset.act = 'cancel'
  cancelButton.textContent = '取消'
  const confirmButton = document.createElement('button')
  confirmButton.type = 'button'
  confirmButton.className = 'prompt__btn prompt__btn--primary'
  confirmButton.dataset.act = 'confirm'
  confirmButton.textContent = '插入'
  actions.append(cancelButton, confirmButton)
  panel.appendChild(actions)

  const paintGrid = (cols: number, rows: number): void => {
    for (const cell of Array.from(grid.children) as HTMLElement[]) {
      const col = Number(cell.dataset.col)
      const row = Number(cell.dataset.row)
      const on = col <= cols && row <= rows
      cell.classList.toggle('is-on', on)
      cell.setAttribute('aria-selected', String(on))
    }
    sizeLine.textContent = `${cols} 列 × ${rows} 行（含表头）`
  }

  const readInputs = (): { ok: true; cols: number; rows: number } | { ok: false; error: string } =>
    validateTableSize(colsInput.value, rowsInput.value)

  const refreshValidation = (): boolean => {
    const checked = readInputs()
    if (checked.ok) {
      errorEl.textContent = ''
      confirmButton.disabled = false
      return true
    }
    errorEl.textContent = checked.error
    confirmButton.disabled = true
    return false
  }

  const close = (): void => {
    if (current !== handle) return
    current = null
    document.removeEventListener('mousedown', onOutside, true)
    document.removeEventListener('keydown', onKeyDown, true)
    overlay.remove()
    options.onClose?.()
  }

  const submit = (cols: string | number, rows: string | number): void => {
    const checked = validateTableSize(cols, rows)
    if (!checked.ok) {
      errorEl.textContent = checked.error
      confirmButton.disabled = true
      return
    }
    close()
    options.onPick(checked.cols, checked.rows)
  }

  const onOutside = (event: MouseEvent): void => {
    if (!panel.contains(event.target as Node)) close()
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }

  for (let row = 1; row <= MAX_TABLE_ROWS; row++) {
    for (let col = 1; col <= MAX_TABLE_COLS; col++) {
      const cell = document.createElement('button')
      cell.type = 'button'
      cell.className = 'table-picker__cell'
      cell.dataset.col = String(col)
      cell.dataset.row = String(row)
      cell.setAttribute('role', 'gridcell')
      cell.setAttribute('aria-label', `${col} 列 ${row} 行（含表头）`)
      cell.tabIndex = -1
      // 最小 1 列 × 2 行（含表头）
      if (row < 2) {
        cell.disabled = true
        cell.classList.add('is-disabled')
      }
      cell.addEventListener('mouseenter', () => {
        if (row < 2) return
        hoverCols = col
        hoverRows = row
        colsInput.value = String(col)
        rowsInput.value = String(row)
        refreshValidation()
        paintGrid(col, row)
      })
      cell.addEventListener('click', () => {
        if (row < 2) return
        submit(col, row)
      })
      grid.appendChild(cell)
    }
  }

  const onInput = (): void => {
    const checked = readInputs()
    if (checked.ok) {
      hoverCols = checked.cols
      hoverRows = checked.rows
      paintGrid(checked.cols, checked.rows)
    } else {
      paintGrid(hoverCols, hoverRows)
    }
    refreshValidation()
  }
  colsInput.addEventListener('input', onInput)
  rowsInput.addEventListener('input', onInput)
  colsInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (refreshValidation()) submit(colsInput.value, rowsInput.value)
    }
  })
  rowsInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (refreshValidation()) submit(colsInput.value, rowsInput.value)
    }
  })
  cancelButton.addEventListener('click', close)
  confirmButton.addEventListener('click', () => {
    if (refreshValidation()) submit(colsInput.value, rowsInput.value)
  })
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay) close()
  })

  document.body.appendChild(overlay)
  place(panel, options.anchor)
  paintGrid(DEFAULT_TABLE_COLS, DEFAULT_TABLE_ROWS)
  refreshValidation()
  document.addEventListener('mousedown', onOutside, true)
  document.addEventListener('keydown', onKeyDown, true)

  colsInput.focus()
  colsInput.select()

  const handle: TableGridPickerHandle = { close, element: panel }
  current = handle
  return handle
}

function place(panel: HTMLElement, anchor?: HTMLElement): void {
  const margin = 12
  const rect = panel.getBoundingClientRect()
  if (!anchor) {
    panel.style.left = `${Math.max(margin, (window.innerWidth - rect.width) / 2)}px`
    panel.style.top = `${Math.max(margin, (window.innerHeight - rect.height) / 2)}px`
    return
  }
  const anchorRect = anchor.getBoundingClientRect()
  const left = Math.min(
    Math.max(margin, anchorRect.left + 48),
    Math.max(margin, window.innerWidth - rect.width - margin)
  )
  const top = Math.min(
    Math.max(margin, anchorRect.top + 32),
    Math.max(margin, window.innerHeight - rect.height - margin)
  )
  panel.style.left = `${left}px`
  panel.style.top = `${top}px`
}
