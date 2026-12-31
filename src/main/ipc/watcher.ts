import { readFile } from 'node:fs/promises'
import { type FSWatcher, watch } from 'chokidar'
import type { WebContents } from 'electron'

/**
 * 多标签共用一份文件监听集合:同时监听所有打开标签对应的文件。
 * 每次保存前登记内容,用于区分「自己写入」与「外部修改」。
 */
let watcher: FSWatcher | null = null
const watched = new Map<string, WebContents>()
const lastWritten = new Map<string, string>()
const owners = new WeakSet<WebContents>()

export function watchedPaths(): string[] {
  return [...watched.keys()]
}

export function noteOwnWrite(filePath: string, content: string): void {
  if (watched.has(filePath)) lastWritten.set(filePath, content)
}

export async function stopWatching(): Promise<void> {
  await watcher?.close()
  watcher = null
  watched.clear()
  lastWritten.clear()
}

function ensureWatcher(): void {
  if (watcher) return
  watcher = watch([], { ignoreInitial: true })
  watcher.on('change', async (filePath) => {
    const sender = watched.get(filePath)
    if (!sender || sender.isDestroyed()) return
    try {
      const content = await readFile(filePath, 'utf-8')
      if (content === lastWritten.get(filePath)) return
      sender.send('file:external-change', filePath)
    } catch {
      // 文件可能正被其他程序替换,读失败时跳过本次通知
    }
  })
}

/**
 * 更新当前窗口要监听的文件集合。
 * paths 为空数组或 null 时停止全部监听(最后一个标签关闭)。
 */
export async function watchFiles(paths: string[] | null, sender: WebContents): Promise<void> {
  ensureWatcher()
  if (!watcher) return
  if (!owners.has(sender)) {
    owners.add(sender)
    sender.once('destroyed', () => {
      if (watcher) void watchFiles(null, sender)
    })
  }

  const next = new Set(paths ?? [])
  // 先移除该窗口不再需要的路径;unwatch 与 add 同一路径并发会丢掉监听
  const removals: string[] = []
  for (const [filePath, owner] of [...watched]) {
    if (owner !== sender) continue
    if (next.has(filePath)) continue
    watched.delete(filePath)
    lastWritten.delete(filePath)
    removals.push(filePath)
  }
  if (removals.length) watcher.unwatch(removals)
  for (const filePath of next) {
    if (watched.get(filePath) === sender) continue
    watched.set(filePath, sender)
    watcher.add(filePath)
  }
}
