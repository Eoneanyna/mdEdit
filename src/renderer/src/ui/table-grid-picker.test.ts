import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeTableGridPicker, isTableGridPickerOpen, openTableGridPicker } from './table-grid-picker'

afterEach(() => {
  closeTableGridPicker()
  document.body.innerHTML = ''
})

function open(onPick = vi.fn(), onClose = vi.fn()) {
  const handle = openTableGridPicker({ onPick, onClose })
  return { handle, onPick, onClose }
}

describe('F3 图形化表格选择器', () => {
  it('默认 3 列 × 3 行（含表头），渲染 10×10 网格并禁用 1 行', () => {
    const { handle } = open()
    expect(isTableGridPickerOpen()).toBe(true)
    expect(handle.element.querySelector('[data-role="size"]')?.textContent).toBe('3 列 × 3 行（含表头）')
    expect(handle.element.querySelectorAll('.table-picker__cell').length).toBe(100)
    expect(handle.element.querySelectorAll('.table-picker__cell.is-on').length).toBe(9)
    const firstRow = Array.from(handle.element.querySelectorAll<HTMLButtonElement>('.table-picker__cell')).filter(
      (cell) => cell.dataset.row === '1'
    )
    expect(firstRow.every((cell) => cell.disabled)).toBe(true)
    expect((handle.element.querySelector('[data-role="cols"]') as HTMLInputElement).value).toBe('3')
    expect((handle.element.querySelector('[data-role="rows"]') as HTMLInputElement).value).toBe('3')
  })

  it('悬停实时高亮并显示 m 列 × n 行，点击网格提交该尺寸', () => {
    const { handle, onPick, onClose } = open()
    const target = handle.element.querySelector<HTMLButtonElement>('.table-picker__cell[data-col="3"][data-row="4"]')!
    target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    expect(handle.element.querySelector('[data-role="size"]')?.textContent).toBe('3 列 × 4 行（含表头）')
    expect(handle.element.querySelectorAll('.table-picker__cell.is-on').length).toBe(12)
    target.click()
    expect(onPick).toHaveBeenCalledWith(3, 4)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(isTableGridPickerOpen()).toBe(false)
  })

  it('自定义输入 5 列 × 2 行并确认', () => {
    const { handle, onPick } = open()
    const cols = handle.element.querySelector<HTMLInputElement>('[data-role="cols"]')!
    const rows = handle.element.querySelector<HTMLInputElement>('[data-role="rows"]')!
    cols.value = '5'
    cols.dispatchEvent(new Event('input', { bubbles: true }))
    rows.value = '2'
    rows.dispatchEvent(new Event('input', { bubbles: true }))
    expect(handle.element.querySelector('[data-role="size"]')?.textContent).toBe('5 列 × 2 行（含表头）')
    handle.element.querySelector<HTMLButtonElement>('[data-act="confirm"]')!.click()
    expect(onPick).toHaveBeenCalledWith(5, 2)
  })

  it('非法输入阻止提交并显示可读错误，不插入', () => {
    const { handle, onPick } = open()
    const cols = handle.element.querySelector<HTMLInputElement>('[data-role="cols"]')!
    const rows = handle.element.querySelector<HTMLInputElement>('[data-role="rows"]')!
    const confirm = handle.element.querySelector<HTMLButtonElement>('[data-act="confirm"]')!
    const error = handle.element.querySelector('[data-role="error"]')!
    for (const [c, r] of [
      ['0', '3'],
      ['3', '1'],
      ['11', '3'],
      ['-1', '3'],
      ['2.5', '3'],
      ['abc', '3']
    ] as const) {
      cols.value = c
      cols.dispatchEvent(new Event('input', { bubbles: true }))
      rows.value = r
      rows.dispatchEvent(new Event('input', { bubbles: true }))
      expect(error.textContent?.length ?? 0).toBeGreaterThan(0)
      expect(confirm.disabled).toBe(true)
      confirm.click()
      cols.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    }
    expect(onPick).not.toHaveBeenCalled()
    expect(isTableGridPickerOpen()).toBe(true)
  })

  it('回车提交合法自定义输入', () => {
    const { handle, onPick } = open()
    const cols = handle.element.querySelector<HTMLInputElement>('[data-role="cols"]')!
    const rows = handle.element.querySelector<HTMLInputElement>('[data-role="rows"]')!
    cols.value = '1'
    cols.dispatchEvent(new Event('input', { bubbles: true }))
    rows.value = '2'
    rows.dispatchEvent(new Event('input', { bubbles: true }))
    cols.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(onPick).toHaveBeenCalledWith(1, 2)
  })

  it('Esc 与点击外部关闭且不触发 onPick', () => {
    const first = open()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(first.onPick).not.toHaveBeenCalled()
    expect(first.onClose).toHaveBeenCalledTimes(1)
    expect(isTableGridPickerOpen()).toBe(false)

    const second = open()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    expect(second.onPick).not.toHaveBeenCalled()
    expect(second.onClose).toHaveBeenCalledTimes(1)
    expect(isTableGridPickerOpen()).toBe(false)
  })
})
