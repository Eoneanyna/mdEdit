// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const ipc = {
    on(event: string, listener: (...args: unknown[]) => void): void {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
    },
    off(event: string, listener: (...args: unknown[]) => void): void {
      listeners.get(event)?.delete(listener)
    },
    emit(event: string, ...args: unknown[]): void {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(...args)
    },
    removeAllListeners(): void {
      listeners.clear()
    }
  }
  const showMessageBox = vi.fn()
  return { ipc, showMessageBox }
})

vi.mock('electron', () => ({
  dialog: { showMessageBox: mocks.showMessageBox },
  ipcMain: {
    on: (event: string, listener: (...args: unknown[]) => void) => {
      mocks.ipc.on(event, listener)
    },
    off: (event: string, listener: (...args: unknown[]) => void) => {
      mocks.ipc.off(event, listener)
    }
  }
}))

import {
  attachCloseGuard,
  clearWindowCloseConfirmation,
  confirmWindowCanClose,
  updateDocState
} from './close-guard'

function fakeWindow(saveResult?: boolean): {
  window: BrowserWindow
  send: ReturnType<typeof vi.fn>
  fireClose: () => { preventDefault: ReturnType<typeof vi.fn> }
} {
  const send = vi.fn((channel: string, requestId: number, mode: string) => {
    if (channel === 'app:save-request' && (mode === 'check' || saveResult !== undefined)) {
      setTimeout(() => mocks.ipc.emit('app:save-result', { sender: window.webContents }, mode === 'check' || saveResult, requestId), 0)
    }
  })
  const closeHandlers: Array<(event: { preventDefault: () => void }) => void> = []
  const window = {
    webContents: { send, isCrashed: () => false },
    isDestroyed: () => false,
    on: vi.fn((event: string, handler: (payload: { preventDefault: () => void }) => void) => {
      if (event === 'close') closeHandlers.push(handler)
    }),
    close: vi.fn()
  } as unknown as BrowserWindow
  const fireClose = (): { preventDefault: ReturnType<typeof vi.fn> } => {
    const event = { preventDefault: vi.fn() }
    for (const handler of closeHandlers) handler(event)
    return event
  }
  return { window, send, fireClose }
}

afterEach(() => {
  mocks.ipc.removeAllListeners()
  mocks.showMessageBox.mockReset()
})

it('无可保改动时不弹窗直接允许继续', async () => {
  const { window } = fakeWindow()
  expect(await confirmWindowCanClose(window)).toBe(true)
  expect(mocks.showMessageBox).not.toHaveBeenCalled()
})

it('取消关闭时不保存、不标记可关闭', async () => {
  const { window, send } = fakeWindow()
  updateDocState(window, '草稿.md', true)
  mocks.showMessageBox.mockResolvedValue({ response: 2 })
  expect(await confirmWindowCanClose(window)).toBe(false)
  expect(send).toHaveBeenCalledWith('app:save-request', expect.any(Number), 'check')
  expect(send).not.toHaveBeenCalledWith('app:save-request', expect.any(Number), 'save')
  expect(send).toHaveBeenCalledWith('app:close-cancelled')
  expect(mocks.showMessageBox).toHaveBeenCalledWith(
    window,
    expect.objectContaining({
      buttons: ['保存', '不保存', '取消'],
      detail: '关闭前是否保存这些修改?'
    })
  )
})

it('不保存直接允许,并支持安装/退出场景自定义说明文案', async () => {
  const { window, send } = fakeWindow()
  updateDocState(window, '草稿.md', true)
  mocks.showMessageBox.mockResolvedValue({ response: 1 })
  expect(
    await confirmWindowCanClose(window, { detail: '安装更新前是否保存这些修改?' })
  ).toBe(true)
  expect(send).toHaveBeenCalledWith('app:save-request', expect.any(Number), 'check')
  expect(send).not.toHaveBeenCalledWith('app:save-request', expect.any(Number), 'save')
  expect(mocks.showMessageBox).toHaveBeenCalledWith(
    window,
    expect.objectContaining({ detail: '安装更新前是否保存这些修改?' })
  )
})

it('保存成功才允许继续', async () => {
  const { window, send } = fakeWindow(true)
  updateDocState(window, '草稿.md', true)
  mocks.showMessageBox.mockResolvedValue({ response: 0 })
  expect(await confirmWindowCanClose(window)).toBe(true)
  expect(send).toHaveBeenCalledWith('app:save-request', expect.any(Number), 'save')
  expect(mocks.showMessageBox).toHaveBeenCalledTimes(1)
})

it('保存失败或取消保存对话框时中止并提示', async () => {
  const { window, send } = fakeWindow(false)
  updateDocState(window, '草稿.md', true)
  mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })
  mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })
  expect(await confirmWindowCanClose(window)).toBe(false)
  expect(send).toHaveBeenCalledWith('app:save-request', expect.any(Number), 'save')
  expect(mocks.showMessageBox).toHaveBeenCalledTimes(2)
  expect(mocks.showMessageBox).toHaveBeenLastCalledWith(
    window,
    expect.objectContaining({ message: '保存未完成' })
  )
})

it('过期回执和其他窗口的成功回执不能放行当前关窗', async () => {
  const { window, send } = fakeWindow()
  updateDocState(window, '草稿.md', true)
  mocks.showMessageBox.mockResolvedValue({ response: 0 })
  const closing = confirmWindowCanClose(window)
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith('app:save-request', expect.any(Number), 'save'))
  const requestId = send.mock.calls.find(call => call[2] === 'save')?.[1]
  if (requestId === undefined) throw new Error('未收到保存请求')
  const sender = window.webContents
  mocks.ipc.emit('app:save-result', { sender }, true, requestId - 1)
  mocks.ipc.emit('app:save-result', { sender: {} }, true, requestId)
  mocks.ipc.emit('app:save-result', { sender }, false, requestId)
  expect(await closing).toBe(false)
})

it('安装流程失败后可撤销关闭确认,重新启用未保存拦截', async () => {
  const { window, fireClose } = fakeWindow()
  updateDocState(window, '草稿.md', true)
  attachCloseGuard(window)
  mocks.showMessageBox.mockResolvedValue({ response: 1 })

  const first = fireClose()
  expect(first.preventDefault).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => expect(window.close).toHaveBeenCalledTimes(1))

  const second = fireClose()
  expect(second.preventDefault).not.toHaveBeenCalled()

  clearWindowCloseConfirmation(window)
  mocks.showMessageBox.mockResolvedValue({ response: 2 })
  const third = fireClose()
  expect(third.preventDefault).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => expect(mocks.showMessageBox).toHaveBeenCalledTimes(2))
})
