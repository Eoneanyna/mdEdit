/**
 * 图片落盘:把粘贴或拖入的图片写进文档同目录的 assets/。
 *
 * 只接受图片 MIME,单张上限 20 MB;文件名按 <文档名>-<时间戳>-<序号>.<ext> 生成,
 * 同名时追加 -2、-3。返回的相对路径做 URL 编码,保证 Markdown 渲染器可显示。
 */
import { access, mkdir, open, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ipcMain, shell } from 'electron'
import type { SavedImage } from '@shared/ipc'
import { splitRelativeLink } from '@shared/links'
import { guard } from './guard'

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp'
}

/** 未知类型统一按 PNG 保存,与应用内的插入约定一致 */
export function extensionOf(mime: string): string {
  return EXTENSIONS[mime.toLowerCase()] ?? 'png'
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** 与文件名一致的时间戳:本地时区的 yyyyMMdd-HHmmss */
export function stampOf(date: Date): string {
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate())
  ].join('') + '-' + [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join('')
}

/** 文档名去扩展名;去掉路径分隔符与 Windows 非法字符,避免生成非法文件名 */
export function stemOf(documentPath: string): string {
  return basename(documentPath, extname(documentPath)).replace(/[\\/:*?"<>|]/g, '_') || 'image'
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

/** 把文档内的相对图片路径解析为绝对路径;拒绝绝对 URL 与目录穿越 */
export async function imageFilePath(documentPath: string, relativePath: string): Promise<string> {
  if (/^[a-z]+:/i.test(relativePath)) throw new Error('只允许解析相对路径')
  const documentDir = resolve(dirname(documentPath))
  const decoded = splitRelativeLink(relativePath).path
  const absolute = resolve(documentDir, decoded)
  if (!absolute.startsWith(documentDir + sep)) {
    throw new Error('图片路径必须位于文档所在目录内')
  }
  if (!(await exists(absolute))) throw new Error('图片文件不存在')
  return absolute
}

/** 编码每一段路径,保留 / 分隔符 */
function encodeRelativePath(relative: string): string {
  return relative.split('/').map(encodeURIComponent).join('/')
}

export interface SaveImageOptions {
  documentPath: string
  data: Uint8Array
  mime: string
  now?: Date
}

/**
 * 同一进程内的写盘串行化:粘贴多张图片时渲染层会并发调用,
 * 若并行做「检查重名 → 写入」会撞名并覆盖或跳号。
 */
let writeQueue: Promise<unknown> = Promise.resolve()
/** 每个文档目录只创建一次 assets/,避免首张图片把队列拖慢 */
const assetsReady = new Set<string>()

export function serializeImageWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(task, task)
  writeQueue = next.then(() => undefined, () => undefined)
  return next
}

/**
 * 纯逻辑部分独立导出,便于单测覆盖命名、防重名与路径校验。
 * 返回的文件名不含目录;relativePath 是相对文档目录的 POSIX 路径。
 */
export async function saveImageFile(options: SaveImageOptions): Promise<SavedImage> {
  return serializeImageWrite(() => writeImageFile(options))
}

async function writeImageFile(options: SaveImageOptions): Promise<SavedImage> {
  const { documentPath, data, mime } = options
  if (!mime.toLowerCase().startsWith('image/')) throw new Error('只能插入图片文件')
  if (data.byteLength === 0) throw new Error('图片内容为空')
  if (data.byteLength > MAX_IMAGE_BYTES) throw new Error('图片超过 20 MB,无法插入')

  const documentDir = dirname(documentPath)
  const assetsDir = resolve(documentDir, 'assets')
  // 无论 assets/ 原本是否存在,都要确认最终落点仍在文档目录内
  if (!assetsDir.startsWith(resolve(documentDir) + sep)) {
    throw new Error('图片保存路径必须位于文档所在目录内')
  }
  if (!assetsReady.has(assetsDir)) {
    await mkdir(assetsDir, { recursive: true })
    assetsReady.add(assetsDir)
  }

  const ext = extensionOf(mime)
  const stem = stemOf(documentPath)
  const stamp = stampOf(options.now ?? new Date())
  let sequence = 1
  let absolutePath = ''
  // 用排他创建一步完成「选名 + 占位」,避免并发时先查后写撞名
  for (;;) {
    const filename = `${stem}-${stamp}-${sequence}.${ext}`
    const candidate = join(assetsDir, filename)
    try {
      const handle = await open(candidate, 'wx')
      await handle.close()
      absolutePath = candidate
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      sequence += 1
    }
  }
  await writeFile(absolutePath, data)
  return {
    relativePath: encodeRelativePath(`assets/${basename(absolutePath)}`),
    absolutePath,
    size: data.byteLength
  }
}

export function registerImageIpc(): void {
  ipcMain.handle('image:save', (_event, documentPath: string, data: Uint8Array, mime: string, stamp?: number) =>
    guard(() => saveImageFile({ documentPath, data, mime, now: stamp ? new Date(stamp) : undefined }))
  )

  ipcMain.handle('image:resolve-url', (_event, documentPath: string, relativePath: string) =>
    guard(async () => {
      const absolute = await imageFilePath(documentPath, relativePath)
      return pathToFileURL(absolute).toString()
    })
  )

  // 用系统默认看图程序打开;先做与显示相同的路径校验,避免越权打开任意文件
  ipcMain.handle('image:open', (_event, documentPath: string, relativePath: string) =>
    guard(async () => {
      const absolute = await imageFilePath(documentPath, relativePath)
      const message = await shell.openPath(absolute)
      if (message) throw new Error(message)
      return null
    })
  )
}
