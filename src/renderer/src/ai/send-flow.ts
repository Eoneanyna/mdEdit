/**
 * AI 提问与流式回答流程。
 */
import type { AiQueryResponse, AiSource, AiTurn } from '@shared/ipc'
import { webStatusLabel, type AnswerMode } from './web-status'
import type { AiPanelDeps, AiPanelState } from './panel-state'
import type { AiPanelElements } from './panel-elements'
import type { PanelRenderer } from './panel-render'
import type { createProfilePanel } from './profile-panel'
import type { createRagStatus } from './rag-status'
import type { createSessionController } from './session-controller'

type ProfilePanel = ReturnType<typeof createProfilePanel>
type RagStatus = ReturnType<typeof createRagStatus>
type SessionController = ReturnType<typeof createSessionController>

export function createSendFlow(options: {
  deps: AiPanelDeps
  state: AiPanelState
  elements: AiPanelElements
  renderer: PanelRenderer
  sessions: SessionController
  profilePanel: ProfilePanel
  ragStatus: RagStatus
  config: () => import('@shared/ipc').AiConfig
  setBusy: (value: boolean) => void
  syncWorkspace: (workspace: string | null) => void
}): { bind: () => void } {
  const { deps, state, elements, renderer, sessions, profilePanel, ragStatus, config, setBusy, syncWorkspace } = options
  const { messages, status, question, mode, scope, unsaved, sendButton } = elements
  // 上一轮请求结束后保留订阅,等主进程已发送但晚于响应到达的工具事件补记完再退订。
  const retired: Array<() => void> = []

  async function send(): Promise<void> {
    if (state.busy || !state.initialized) return
    const text = question.value.trim()
    if (!text) return
    while (retired.length) retired.pop()?.()
    setBusy(true)
    const current = ++state.generation
    let requestWorkspace = state.workspace
    let userMessage: HTMLElement | undefined
    let answerMessage: HTMLElement | undefined
    let partial = ''
    let sources: AiSource[] = []
    let unsubscribe: (() => void) | undefined
    let renderTimer: number | undefined
    let settled = false
    const requestId = crypto.randomUUID()
    const paint = (): void => {
      if (renderTimer !== undefined) window.clearTimeout(renderTimer)
      renderTimer = undefined
      if (!answerMessage) return
      const follow = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80
      renderer.answerBody(answerMessage.querySelector<HTMLElement>('.ai-answer')!, partial, sources)
      if (follow) messages.scrollTop = messages.scrollHeight
    }
    const markIncomplete = (label: string): void => {
      if (!answerMessage) { userMessage?.remove(); return }
      paint()
      answerMessage.classList.add('ai-msg--incomplete')
      const note = document.createElement('div')
      note.className = 'ai-turn-note'
      note.textContent = label + ' · 回答不完整，未加入后续上下文'
      answerMessage.appendChild(note)
      renderer.renderSources(answerMessage, sources)
    }
    try {
      const nextWorkspace = await deps.getWorkspace()
      if (nextWorkspace !== state.workspace) {
        // 当前请求尚未提交，无需取消；先载入目标工作区会话。
        state.busy = false
        syncWorkspace(nextWorkspace)
        state.busy = true
      }
      if (current !== state.generation) return
      requestWorkspace = state.workspace
      const context = mode.value === 'general' || scope.value === 'workspace' ? undefined : await deps.getContext(scope.value as 'document' | 'selection', unsaved.checked)
      if (current !== state.generation) return
      question.value = ''
      userMessage = renderer.addMessage('user', text)
      status.textContent = '正在检索资料并生成回答…'
      const appendToolTrace = (name: string, label: string): void => {
        if (!answerMessage) answerMessage = renderer.addMessage('ai', '')
        let trace = answerMessage.querySelector('details.ai-tool-trace')
        if (!trace) {
          trace = document.createElement('details'); trace.className = 'ai-tool-trace'
          const summary = document.createElement('summary'); summary.textContent = '工具执行记录'
          trace.append(summary); answerMessage.prepend(trace)
        }
        const entry = document.createElement('div'); entry.textContent = `${name}：${label}`; trace.append(entry)
      }
      unsubscribe = window.api.onAiEvent(event => {
        if (event.requestId !== requestId || current !== state.generation) return
        // 响应可能先于主进程已发送的事件到达;结束后只补记工具记录,不再改写答案与状态。
        if (settled && event.type !== 'tool') return
        if (event.type === 'tool') {
          const label = event.state === 'running' ? '执行中' : event.state === 'done' ? '完成' : '失败'
          if (!settled) status.textContent = `${event.name}：${label}`
          appendToolTrace(event.name, label)
        } else if (event.type === 'stage') {
          const labels = { rewriting: '正在理解追问…', local: '正在检索本地文档…', web: '正在搜索网页…', answering: '正在生成回答…' }
          status.textContent = labels[event.stage]
          if (event.stage === 'local') void ragStatus.refresh()
        } else if (event.type === 'sources') sources = event.sources
        else if (event.type === 'web-status') status.textContent = webStatusLabel(event.status, sources)
        else if (event.type === 'delta') {
          partial += event.text
          if (!answerMessage) answerMessage = renderer.addMessage('ai', '')
          if (renderTimer === undefined) renderTimer = window.setTimeout(paint, 50)
        }
      })
      const result = await window.api.aiQuery({ ...config(), mode: mode.value as AnswerMode, useLocal: mode.value !== 'general' && scope.value === 'workspace' && elements.local.checked,
        context, requestId, question: text, history: state.turns.slice(-6) })
      settled = true
      if (current !== state.generation) return
      if (!result.ok) {
        markIncomplete('生成失败')
        question.value = text
        status.textContent = result.error
        return
      }
      const data: AiQueryResponse = result.value
      const turn: AiTurn = { question: text, answer: data.answer, sources: data.sources, webSearch: data.webSearch }
      state.turns.push(turn)
      state.turns = state.turns.slice(-30)
      if (!answerMessage) answerMessage = renderer.addMessage('ai', data.answer, data.sources)
      else renderer.answerBody(answerMessage.querySelector<HTMLElement>('.ai-answer')!, data.answer, data.sources)
      renderer.renderRetrieval(answerMessage, data.webSearch, data.sources)
      renderer.renderSources(answerMessage, data.sources)
      ragStatus.setOutcome(data)
      const saved = sessions.persist()
      if (data.learnedPreferences?.length) void profilePanel.refresh().catch(() => {})
      status.textContent = [
        data.retrievalMode === 'rag' ? '本地混合检索' : data.retrievalMode === 'keyword' ? '本地关键词检索' : '',
        ...data.notices, data.learnedPreferences?.length ? '已更新个人偏好，可在设置中撤销' : '', saved ? '' : '会话保存失败，本次仍可继续问答'
      ].filter(Boolean).join(' · ')
      if (data.retrievalQuery !== text) status.title = '本轮检索问题：' + data.retrievalQuery
    } catch (error) {
      settled = true
      if (current === state.generation) {
        markIncomplete('连接中断')
        question.value = text
        status.textContent = error instanceof Error ? error.message : '请求失败，请检查模型配置后重试'
      }
    } finally {
      // 不立即退订:等待响应之后才送达的尾随事件补记完成,下一轮提问开始时统一清理。
      if (unsubscribe) {
        const stopListening = unsubscribe
        retired.push(stopListening)
        window.setTimeout(() => {
          const index = retired.indexOf(stopListening)
          if (index >= 0) retired.splice(index, 1)
          stopListening()
        }, 1000)
      }
      if (renderTimer !== undefined) window.clearTimeout(renderTimer)
      if (current !== state.generation) {
        if (requestWorkspace === state.workspace) {
          markIncomplete('已停止')
          question.value = text
          status.textContent = '已停止，本轮未加入对话'
        }
      }
      setBusy(false)
      question.focus()
    }
  }

  function bind(): void {
    sendButton.addEventListener('click', () => void send())
    question.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        void send()
      }
    })
  }

  return { bind }
}
