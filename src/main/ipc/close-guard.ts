import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { CloseSaveMode } from '@shared/ipc'

interface DocState {
  fileName: string | null
  dirty: boolean
}

const docStates = new WeakMap<BrowserWindow, DocState>()
/** 已确认可以关闭的窗口,避免二次拦截造成死循环 */
const allowClose = new WeakSet<BrowserWindow>()
const confirming = new WeakSet<BrowserWindow>()
let nextRequest = 0

/** 渲染进程超过该时限没回应保存结果,按失败处理,不再阻塞关闭流程 */
const SAVE_TIMEOUT = 20_000

export function updateDocState(window: BrowserWindow, fileName: string | null, dirty: boolean): void {
  docStates.set(window, { fileName, dirty })
}

/** 安装/退出流程中止时撤销先前的关闭确认,恢复未保存拦截 */
export function clearWindowCloseConfirmation(window: BrowserWindow): void {
  allowClose.delete(window)
  if (!window.isDestroyed()) window.webContents.send('app:close-cancelled')
}

/** 请渲染进程执行一次保存,等待其回执 */
function requestSave(window: BrowserWindow, mode: CloseSaveMode = 'save'): Promise<boolean> {
  const requestId = ++nextRequest
  return new Promise((resolve) => {
    const finish = (saved: boolean): void => {
      clearTimeout(timer)
      ipcMain.off('app:save-result', listener)
      resolve(saved)
    }
    const listener = (event: Electron.IpcMainEvent, saved: boolean, id: number): void => {
      if (event.sender === window.webContents && id === requestId) finish(saved)
    }
    const timer = setTimeout(() => finish(false), SAVE_TIMEOUT)

    ipcMain.on('app:save-result', listener)
    window.webContents.send('app:save-request', requestId, mode)
  })
}

/**
 * 复用未保存保护流程:脏文档依次走保存/放弃/取消。
 * 返回 true 表示允许继续关闭或安装更新;取消或保存失败返回 false。
 * 选择「不保存」或保存成功后会标记窗口已确认,避免后续关闭二次拦截。
 */
export async function confirmWindowCanClose(
  window: BrowserWindow,
  options: { detail?: string } = {}
): Promise<boolean> {
  if (!docStates.has(window) || allowClose.has(window)) return true
  if (confirming.has(window)) return false
  confirming.add(window)
  try {
    if (!(await requestSave(window, 'check'))) return false
    if (!(await confirmChanges(window, options.detail))) return false
    allowClose.add(window)
    return true
  } finally {
    confirming.delete(window)
    if (!allowClose.has(window)) clearWindowCloseConfirmation(window)
  }
}

async function confirmChanges(window: BrowserWindow, detail?: string): Promise<boolean> {
  const state = docStates.get(window)
  if (!state?.dirty) return true

  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    buttons: ['保存', '不保存', '取消'],
    defaultId: 0,
    cancelId: 2,
    message: `「${state.fileName ?? '未命名'}」有未保存的修改`,
    detail: detail ?? '关闭前是否保存这些修改?'
  })

  if (response === 2) return false // 取消

  if (response === 1) return true

  const saved = await requestSave(window)
  if (!saved) {
    // 保存失败或用户在保存对话框里取消,留在原地让用户处理
    await dialog.showMessageBox(window, {
      type: 'error',
      buttons: ['好'],
      message: '保存未完成',
      detail: '文件没有保存成功,窗口保持打开。'
    })
    return false
  }
  return true
}

/**
 * 拦截带未保存改动的窗口关闭,避免内容静默丢失。
 */
export function attachCloseGuard(window: BrowserWindow): void {
  window.on('close', (event) => {
    if (allowClose.has(window)) return

    if (!docStates.has(window) || window.webContents.isCrashed()) return

    // 对话框是异步的,必须先阻止本次关闭,拿到结果后再决定
    event.preventDefault()
    void confirmWindowCanClose(window).then(confirmed => {
      if (confirmed && !window.isDestroyed()) window.close()
    })
  })
}
