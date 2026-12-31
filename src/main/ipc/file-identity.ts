import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { watchedPaths } from './watcher'

const writing = new Set<string>()

async function identity(path: string) {
  try {
    const info = await stat(path, { bigint: true })
    return { path, key: info.ino ? `${info.dev}:${info.ino}` : await realpath(path) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const parent = await realpath(dirname(path)).catch(() => dirname(path))
    return { path, key: join(parent, basename(path)) }
  }
}

async function match(path: string, paths: string[]): Promise<string | undefined> {
  if (!paths.length) return
  const [target, ...others] = await Promise.all([path, ...paths].map(identity))
  return others.find(other => other.key === target.key || !relative(other.path, path)
    || (process.platform !== 'linux' && other.key.toLowerCase() === target.key.toLowerCase()))?.path
}

export async function openedPath(path: string): Promise<string> {
  if (await match(path, [...writing])) throw new Error('文件正在写入，请稍后打开')
  return await match(path, watchedPaths()) ?? path
}

export async function withWriteTarget<T>(path: string, copy: boolean, write: () => Promise<T>): Promise<T> {
  if (writing.has(path)) throw new Error('文件正在写入')
  const reserved = [...writing]
  writing.add(path)
  try {
    if (await match(path, copy ? reserved.concat(watchedPaths()) : reserved)) {
      throw new Error('目标文件正在写入或已经打开，请选择其他路径')
    }
    return await write()
  } finally {
    writing.delete(path)
  }
}
