import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, link, lstat, open, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export async function writeDocumentCopy(
  path: string, content: string, exclusive = false, operations = { writeFile, rename }
): Promise<void> {
  const temporary = join(dirname(path), `.mdedit-${randomUUID()}.tmp`)
  const handle = await open(temporary, 'wx', 0o600)
  let committed = false
  try {
    try {
      await operations.writeFile(handle, content, 'utf-8')
      if (!exclusive) {
        const previous = await lstat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
        if (previous) {
          if (!previous.isFile()) throw new Error('目标不是普通文件，请选择其他路径')
          await access(path, constants.W_OK)
          await handle.chmod(previous.mode & 0o777)
        }
      }
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (exclusive) await link(temporary, path)
    else await operations.rename(temporary, path)
    committed = true
  } finally {
    if (!committed || exclusive) {
      await unlink(temporary).catch(() => {
        if (!committed) throw new Error('另存失败，临时文件未能清理，请检查目标目录')
        console.warn('副本已保存，临时文件未能清理')
      })
    }
  }
}
