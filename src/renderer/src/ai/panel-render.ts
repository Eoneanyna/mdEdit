import type { AiSource, AiTurn } from '@shared/ipc'
import { renderAnswer } from './markdown'
import { webStatusLabel } from './web-status'
import type { AiPanelDeps } from './panel-state'

export interface PanelRenderer {
  answerBody: (target: HTMLElement, text: string, sources: AiSource[]) => void
  addMessage: (role: 'user' | 'ai', text: string, sources?: AiSource[]) => HTMLElement
  renderSources: (target: HTMLElement, sources: AiSource[]) => void
  renderTurn: (turn: AiTurn) => void
  renderRetrieval: (target: HTMLElement, state: AiTurn['webSearch'], sources: AiSource[]) => void
}

export function createPanelRenderer(messages: HTMLElement, status: HTMLElement, deps: AiPanelDeps): PanelRenderer {
  function openSource(source: AiSource): void {
    void (async () => {
      if (source.type === 'context') { await deps.revealContext(source); return }
      const result = source.type === 'local' && source.path
        ? await window.api.openLocalFile(source.path, source)
        : source.url && /^https?:\/\//i.test(source.url) ? await window.api.openExternal(source.url) : null
      if (result && !result.ok) status.textContent = result.error
    })().catch(error => { status.textContent = error instanceof Error ? error.message : '打开引用失败' })
  }
  function answerBody(target: HTMLElement, text: string, sources: AiSource[]): void {
    renderAnswer(target, text, { sources, open: openSource })
  }
  function addMessage(role: 'user' | 'ai', text: string, sources: AiSource[] = []): HTMLElement {
    const div = document.createElement('div')
    div.className = 'ai-msg ai-msg--' + role
    if (role === 'ai') {
      const body = document.createElement('div')
      body.className = 'ai-answer'
      answerBody(body, text, sources)
      div.appendChild(body)
    } else div.textContent = text
    messages.appendChild(div)
    messages.scrollTop = messages.scrollHeight
    return div
  }
  function renderSources(target: HTMLElement, sources: AiSource[]): void {
    if (!sources.length) return
    const details = document.createElement('details')
    details.className = 'ai-turn-sources'
    const summary = document.createElement('summary')
    summary.textContent = '本轮参考资料（' + sources.length + '）'
    details.appendChild(summary)
    for (const source of sources) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'ai-source-item'
      button.textContent = `[${source.id}] ${source.title}${source.heading ? ' · ' + source.heading : ''}${source.startLine ? ' · L' + source.startLine + '–' + source.endLine : ''}${source.type === 'context' ? source.dirty ? ' · 未保存快照' : ' · 编辑快照' : ''}`
      if (source.type === 'web') button.textContent += source.webKind === 'page' ? ' · 网页正文' : ' · 搜索摘要'
      button.title = [source.url, source.retrievedAt ? '获取时间：' + source.retrievedAt : '', source.snippet].filter(Boolean).join('\n')
      button.addEventListener('click', () => openSource(source))
      details.appendChild(button)
      const snippet = document.createElement('div')
      snippet.className = 'ai-source-item__snip'
      snippet.textContent = source.snippet
      details.appendChild(snippet)
    }
    target.appendChild(details)
  }
  function renderTurn(turn: AiTurn): void {
    addMessage('user', turn.question)
    const answer = addMessage('ai', turn.answer, turn.sources)
    renderRetrieval(answer, turn.webSearch, turn.sources)
    renderSources(answer, turn.sources)
  }
  function renderRetrieval(target: HTMLElement, state: AiTurn['webSearch'], sources: AiSource[]): void {
    let badge = target.querySelector<HTMLElement>('.ai-turn-retrieval')
    if (!badge) { badge = document.createElement('div'); badge.className = 'ai-turn-retrieval'; target.prepend(badge) }
    badge.textContent = webStatusLabel(state, sources)
    if (state) badge.title = '本轮联网查询：' + (state.query || '未发起') + '\n' + state.attempts.map(attempt => attempt.engine + '：' +
      ({ ok: '找到相关结果', empty: '没有结果', filtered: '候选均不相关', error: '访问失败或受限' }[attempt.outcome])).join('\n')
  }
  return { answerBody, addMessage, renderSources, renderTurn, renderRetrieval }
}
