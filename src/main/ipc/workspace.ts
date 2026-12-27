import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import { type FileEntry, type FileKind, type WorkspaceSearchRequest, kindOf } from '@shared/ipc'
import * as store from '../store'
import { searchWorkspace } from '../workspace-search'
import { readDocumentPreview } from '../document-preview'
import { pickOnePath } from './dialogs'
import { guard } from './guard'

/**
 * 读取目录的直接子项。只保留目录与受支持的文件类型,
 * 子目录不预载内容 —— 展开时由渲染层再次调用,避免大目录一次性扫描卡顿。
 */
async function readDir(dirPath: string): Promise<FileEntry[]> {
  const dirents = await readdir(dirPath, { withFileTypes: true })
  const entries: FileEntry[] = []

  for (const dirent of dirents) {
    // 跳过隐藏项与常见的重型目录
    if (dirent.name.startsWith('.')) continue
    if (dirent.isDirectory()) {
      if (dirent.name === 'node_modules') continue
      entries.push({
        name: dirent.name,
        path: join(dirPath, dirent.name),
        isDirectory: true,
        kind: null
      })
      continue
    }
    if (!dirent.isFile()) continue

    const kind = kindOf(dirent.name)
    if (!kind) continue
    entries.push({
      name: dirent.name,
      path: join(dirPath, dirent.name),
      isDirectory: false,
      kind
    })
  }

  // 目录在前,同类按名称排序,与常见文件管理器一致
  return entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  })
}

export function registerWorkspaceIpc(): void {
  ipcMain.handle('workspace:choose-folder', async (event) => {
    const dirPath = await pickOnePath(event, { properties: ['openDirectory'] })
    if (dirPath) store.setLastWorkspace(dirPath)
    return dirPath
  })

  ipcMain.handle('workspace:read-dir', (_event, dirPath: string) => guard(() => readDir(dirPath)))
  ipcMain.handle('workspace:preview-link', (_event, source: string, href: string) => guard(async () => {
    const workspace = store.getLastWorkspace()
    const doc = await readDocumentPreview(workspace, source, href)
    if (workspace !== store.getLastWorkspace()) throw new Error('工作区已切换，请重新打开链接')
    return doc
  }))

  // 不接受渲染层传入的根目录。每个窗口最多保留一轮搜索。
  const searches = new WeakMap<Electron.WebContents, AbortController>()
  ipcMain.on('workspace:cancel-search', ({ sender }) => searches.get(sender)?.abort())
  ipcMain.handle('workspace:search', ({ sender }, request: WorkspaceSearchRequest) => guard(async () => {
    searches.get(sender)?.abort()
    const workspace = store.getLastWorkspace()
    if (!workspace) throw new Error('请先打开工作区文件夹')
    const controller = new AbortController()
    const cancel = (): void => controller.abort()
    searches.set(sender, controller)
    sender.once('destroyed', cancel)
    try {
      const result = await searchWorkspace(workspace, request, controller.signal)
      if (workspace !== store.getLastWorkspace()) throw new Error('工作区已切换，请重新搜索')
      return result
    } finally {
      sender.off('destroyed', cancel)
      if (searches.get(sender) === controller) searches.delete(sender)
    }
  }))

  ipcMain.handle('workspace:get-filter', () => store.getFileFilter())

  ipcMain.handle('workspace:set-filter', (_event, kinds: FileKind[] | null) => {
    store.setFileFilter(kinds)
  })

  ipcMain.handle('workspace:get-last', () => store.getLastWorkspace())

  ipcMain.handle('workspace:set-last', (_event, dirPath: string) => {
    store.setLastWorkspace(dirPath)
  })
}
