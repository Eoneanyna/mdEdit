import { readFile, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { ipcMain } from 'electron'
import { FILE_CONFLICT, type FileWriteContext, type OpenedDocument, isEditableKind, kindOf } from '@shared/ipc'
import { buildAppMenu } from '../menu'
import * as store from '../store'
import { pickOnePath, showSaveDialog } from './dialogs'
import { guard } from './guard'
import { noteOwnWrite } from './watcher'
import { recordVersion } from './history'
import { withDocumentImages } from './document-images'
import { openedPath, withWriteTarget } from './file-identity'
import { writeDocumentCopy } from './document-copy'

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

  ipcMain.handle('file:read', (_event, filePath: string) => guard(async () => openDocument(await openedPath(filePath))))

  ipcMain.handle('file:write', ({ sender }, filePath: string, content: string, expectedContent?: string, context?: FileWriteContext) =>
    guard(() => withWriteTarget(filePath, expectedContent === undefined, async () => {
      const { imageSource, scope, pendingImages, exclusive } = context && typeof context === 'object' ? context : { scope: context }
      await withDocumentImages(imageSource, filePath, content, async copying => {
        if (expectedContent !== undefined) {
          const disk = await readFile(filePath, 'utf-8').catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') throw new Error(FILE_CONFLICT)
            throw error
          })
          if (disk !== expectedContent && disk !== content) throw new Error(FILE_CONFLICT)
          if (disk !== content) recordVersion(sender, filePath, disk, scope)
        }
        noteOwnWrite(filePath, content)
        if (expectedContent === undefined || copying) {
          await writeDocumentCopy(filePath, content, exclusive)
        } else await writeFile(filePath, content, 'utf-8')
      }, pendingImages)
      store.pushRecentFile(filePath)
      buildAppMenu()
      return null
    }))
  )
}
