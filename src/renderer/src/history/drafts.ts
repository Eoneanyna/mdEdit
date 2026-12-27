import type { DraftCheckpoint, HistoryScope } from '@shared/history'
import type { TabManager } from '../app/tab-manager'
import type { TabState } from '../state/tabs'
import { isPathInside } from '../utils/path'

interface Tracking {
  path: string | null
  origin: string | null
  scope: HistoryScope
  name: string
  dirty: boolean
  timer?: number
}

/**
 * 工作区和原路径跟随标签。切换目录后后台标签继续用自己的策略，
 * 因冲突脱离文件时也保留用于差异预览的原路径。
 */
export function createDraftTracker(
  tabs: Pick<TabManager, 'activeId' | 'tabs' | 'saveSnapshot'>,
  getRoot: () => string | null, notify: (message: string) => void
) {
  const tracked = new Map<string, Tracking>()
  let lastWarning = ''
  let active: string | null = null

  function scopeFor(id: string, path: string | null): HistoryScope {
    const scope = tracked.get(id)?.scope
    if (path && scope && isPathInside(scope, path)) return scope
    const root = getRoot()
    if (path) return isPathInside(root, path) ? root : null
    return scope === undefined ? root : scope
  }

  async function send(id: string, draft: DraftCheckpoint | null): Promise<void> {
    try {
      const result = await window.api.history.checkpoint(id, draft)
      if (!result.ok) throw new Error(result.error)
      if (draft) lastWarning = ''
    } catch (error) {
      const warning = error instanceof Error && error.message.includes('8 MiB')
        ? error.message : '本机草稿未能更新，请及时保存文档'
      if (lastWarning !== warning) notify(warning)
      lastWarning = warning
    }
  }

  function write(id: string, state: Tracking): Promise<void> {
    window.clearTimeout(state.timer)
    state.timer = undefined
    const snapshot = tabs.saveSnapshot(id)
    if (!state.dirty || !snapshot) return send(id, null)
    const { document, markdown } = snapshot
    const { detached, name, kind, baseline, rawContent } = document
    if (!detached && markdown === baseline) return send(id, null)
    return send(id, {
      scope: state.scope, path: state.origin, name, kind, conflict: !!detached,
      content: markdown === baseline ? rawContent : markdown
    })
  }

  // 第一笔修改和离开文档时立即存。连续输入期间限频，不因一直打字无限推迟。
  function changed(): void {
    const id = tabs.activeId()
    const state = id && tracked.get(id)
    if (!id || !state || !state.dirty || state.timer !== undefined) return
    state.timer = window.setTimeout(() => void write(id, state), 450)
  }

  function sync(): void {
    const current = tabs.tabs()
    const next = tabs.activeId()
    for (const [id, state] of tracked) {
      if (current.some(tab => tab.id === id)) continue
      window.clearTimeout(state.timer)
      if (state.dirty) void send(id, null)
      tracked.delete(id)
    }
    for (const tab of current) track(tab, tab.id === active && active !== next)
    active = next
  }

  function track(tab: TabState, leaving: boolean): void {
    const { id, path, dirty, name } = tab
    const prev = tracked.get(id)
    const scope = path ? scopeFor(id, path) : prev ? prev.scope : getRoot()
    if (prev && prev.path === path && prev.name === name && prev.dirty === dirty && prev.scope === scope) {
      if (dirty && leaving) void write(id, prev)
      return
    }
    const state: Tracking = { path, scope, origin: path ?? prev?.origin ?? null, name, dirty }
    window.clearTimeout(prev?.timer)
    tracked.set(id, state)
    if (dirty) void write(id, state)
    else if (prev?.dirty) void send(id, null)
  }

  async function flush(): Promise<void> {
    await Promise.all([...tracked].map(([id, state]) => state.timer === undefined ? undefined : write(id, state)))
  }

  function resume(scope: HistoryScope): void {
    for (const [id, state] of tracked) {
      if (state.dirty && state.scope === scope) void write(id, state)
    }
  }

  return { changed, sync, flush, resume, scopeFor }
}
