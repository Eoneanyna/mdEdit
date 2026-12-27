import { readFile, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { ipcMain } from 'electron'
import { FILE_CONFLICT, type OpenedDocument, isEditableKind, kindOf } from '@shared/ipc'
import { buildAppMenu } from '../menu'
import * as store from '../store'
import { pickOnePath, showSaveDialog } from './dialogs'
import { guard } from './guard'
import { noteOwnWrite } from './watcher'
import type { HistoryScope } from '@shared/history'
import { recordVersion } from './history'

/** 供对话框使用的可编辑类型过滤器 */
const EDITABLE_FILTERS = [
  { name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd'] },
  { name: '文本文件', extensions: ['txt'] },
  { name: '所有文件', extensions: ['*'] }
]

async function openDocument(filePath: string): Promise<OpenedDocument> {
  const name = basename(filePath)
  const kind = kindOf(name)
  if (!isEditableKind(kind)) {
    throw new Error(`该类型不支持在应用内编辑:${name}`)
  }
  const content = await readFile(filePath, 'utf-8')
  store.pushRecentFile(filePath)
  // 最近打开列表变了,菜单需要跟着重建
  buildAppMenu()
  return { path: filePath, name, content, kind: kind! }
}

export function registerFileIpc(): void {
  ipcMain.handle('file:choose', (event) =>
    pickOnePath(event, { properties: ['openFile'], filters: EDITABLE_FILTERS })
  )

  ipcMain.handle('file:choose-save-path', async (event, defaultName: string) => {
    const result = await showSaveDialog(event, {
      defaultPath: defaultName,
      filters: EDITABLE_FILTERS
    })
    if (result.canceled || !result.filePath) return null
    return result.filePath
  })

  ipcMain.handle('file:read', (_event, filePath: string) => guard(() => openDocument(filePath)))

  ipcMain.handle('file:write', ({ sender }, filePath: string, content: string, expectedContent?: string, scope?: HistoryScope) =>
    guard(async () => {
      // 文件监听可能晚于自动保存。原地保存先核对打开或上次落盘时的原文。
      if (expectedContent !== undefined) {
        const disk = await readFile(filePath, 'utf-8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') throw new Error(FILE_CONFLICT)
          throw error
        })
        if (disk !== expectedContent && disk !== content) throw new Error(FILE_CONFLICT)
        if (disk !== content) recordVersion(sender, filePath, disk, scope)
      }
      // 先登记内容,避免自身的写入被文件监听当成外部改动
      noteOwnWrite(filePath, content)
      await writeFile(filePath, content, 'utf-8')
      store.pushRecentFile(filePath)
      buildAppMenu()
      return null
    })
  )
}
