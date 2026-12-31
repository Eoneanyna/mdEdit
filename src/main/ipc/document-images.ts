import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, rmdir, unlink } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { markdownReferences } from '@shared/markdown-references'
import type { ImageOrigins } from '@shared/ipc'
import { imageResourceKey, isRelativeLink } from '@shared/links'
import { imageFilePath, MAX_IMAGE_BYTES, serializeImageWrite } from './images'

const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.avif', '.ico', '.apng'])

function isExisting(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

async function prepareDirectory(root: string, parts: string[], created: string[]): Promise<string> {
  let current = root
  for (const part of parts) {
    current = join(current, part)
    try {
      await mkdir(current)
      created.push(current)
    } catch (error) {
      if (!isExisting(error)) throw error
      if (!(await lstat(current)).isDirectory()) throw new Error('目标图片目录不是普通目录')
    }
  }
  return current
}

async function copyImage(source: string, target: string, url: string, directories: string[]): Promise<string | null> {
  const input = await imageFilePath(source, url)
  const parts = relative(dirname(source), input).split(sep)
  const name = parts.pop()
  if (!name || !imageExtensions.has(extname(name).toLowerCase())) throw new Error('无法确认本地图片类型')
  const info = await lstat(input)
  if (!info.isFile() || !info.size || info.size > MAX_IMAGE_BYTES) throw new Error('图片不是有效文件或超过 20 MB')
  const sourceRoot = await realpath(dirname(source))
  if (relative(join(sourceRoot, ...parts, name), await realpath(input))) throw new Error('不能复制链接目录中的图片')
  const output = join(await prepareDirectory(await realpath(dirname(target)), parts, directories), name)
  if (!relative(output, resolve(target))) throw new Error('文档与图片不能使用同一路径')
  try {
    await copyFile(input, output, constants.COPYFILE_EXCL)
    return output
  } catch (error) {
    if (!isExisting(error)) throw error
    const existing = await lstat(output)
    if (existing.isFile() && info.size === existing.size && (await readFile(input)).equals(await readFile(output))) return null
    throw new Error(`存在同名不同内容的图片「${name}」，请选择其他目录`)
  }
}

export async function withDocumentImages(
  source: string | undefined, target: string, content: string, write: (copying: boolean) => Promise<void>, pending?: ImageOrigins
): Promise<void> {
  if (!source && !pending?.length) return write(false)
  const { images } = markdownReferences(content)
  const origins = new Map(pending)
  const copies: ImageOrigins = []
  for (const url of images) {
    if (!url || /^(?:https?:|data:|\/\/|#)/i.test(url)) continue
    const origin = origins.get(imageResourceKey(url, process.platform === 'win32')) ?? source
    if (origin && relative(dirname(origin), dirname(target))) copies.push([url, origin])
  }
  if (!copies.length) return write(false)
  return serializeImageWrite(() => copyAndWrite(target, copies, () => write(true)))
}

async function copyAndWrite(target: string, copies: ImageOrigins, write: () => Promise<void>): Promise<void> {
  const created: string[] = []
  const directories: string[] = []
  try {
    for (const [url, source] of copies) {
      if (!isRelativeLink(url)) throw new Error('请先将图片改为文档目录下的相对路径')
      const path = await copyImage(source, target, url, directories)
      if (path) created.push(path)
    }
    await write()
  } catch (error) {
    const files = await Promise.allSettled(created.map(path => unlink(path)))
    let incomplete = files.some(result => result.status === 'rejected')
    for (const directory of directories.reverse()) {
      try { await rmdir(directory) } catch { incomplete = true }
    }
    if (incomplete) throw new Error('另存失败，部分新增图片或目录未能清理，请检查目标目录', { cause: error })
    throw error
  }
}
