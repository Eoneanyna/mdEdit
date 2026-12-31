import type { Result } from './ipc'

/** null 表示在独立窗口上下文中编辑、没有所属工作区的文档。 */
export type HistoryScope = string | null
export const RETENTION_DAYS = [1, 7, 30, 90] as const
export interface HistoryPolicy {
  enabled: boolean
  days: typeof RETENTION_DAYS[number]
}
export const DEFAULT_HISTORY_POLICY: HistoryPolicy = { enabled: true, days: 30 }
export const HISTORY_MAX_BYTES = 8 * 1024 * 1024
export const TEXT_UNDO_DEPTH = 100

export interface HistoryDocument {
  scope: HistoryScope
  path: string | null
  name: string
  kind: 'markdown' | 'text'
  conflict: boolean
}

export interface DraftCheckpoint extends HistoryDocument {
  content: string
}

export interface HistoryEntry extends HistoryDocument {
  id: string
  type: 'draft' | 'version'
  time: number
  size: number
  live: boolean
}

export interface HistoryPreview {
  entry: HistoryEntry
  content: string
  disk: string | null
  diskHint: string
}

export interface HistoryOverview {
  scopes: Array<{ scope: HistoryScope; recoverable: number }>
}

export interface HistoryApi {
  overview: () => Promise<Result<HistoryOverview>>
  list: (scope: HistoryScope) => Promise<Result<{ policy: HistoryPolicy; entries: HistoryEntry[] }>>
  preview: (id: string) => Promise<Result<HistoryPreview>>
  restore: (id: string) => Promise<Result<string | null>>
  checkpoint: (tab: string, draft: DraftCheckpoint | null) => Promise<Result<null>>
  configure: (scope: HistoryScope, policy: HistoryPolicy) => Promise<Result<null>>
  clear: (scope: HistoryScope) => Promise<Result<null>>
  remove: (id: string) => Promise<Result<null>>
  onWarning: (handler: (message: string) => void) => () => void
}
