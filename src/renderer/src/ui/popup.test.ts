import { afterEach, describe, expect, it, vi } from 'vitest'
import { dismissPopup, showPopup } from './popup'

afterEach(() => {
  dismissPopup()
  document.body.innerHTML = ''
})

describe('popup 关闭回调', () => {
  it('点击菜单项后触发 onClose，用于恢复编辑器焦点', () => {
    const action = vi.fn()
    const onClose = vi.fn()
    showPopup({ x: 10, y: 10 }, () => [{ label: '动作', action }], onClose)
    document.querySelector<HTMLButtonElement>('.popup__item')!.click()
    expect(action).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Esc 与外部点击触发 onClose', () => {
    const onClose = vi.fn()
    showPopup({ x: 10, y: 10 }, () => [{ label: '动作' }], onClose)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).toHaveBeenCalledTimes(1)

    const second = vi.fn()
    showPopup({ x: 10, y: 10 }, () => [{ label: '动作' }], second)
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(second).toHaveBeenCalledTimes(1)
  })
})
