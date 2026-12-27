import { open, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { kindOf } from '@shared/ipc'
import { splitRelativeLink, type DocumentPreview } from '@shared/links'

function within(root: string, target: string): string {
  const path = relative(root, target)
  if (!path || isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) {
    throw new Error('链接位于当前工作区之外')
  }
  return path
}

/** 相对当前文件解析。先核对路径，再核对实际文件，禁止通过目录链接跳出工作区。 */
export async function readDocumentPreview(
  workspace: string | null, source: string, href: string
): Promise<DocumentPreview> {
  if (!workspace || !isAbsolute(workspace)) throw new Error('请先打开文档所在的工作区文件夹')
  if (typeof source !== 'string' || !isAbsolute(source) || kindOf(basename(source)) !== 'markdown') {
    throw new Error('请先保存当前 Markdown 文档')
  }
  const link = splitRelativeLink(href)
  const target = link.path ? resolve(dirname(source), link.path) : resolve(source)
  const kind = kindOf(basename(target))
  within(workspace, source)
  const relativePath = within(workspace, target).split(sep).join('/')
  if (kind !== 'markdown' && kind !== 'text') throw new Error('仅支持预览 Markdown 和纯文本文件')
  try {
    const root = await realpath(workspace)
    within(root, await realpath(source))
    const physical = await realpath(target)
    within(root, physical)
    if (kindOf(basename(physical)) !== kind) throw new Error('目标文件的类型不一致')
    if (!(await stat(physical)).isFile()) throw new Error('该链接未指向普通文档')
    const handle = await open(physical, 'r')
    try {
      const info = await handle.stat()
      if (!info.isFile()) throw new Error('该链接未指向普通文档')
      if (info.size > 2_000_000) throw new Error('目标文件超过 2 MB 的预览上限')
      const content = await handle.readFile('utf8')
      return { path: target, relativePath, kind, content, anchor: link.anchor }
    } finally {
      await handle.close()
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (!code) throw error
    throw new Error(code === 'ENOENT' || code === 'ENOTDIR' ? '找不到链接指向的文件' : '无法读取链接指向的文件')
  }
}
