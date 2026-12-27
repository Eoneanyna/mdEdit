import { opendir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path'
import {
  isEditableKind, kindOf,
  type WorkspaceSearchFile, type WorkspaceSearchHit, type WorkspaceSearchRequest, type WorkspaceSearchResult
} from '@shared/ipc'

const EXCLUDED = new Set(['node_modules', 'dist', 'build', 'out', 'release', 'coverage', 'target', '__pycache__'])
const MAX_ENTRIES = 20_000
const MAX_RESULTS = 200
const MAX_FILE_BYTES = 2_000_000
const MAX_TOTAL_BYTES = 64_000_000
const MAX_CONTENT_FILES = 3_000

/** 只截取命中附近的文字。逐行计数但不拆出整个文件的行数组。 */
function matchingLines(text: string, pattern: RegExp, limit: number): WorkspaceSearchHit[] {
  const hits: WorkspaceSearchHit[] = []
  const content = text.replace(/\r\n?/g, '\n')
  pattern.lastIndex = 0
  let line = 1
  let lineStart = 0
  let match: RegExpExecArray | null
  while (hits.length < limit && (match = pattern.exec(content))) {
    for (let i = lineStart; i < match.index; i++) {
      if (content[i] === '\n') { line++; lineStart = i + 1 }
    }
    const newline = content.indexOf('\n', pattern.lastIndex)
    const start = Math.max(lineStart, match.index - 24)
    const end = Math.min(newline < 0 ? content.length : newline, pattern.lastIndex + 54)
    hits.push({ line, snippet: content.slice(start, end), offset: match.index - start })
    if (newline < 0) break
    lineStart = pattern.lastIndex = newline + 1
    line++
  }
  return hits
}

function fileRank(file: WorkspaceSearchFile, query: string): number {
  const name = basename(file.path).toLowerCase()
  if (name === query || basename(name, extname(name)) === query) return 0
  if (name.startsWith(query)) return 1
  return name.includes(query) ? 2 : 3
}

/**
 * 广度优先遍历当前工作区。文件名模式不读取文件内容，全文模式仅扫描磁盘上的
 * Markdown / 纯文本文件。结果数、目录项、读取量都有限额，输入变化可中止。
 */
export async function searchWorkspace(
  workspace: string, request: WorkspaceSearchRequest, signal?: AbortSignal
): Promise<WorkspaceSearchResult> {
  if (!workspace || !isAbsolute(workspace)) throw new Error('请先打开工作区文件夹')
  if (!request || !['files', 'content'].includes(request.mode) ||
      typeof request.query !== 'string' || request.query.length > 256 || /[\r\n]/.test(request.query)) {
    throw new Error('请输入 256 字符以内的单行搜索词')
  }
  signal?.throwIfAborted()
  const { query, mode } = request
  const files: WorkspaceSearchFile[] = []
  const notices: string[] = []
  if (mode === 'content' && !query) return { files, notices }
  const root = await realpath(workspace)
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  const nameQuery = query.replace(/\\/g, '/').toLowerCase()
  const directories = [root]
  let visited = 0, scanned = 0, bytes = 0, rows = 0, large = 0, unreadable = 0

  scan: for (const directory of directories) {
    signal?.throwIfAborted()
    try {
      // 即使枚举后目录被改成链接，也不跟随它到工作区外部。
      if (await realpath(directory) !== directory) continue
      for await (const entry of await opendir(directory)) {
        signal?.throwIfAborted()
        if (++visited > MAX_ENTRIES) {
          notices.push(`已达 ${MAX_ENTRIES} 个目录项上限，结果不完整`)
          break scan
        }
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
        const path = join(directory, entry.name)
        if (entry.isDirectory()) {
          if (!EXCLUDED.has(entry.name.toLowerCase())) directories.push(path)
          continue
        }
        if (!entry.isFile() || !isEditableKind(kindOf(entry.name))) continue
        const rel = relative(root, path)
        const relativePath = rel.split(sep).join('/')
        if (mode === 'files' && !relativePath.toLowerCase().includes(nameQuery)) continue
        try {
          if (await realpath(path) !== path) continue
          const file: WorkspaceSearchFile = { path: join(workspace, rel), relativePath, hits: [] }
          if (mode === 'files') {
            files.push(file)
            continue
          }
          if (++scanned > MAX_CONTENT_FILES) {
            notices.push(`已达 ${MAX_CONTENT_FILES} 个文件上限，结果不完整`)
            break scan
          }
          const { size } = await stat(path)
          if (size > MAX_FILE_BYTES) { large++; continue }
          bytes += size
          if (bytes > MAX_TOTAL_BYTES) {
            notices.push('已达 64 MB 扫描上限，结果不完整')
            break scan
          }
          const text = await readFile(path, { encoding: 'utf8', signal })
          file.hits = matchingLines(text, pattern, MAX_RESULTS + 1 - rows)
          if (!file.hits.length) continue
          rows += file.hits.length
          if (rows > MAX_RESULTS) file.hits.pop()
          if (file.hits.length) files.push(file)
          if (rows > MAX_RESULTS) {
            notices.push(`仅显示前 ${MAX_RESULTS} 行，请缩小搜索范围`)
            break scan
          }
        } catch {
          signal?.throwIfAborted()
          unreadable++
        }
      }
    } catch {
      signal?.throwIfAborted()
      if (directory === root) throw new Error('无法读取工作区，请重新打开文件夹')
      unreadable++
    }
  }
  signal?.throwIfAborted()
  if (mode === 'files') {
    files.sort((a, b) => fileRank(a, nameQuery) - fileRank(b, nameQuery) ||
      a.relativePath.localeCompare(b.relativePath, 'zh-Hans-CN'))
    if (files.length > MAX_RESULTS) {
      files.length = MAX_RESULTS
      notices.push(`仅显示前 ${MAX_RESULTS} 个文件，请输入更具体的名称`)
    }
  }
  if (large) notices.push(`已跳过 ${large} 个超过 2 MB 的文件`)
  if (unreadable) notices.push(`已跳过 ${unreadable} 个无法读取的项目`)
  return { files, notices }
}
