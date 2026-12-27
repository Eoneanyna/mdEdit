import { randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { isEditableKind, kindOf } from '@shared/ipc'
import {
  DEFAULT_HISTORY_POLICY, HISTORY_MAX_BYTES, RETENTION_DAYS,
  type DraftCheckpoint, type HistoryEntry, type HistoryOverview, type HistoryPolicy,
  type HistoryPreview, type HistoryScope
} from '@shared/history'

const DAY = 86_400_000
const VERSIONS_PER_FILE = 40
const VERSION_BYTES_PER_SCOPE = 128 * 1024 * 1024
const VERSIONS_PER_SCOPE = 400

function absolute(path: string): string {
  if (typeof path !== 'string' || path.includes('\0') || !isAbsolute(path)) throw new Error('无效的文档路径')
  return resolve(path)
}

function key(scope: HistoryScope): string {
  if (scope === null) return ''
  const path = absolute(scope)
  return process.platform === 'win32' ? path.toLowerCase() : path
}

/** 只允许把文件归入包含它的工作区。无路径草稿沿用新建时的工作区。 */
export function historyScope(scope: HistoryScope, file: string | null): HistoryScope {
  if (file === null) return scope
  const path = absolute(file)
  if (!isEditableKind(kindOf(basename(path)))) throw new Error('仅支持 Markdown 和纯文本')
  if (scope === null) return null
  const rel = relative(absolute(scope), path)
  return !rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) ? null : scope
}

interface Row {
  id: string
  scope: string
  path: string | null
  name: string
  kind: 'text' | 'markdown'
  conflict: number
  session: string | null
  time: number
  size: number
}
const columns = 'id, scope, path, name, kind, conflict, session, time, size'
function summary(row: Row, session: string): HistoryEntry {
  return {
    id: row.id, scope: row.scope || null, path: row.path, name: row.name, kind: row.kind,
    conflict: !!row.conflict, type: row.session ? 'draft' : 'version', live: row.session === session,
    time: row.time, size: row.size
  }
}

/**
 * 每次更新草稿都是原子替换。版本与草稿分开限额，保存得再频繁也不会挤掉未命名草稿。
 * DB 仅由主进程操作，列表只返回元数据。内容按字节存储，保留换行和原始格式。
 */
