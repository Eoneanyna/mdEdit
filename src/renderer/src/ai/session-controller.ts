/**
 * AI 会话列表、本地持久化与导出。
 */
import { clearAllAiHistory, deleteSavedSession, emptySessions, exportSession, loadSessions, newSession, saveSessions, type SessionCollection } from './session'
import { showPrompt } from '../ui/prompt'
import type { AiPanelElements } from './panel-elements'
import type { AiPanelState } from './panel-state'
import type { PanelRenderer } from './panel-render'

interface SessionControllerOptions {
  state: AiPanelState
  elements: AiPanelElements
  renderer: Pick<PanelRenderer, 'renderTurn'>
  clearOutcome: () => void
}

export function createSessionController(options: SessionControllerOptions): {
  bind: () => void
  display: () => void
  persist: () => boolean
  activate: (workspace: string | null) => void
  mergeStored: () => void
  clearAll: () => void
} {
  const { state, elements, renderer, clearOutcome } = options
  const { status, sessionSelect, clearButton } = elements
  const memory = new Map<string | null, SessionCollection>()
  let collection = emptySessions()

  function display(): void {
    const active = collection.sessions.find(s => s.id === collection.activeId) || collection.sessions[0]
    collection.activeId = active.id; state.turns = active.turns
    elements.messages.replaceChildren(); state.turns.forEach(renderer.renderTurn)
    sessionSelect.replaceChildren(...collection.sessions.map(item => {
      const option = document.createElement('option'); option.value = item.id; option.textContent = item.title; return option
    }))
    sessionSelect.value = active.id
  }
  function persist(): boolean {
    const active = collection.sessions.find(s => s.id === collection.activeId)!
    active.turns = state.turns; active.updatedAt = Date.now()
    if (active.title === '新对话' && state.turns.length) active.title = state.turns[0].question.slice(0, 30)
    memory.set(state.workspace, collection)
    for (const option of sessionSelect.options) option.textContent = collection.sessions.find(s => s.id === option.value)!.title
    return saveSessions(state.workspace, collection, state.privacy.persistHistory)
  }
  function activate(workspace: string | null): void {
    collection = state.initialized && memory.get(workspace) || loadSessions(workspace, state.privacy.persistHistory)
    memory.set(workspace, collection)
    display()
  }
  function mergeStored(): void {
    const stored = loadSessions(state.workspace)
    for (const item of stored.sessions) {
      if (item.turns.length && !collection.sessions.some(s => s.id === item.id)) collection.sessions.push(item)
    }
  }
  function clearAll(): void {
    clearAllAiHistory(); memory.clear(); collection = emptySessions(); display(); persist()
  }
  function bind(): void {
    clearButton.addEventListener('click', () => {
      if (state.busy) return
      if (collection.sessions.length >= 50) { status.textContent = '会话已达 50 个，请先导出并删除旧会话'; return }
      const next = newSession(); collection.sessions.unshift(next); collection.activeId = next.id
      display()
      clearOutcome()
      status.textContent = persist() ? '已开始新对话，旧对话可在列表中切换' : '会话保存失败'
    })
    sessionSelect.addEventListener('change', () => { collection.activeId = sessionSelect.value; display(); persist(); clearOutcome() })
    elements.sessionRename.addEventListener('click', () => { void (async () => {
      const active = collection.sessions.find(s => s.id === collection.activeId)!
      const title = await showPrompt({ title: '会话名称', defaultValue: active.title, validate: value => !value.trim() || value.length > 100 ? '请输入 1–100 字符' : null })
      if (title !== null) { active.title = title.trim(); persist(); display() }
    })() })
    elements.sessionDelete.addEventListener('click', () => {
      if (!window.confirm('删除当前会话和引用快照吗？')) return
      const deleted = deleteSavedSession(state.workspace, collection.activeId)
      collection.sessions = collection.sessions.filter(s => s.id !== collection.activeId)
      if (!collection.sessions.length) collection = emptySessions()
      collection.activeId = collection.sessions[0].id; display(); persist()
      status.textContent = deleted ? '会话已删除' : '本机记录删除失败，请检查本地存储或使用清除全部会话'
    })
    elements.sessionExport.addEventListener('click', () => { void (async () => {
      try {
        const active = collection.sessions.find(s => s.id === collection.activeId)!
        const path = await window.api.chooseSavePath(active.title.replace(/[\\/:*?"<>|]/g, '_') + '.md')
        if (path) { const result = await window.api.writeFile(path, exportSession(active)); status.textContent = result.ok ? '会话已导出' : result.error }
      } catch { status.textContent = '导出失败，请重试' }
    })() })
  }

  return { bind, display, persist, activate, mergeStored, clearAll }
}
