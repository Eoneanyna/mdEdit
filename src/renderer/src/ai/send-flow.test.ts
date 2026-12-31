/**
 * send-flow 的事件时序回归测试。
 *
 * 主进程的 ai:event 推送与 ai:query 的 IPC 响应走不同通道,响应可能先到,
 * 工具执行事件随后才到。这里用可控的 onAiEvent / aiQuery 复现该竞态,
 * 确认结束后到达的 tool 事件仍补记到工具执行记录中。
 */
import { afterEach, expect, it, vi } from 'vitest'
import type { AiConfig, AiQueryEvent, AiQueryResponse, Result, RendererApi } from '@shared/ipc'
import { mountAiPanel } from './panel-elements'
import { createPanelRenderer } from './panel-render'
import { createPanelState } from './panel-state'
import { createSendFlow } from './send-flow'

const config: AiConfig = { provider: 'custom', model: 'test-model', apiKey: '', baseUrl: '', useLocal: false, useWeb: false }
const response: AiQueryResponse = { answer: '回答正文', sources: [], retrievalQuery: '问题', retrievalMode: 'none', notices: [] }

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function setup(): {
  trace: () => string[]
  emit: (event: AiQueryEvent) => void
  send: () => void
  requestId: () => string
  settle: (result: Result<AiQueryResponse>) => void
  answerText: () => string
} {
  const container = document.createElement('div')
  document.body.append(container)
  const elements = mountAiPanel(container)
  const state = createPanelState()
  state.initialized = true
  elements.sendButton.disabled = false
  elements.question.value = '问题'

  let handler: ((event: AiQueryEvent) => void) | undefined
  let resolveQuery: ((value: Result<AiQueryResponse>) => void) | undefined
  let requestId = ''

  window.api = {
    onAiEvent: (next: (event: AiQueryEvent) => void) => {
      handler = next
      return () => { if (handler === next) handler = undefined }
    },
    aiQuery: (request: { requestId?: string }) => {
      requestId = request.requestId ?? ''
      return new Promise<Result<AiQueryResponse>>(resolve => { resolveQuery = resolve })
    }
  } as unknown as RendererApi

  const deps = {
    exportContent: vi.fn(),
    getWorkspace: async () => null,
    getContext: async () => { throw new Error('本用例不使用文档上下文') },
    revealContext: async () => {}
  }
  const renderer = createPanelRenderer(elements.messages, elements.status, deps)
  const sendFlow = createSendFlow({
    deps,
    state,
    elements,
    renderer,
    sessions: { bind: () => {}, display: () => {}, persist: () => true, activate: () => {}, mergeStored: () => {}, clearAll: () => {} },
    profilePanel: { setBusy: () => {}, refresh: async () => {}, load: async () => {} } as never,
    ragStatus: { refresh: async () => {}, setOutcome: () => {}, clearOutcome: () => {}, dispose: () => {} },
    config: () => config,
    setBusy: value => { state.busy = value },
    syncWorkspace: workspace => { state.workspace = workspace }
  })
  sendFlow.bind()

  return {
    trace: () => Array.from(elements.messages.querySelectorAll('details.ai-tool-trace div')).map(node => node.textContent ?? ''),
    emit: event => handler?.(event),
    send: () => elements.sendButton.click(),
    requestId: () => requestId,
    settle: result => resolveQuery?.(result),
    answerText: () => elements.messages.querySelector('.ai-answer')?.textContent ?? ''
  }
}

it('records a tool event that arrives after the aiQuery response settled', async () => {
  vi.useFakeTimers()
  const flow = setup()
  flow.send()
  await vi.advanceTimersByTimeAsync(0)

  const requestId = flow.requestId()
  expect(requestId).toBeTruthy()
  expect(flow.trace()).toEqual([])

  // IPC 响应先到,整轮回答与状态已经落定。
  flow.settle({ ok: true, value: response })
  await vi.advanceTimersByTimeAsync(0)
  expect(flow.answerText()).toContain('回答正文')
  expect(flow.trace()).toEqual([])

  // 工具完成事件随后才从另一条通道到达:旧实现在 finally 中立即退订会丢掉它。
  flow.emit({ requestId, type: 'tool', name: 'search_local', state: 'done' })
  expect(flow.trace()).toContain('search_local：完成')

  // 结束后只补记工具记录,不改写已经落定的回答内容。
  expect(flow.answerText()).toContain('回答正文')
})

it('stops listening to late tool events after the one-second tail window', async () => {
  vi.useFakeTimers()
  const flow = setup()
  flow.send()
  await vi.advanceTimersByTimeAsync(0)
  const requestId = flow.requestId()
  flow.settle({ ok: true, value: response })
  await vi.advanceTimersByTimeAsync(0)

  await vi.advanceTimersByTimeAsync(1000)
  flow.emit({ requestId, type: 'tool', name: 'late_tool', state: 'done' })
  expect(flow.trace()).toEqual([])
})
