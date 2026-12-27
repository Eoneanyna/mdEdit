/**
 * 文件树与工作区:右键菜单的新建/重命名/删除、工作区切换、类型筛选。
 * 打开文档本身交给 FileActions,这里只决定「对哪个路径做什么」。
 */

import {
  ALL_KINDS,
  type FileEntry,
  type FileKind,
  KIND_LABEL,
  KIND_SHORT
} from '@shared/ipc'
import type { FileTree } from '../sidebar/tree'
import { DIVIDER, type PopupItem, showPopup } from '../ui/popup'
import { showPrompt } from '../ui/prompt'
import { baseName, dirName } from '../utils/path'
import { el } from './dom'

export interface FileTreeActionsOptions {
  tree: FileTree
  notify: (message: string) => void
  /** 打开一个可编辑文件 */
  openPath: (filePath: string, skipConfirm?: boolean, restoreReading?: boolean) => Promise<void>
  /** 返回因删除而保留的未保存草稿数量。 */
  onDocumentDeleted: (path: string) => number
  onDocumentRenamed: (oldPath: string, newPath: string) => void
  /** 切换工作区后的通知(更新 AI 面板等) */
  onWorkspaceChanged: (dirPath: string) => void
}

export interface FileTreeActions {
  showContextMenu: (entry: FileEntry | null, point: { x: number; y: number }) => void
  setWorkspace: (dirPath: string) => Promise<void>
  openFolder: () => Promise<void>
  /** 挂好筛选按钮并恢复上次的设置 */
  mountFilter: () => Promise<void>
}