export class LocalHistory {
  private readonly db: DatabaseSync
  private lastCleanup = 0

  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS policy (
        scope TEXT PRIMARY KEY, enabled INTEGER NOT NULL, days INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS snapshots (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, path TEXT, name TEXT NOT NULL,
        kind TEXT NOT NULL, conflict INTEGER NOT NULL, session TEXT, tab TEXT,
        time INTEGER NOT NULL, size INTEGER NOT NULL, content BLOB NOT NULL,
        UNIQUE (session, tab)
      );
      CREATE INDEX IF NOT EXISTS by_scope_time ON snapshots(scope, time DESC);
      CREATE INDEX IF NOT EXISTS by_file ON snapshots(scope, path, time DESC) WHERE session IS NULL;
    `)
    this.prune()
  }

  close(): void { this.db.close() }

  private prune(): void {
    const now = this.now()
    this.db.prepare(`DELETE FROM snapshots WHERE time <= ? - ? * COALESCE(
      (SELECT days FROM policy WHERE policy.scope = snapshots.scope), ?
    )`).run(now, DAY, DEFAULT_HISTORY_POLICY.days)
    this.lastCleanup = now
  }

  private maybePrune(): void {
    if (this.now() - this.lastCleanup >= 60 * 60 * 1000) this.prune()
  }

  policy(scope: HistoryScope): HistoryPolicy {
    const row = this.db.prepare('SELECT enabled, days FROM policy WHERE scope = ?').get(key(scope))
    return row ? { enabled: !!row.enabled, days: Number(row.days) as HistoryPolicy['days'] } : { ...DEFAULT_HISTORY_POLICY }
  }

  configure(scope: HistoryScope, policy: HistoryPolicy): void {
    if (typeof policy?.enabled !== 'boolean' || !RETENTION_DAYS.includes(policy.days)) throw new Error('无效的保留策略')
    this.db.prepare('INSERT OR REPLACE INTO policy(scope, enabled, days) VALUES (?, ?, ?)')
      .run(key(scope), Number(policy.enabled), policy.days)
    this.prune()
  }

  private bytes(content: string): Buffer {
    if (typeof content !== 'string') throw new Error('无效的历史内容')
    if (Buffer.byteLength(content) > HISTORY_MAX_BYTES) throw new Error('文件超过 8 MiB，未创建本机副本')
    return Buffer.from(content)
  }

  checkpoint(session: string, tab: string, draft: DraftCheckpoint | null): void {
    if (!session || typeof tab !== 'string' || !/^tab-\d+$/.test(tab)) throw new Error('无效的草稿标识')
    if (draft === null) {
      this.db.prepare('DELETE FROM snapshots WHERE session = ? AND tab = ?').run(session, tab)
      return
    }
    if (!draft || !['markdown', 'text'].includes(draft.kind) || typeof draft.name !== 'string' ||
        !draft.name || draft.name.length > 1024 || /[\\/\0]/.test(draft.name)) throw new Error('无效的草稿信息')
    const scope = historyScope(draft.scope, draft.path)
    if (!this.policy(scope).enabled) return
    this.maybePrune()
    const data = this.bytes(draft.content)
    this.db.prepare(`INSERT OR REPLACE INTO snapshots
      (id, scope, path, name, kind, conflict, session, tab, time, size, content)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), key(scope), draft.path, draft.name, draft.kind, Number(!!draft.conflict),
        session, tab, this.now(), data.length, data)
  }

  discardSession(session: string): void {
    this.db.prepare('DELETE FROM snapshots WHERE session = ?').run(session)
  }

  version(root: HistoryScope, file: string, previous: string): void {
    const scope = historyScope(root, file)
    if (!this.policy(scope).enabled) return
    this.maybePrune()
    const data = this.bytes(previous)
    const workspace = key(scope)
    const last = this.db.prepare(`SELECT content FROM snapshots
      WHERE scope = ? AND path = ? AND session IS NULL ORDER BY time DESC, rowid DESC LIMIT 1`)
      .get(workspace, file)
    if (last && data.equals(last.content as Uint8Array)) return

    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare(`INSERT INTO snapshots
        (id, scope, path, name, kind, conflict, time, size, content) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`)
        .run(randomUUID(), workspace, file, basename(file), kindOf(file), this.now(), data.length, data)
      this.db.prepare(`DELETE FROM snapshots WHERE rowid IN (
        SELECT rowid FROM snapshots WHERE scope = ? AND path = ? AND session IS NULL
        ORDER BY time DESC, rowid DESC LIMIT -1 OFFSET ?
      )`).run(workspace, file, VERSIONS_PER_FILE)
      this.db.prepare(`DELETE FROM snapshots WHERE rowid IN (
        SELECT rid FROM (
          SELECT rowid AS rid, row_number() OVER newest AS n, sum(size) OVER newest AS total
          FROM snapshots WHERE scope = ? AND session IS NULL
          WINDOW newest AS (ORDER BY time DESC, rowid DESC)
        ) WHERE n > ? OR total > ?
      )`).run(workspace, VERSIONS_PER_SCOPE, VERSION_BYTES_PER_SCOPE)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  overview(session: string): HistoryOverview {
    this.prune()
    const rows = this.db.prepare(`SELECT scope, SUM(CASE WHEN session IS NOT NULL AND session <> ?
      THEN 1 ELSE 0 END) AS pending FROM snapshots GROUP BY scope
      UNION ALL SELECT scope, 0 FROM policy WHERE NOT EXISTS (
        SELECT 1 FROM snapshots WHERE snapshots.scope = policy.scope
      ) ORDER BY pending DESC, scope`).all(session)
    return { scopes: rows.map(row => ({ scope: String(row.scope) || null, recoverable: Number(row.pending) })) }
  }

  list(scope: HistoryScope, session: string): { policy: HistoryPolicy; entries: HistoryEntry[] } {
    this.prune()
    const rows = this.db.prepare(`SELECT ${columns} FROM snapshots WHERE scope = ? ORDER BY time DESC, rowid DESC`)
      .all(key(scope)) as unknown as Row[]
    return { policy: this.policy(scope), entries: rows.map(row => summary(row, session)) }
  }

  snapshot(id: string, session: string): Pick<HistoryPreview, 'entry' | 'content'> {
    this.maybePrune()
    if (typeof id !== 'string') throw new Error('无效的记录')
    const row = this.db.prepare(`SELECT ${columns}, content FROM snapshots WHERE id = ?`).get(id) as
      unknown as (Row & { content: Uint8Array }) | undefined
    if (!row) throw new Error('记录已变更或过期，请刷新列表')
    return { entry: summary(row, session), content: Buffer.from(row.content).toString('utf8') }
  }

  async preview(id: string, session: string): Promise<HistoryPreview> {
    const data = this.snapshot(id, session)
    const path = data.entry.path
    if (!path) return { ...data, disk: null, diskHint: '此草稿没有原文件，显示完整内容' }
    try {
      const info = await stat(path)
      if (info.isFile() && info.size <= HISTORY_MAX_BYTES) {
        return { ...data, disk: await readFile(path, 'utf8'), diskHint: '' }
      }
      return { ...data, disk: null, diskHint: '原文件不是普通文件或超过 8 MiB，显示完整副本' }
    } catch {
      return { ...data, disk: null, diskHint: '原文件已移走或无法读取，显示完整副本' }
    }
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM snapshots WHERE id = ?').run(id)
  }

  clear(scope: HistoryScope): void {
    this.db.prepare('DELETE FROM snapshots WHERE scope = ?').run(key(scope))
  }
}

export function suggestedCopyPath(entry: HistoryEntry): string {
  const stem = basename(entry.name, extname(entry.name))
  const ext = kindOf(entry.name) === entry.kind ? extname(entry.name) : entry.kind === 'text' ? '.txt' : '.md'
  const name = stem + '（恢复副本）' + ext
  return entry.path ? join(dirname(entry.path), name) : name
}

/** 恢复始终独占创建新文件，即使文件选择框接受了已有路径也不允许覆盖。 */
export async function writeHistoryCopy(data: Pick<HistoryPreview, 'entry' | 'content'>, target: string): Promise<void> {
  const path = absolute(target)
  if (data.entry.path && key(data.entry.path) === key(path)) throw new Error('请为副本选择与原文件不同的路径')
  if (kindOf(basename(path)) !== data.entry.kind) throw new Error('请保留副本的文档类型')
  try {
    await writeFile(path, data.content, { flag: 'wx', mode: 0o600, flush: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('文件已存在，请为副本选择新名称')
    throw error
  }
}