/** 文件名里不允许出现的字符,与主进程的校验保持一致 */
function validateEntryName(value: string): string | null {
  if (!value) return '名称不能为空'
  if (/[\\/:*?"<>|]/.test(value)) return '不能包含 \\ / : * ? " < > |'
  if (/[. ]$/.test(value)) return '不能以点或空格结尾'
  return null
}

export function createFileTreeActions(options: FileTreeActionsOptions): FileTreeActions {
  const { tree, notify } = options
  const workspaceEl = el('#workspace-name')

  async function createFileIn(dirPath: string): Promise<void> {
    const input = await showPrompt({
      title: '新建 Markdown 文件',
      defaultValue: '未命名.md',
      selectRange: [0, 3],
      confirmLabel: '创建',
      validate: validateEntryName
    })
    if (!input) return

    // 没写扩展名时补 .md,免得建出一个打不开的文件
    const name = input.includes('.') ? input : `${input}.md`
    const result = await window.api.createFile(dirPath, name)
    if (!result.ok) {
      notify(`新建失败:${result.error}`)
      return
    }
    await tree.refresh()
    await options.openPath(result.value)
  }

  async function createFolderIn(dirPath: string): Promise<void> {
    const name = await showPrompt({
      title: '新建文件夹',
      defaultValue: '新建文件夹',
      confirmLabel: '创建',
      validate: validateEntryName
    })
    if (!name) return

    const result = await window.api.createFolder(dirPath, name)
    if (!result.ok) {
      notify(`新建失败:${result.error}`)
      return
    }
    await tree.refresh()
    notify(`已创建 ${name}`)
  }

  async function renameEntry(entry: FileEntry): Promise<void> {
    // 预选中主干部分,扩展名通常不需要改
    const dot = entry.name.lastIndexOf('.')
    const stemEnd = entry.isDirectory || dot <= 0 ? entry.name.length : dot

    const name = await showPrompt({
      title: entry.isDirectory ? '重命名文件夹' : '重命名文件',
      defaultValue: entry.name,
      selectRange: [0, stemEnd],
      confirmLabel: '重命名',
      validate: validateEntryName
    })
    if (!name || name === entry.name) return

    const result = await window.api.renameEntry(entry.path, name)
    if (!result.ok) {
      notify(`重命名失败:${result.error}`)
      return
    }

    options.onDocumentRenamed(entry.path, result.value)
    await tree.refresh()
    notify(`已重命名为 ${baseName(result.value)}`)
  }

  async function deleteEntry(entry: FileEntry): Promise<void> {
    const label = entry.isDirectory ? '文件夹' : '文件'
    if (!window.confirm(`确定把${label}「${entry.name}」移到回收站吗?`)) return

    const result = await window.api.trashEntry(entry.path)
    if (!result.ok) {
      notify(`删除失败:${result.error}`)
      return
    }

    const retained = options.onDocumentDeleted(entry.path)
    await tree.refresh()
    notify(`已将 ${entry.name} 移到回收站` + (retained ? `，已保留 ${retained} 份本地草稿，请另存` : ''))
  }

  function showContextMenu(entry: FileEntry | null, point: { x: number; y: number }): void {
    const root = tree.rootPath
    if (!root) {
      notify('请先打开一个文件夹')
      return
    }

    // 新建的落点:空白处用根目录,目录用其自身,文件用它所在的目录
    const targetDir = !entry
      ? root
      : entry.isDirectory
        ? entry.path
        : (dirName(entry.path) ?? root)

    const items: PopupItem[] = [
      { label: '新建 Markdown 文件', action: () => void createFileIn(targetDir) },
      { label: '新建文件夹', action: () => void createFolderIn(targetDir) }
    ]

    if (entry) {
      items.push(
        DIVIDER,
        { label: '重命名…', action: () => void renameEntry(entry) },
        { label: '删除', action: () => void deleteEntry(entry) },
        DIVIDER,
        {
          label: '在文件管理器中显示',
          action: async () => {
            const result = await window.api.showInFolder(entry.path)
            if (!result.ok) notify(`打开失败:${result.error}`)
          }
        }
      )
    }

    showPopup(point, () => items)
  }

  async function setWorkspace(dirPath: string): Promise<void> {
    await tree.setRoot(dirPath)
    await window.api.setLastWorkspace(dirPath)
    workspaceEl.textContent = baseName(dirPath)
    workspaceEl.title = dirPath
    options.onWorkspaceChanged(dirPath)
  }

  async function openFolder(): Promise<void> {
    const dirPath = await window.api.chooseFolder()
    if (!dirPath) return
    await setWorkspace(dirPath)
    notify(`工作区:${dirPath}`)
  }

  async function mountFilter(): Promise<void> {
    const filterButton = el('#btn-filter')
    let fileFilter: Set<FileKind> | null = null

    // 按钮空间有限,用短标签;菜单里仍显示完整名称
    const filterLabel = (): string => {
      if (!fileFilter) return '全部'
      if (fileFilter.size === 1) return KIND_SHORT[[...fileFilter][0]!]
      return `${fileFilter.size} 类`
    }

    // 勾满或清空都等同于不过滤,统一归一化为 null,按钮回到「全部」
    const applyFilter = (next: Set<FileKind> | null, persist = true): void => {
      fileFilter = !next || next.size === 0 || next.size === ALL_KINDS.length ? null : next
      tree.setFilter(fileFilter)
      filterButton.textContent = filterLabel()
      filterButton.classList.toggle('is-on', fileFilter !== null)
      if (persist) void window.api.setFileFilter(fileFilter ? [...fileFilter] : null)
    }

    filterButton.addEventListener('click', () => {
      showPopup(filterButton, () => [
        {
          label: '全部类型',
          checked: fileFilter === null,
          action: () => applyFilter(null)
        },
        DIVIDER,
        ...ALL_KINDS.map((kind) => ({
          label: KIND_LABEL[kind],
          checked: fileFilter?.has(kind) ?? false,
          keepOpen: true,
          action: () => {
            const next = new Set(fileFilter ?? [])
            if (next.has(kind)) next.delete(kind)
            else next.add(kind)
            applyFilter(next)
          }
        }))
      ])
    })

    const saved = await window.api.getFileFilter()
    applyFilter(saved ? new Set(saved) : null, false)
  }

  return { showContextMenu, setWorkspace, openFolder, mountFilter }
}
