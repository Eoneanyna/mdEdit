/**
 * AI 面板装配层:连接 DOM 骨架、模型配置、会话、渲染与提问流程。
 * 具体职责分别位于 panel-*.ts、session-controller.ts、model-config.ts、send-flow.ts。
 */

import type { AiConfig } from '@shared/ipc'
import { createProfilePanel } from './profile-panel'
import { createRagStatus } from './rag-status'
import { loadAnswerMode, saveAnswerMode, type AnswerMode } from './web-status'
import { mountAiPanel } from './panel-elements'
import { createPanelRenderer } from './panel-render'
import { createPanelState, type AiPanelDeps } from './panel-state'
import { createModelConfig } from './model-config'
import { createSendFlow } from './send-flow'
import { createSessionController } from './session-controller'

export function createAiPanel(container: HTMLElement, deps: AiPanelDeps): { workspaceChanged: (workspace: string) => void } {
  const elements = mountAiPanel(container)
  const state = createPanelState()
  const { status, mode, web, scope, unsaved, stopButton, sessionSelect } = elements

  const renderer = createPanelRenderer(elements.messages, status, deps)
  const ragStatus = createRagStatus(elements.ragStatus, () => state.workspace)
  window.addEventListener('pagehide', () => ragStatus.dispose(), { once: true })

  const sessions = createSessionController({
    state,
    elements,
    renderer,
    clearOutcome: () => ragStatus.clearOutcome()
  })

  const profilePanel = createProfilePanel(elements.profile, next => {
    if (state.initialized && !state.privacy.persistHistory && next.persistHistory) sessions.mergeStored()
    state.privacy = next
    if (state.initialized) sessions.persist()
  }, () => sessions.clearAll())

  function updateMode(persist = false): void {
    web.checked = mode.value === 'notes-web' || mode.value === 'auto'
    scope.disabled = state.busy || mode.value === 'general'
    elements.modeHint.textContent = mode.value === 'notes-web'
      ? '每轮联网搜索并筛选网页，与所选文档一起回答；检索问题会发送给搜索引擎。'
      : mode.value === 'auto' ? '助手按需检索、补查或反问；可能将查询发送到搜索引擎。仅本机模式下不会联网。' : mode.value === 'notes' ? '本轮只查文档，不联网。需要实时网络资料请选择“联网搜索＋文档”。' : '只使用模型知识，不联网、不检索文档。'
    if (persist && !saveAnswerMode(mode.value as AnswerMode)) status.textContent = '模式已切换，但保存失败，重启后需重新选择'
  }
  function setBusy(value: boolean): void {
    state.busy = value
    elements.sendButton.disabled = value || !state.initialized
    stopButton.hidden = !value
    elements.clearButton.disabled = value
    scope.disabled = value || mode.value === 'general'
    mode.disabled = value
    sessionSelect.disabled = value
    elements.sessionRename.disabled = value
    elements.sessionDelete.disabled = value
    elements.sessionExport.disabled = value
    profilePanel.setBusy(value)
    elements.testButton.disabled = value || !state.initialized
    elements.saveButton.disabled = value || !state.initialized
    for (const input of [elements.provider, elements.model, elements.apiKey, elements.baseUrl, elements.local, web]) input.disabled = value
    unsaved.disabled = value
    stopButton.disabled = false
    elements.sendButton.textContent = value ? '思考中…' : '发送'
  }
  function syncWorkspace(next: string | null): void {
    if (state.workspace === next && state.initialized) return
    if (state.busy) {
      state.generation++
      void window.api.cancelAiQuery()
    }
    state.workspace = next
    sessions.activate(next)
    elements.workspaceHint.textContent = state.workspace ? '工作区：' + state.workspace : '未打开工作区，可使用通用问答'
    status.textContent = ''
    ragStatus.clearOutcome()
  }

  const modelConfig = createModelConfig({ elements, state, setBusy })
  modelConfig.bind()
  sessions.bind()

  scope.addEventListener('change', () => {
    unsaved.checked = false
    elements.unsavedLabel.hidden = scope.value === 'workspace'
    status.textContent = scope.value === 'selection' ? '发送时读取编辑器选区；本轮只使用选区和可选网页资料。' : scope.value === 'document' ? '本轮只使用当前文档和可选网页资料。' : ''
  })
  mode.addEventListener('change', () => updateMode(true))
  web.addEventListener('change', () => { mode.value = web.checked ? 'notes-web' : 'notes'; updateMode(true) })
  stopButton.addEventListener('click', () => {
    state.generation++
    stopButton.disabled = true
    status.textContent = '正在停止…'
    void window.api.cancelAiQuery().catch(() => { status.textContent = '停止请求失败，请等待超时' })
  })

  const sendFlow = createSendFlow({
    deps,
    state,
    elements,
    renderer,
    sessions,
    profilePanel,
    ragStatus,
    config: modelConfig.config,
    setBusy,
    syncWorkspace
  })
  sendFlow.bind()

  void (async () => {
    try {
      const [cfg, ws] = await Promise.all([window.api.getAiConfig(), deps.getWorkspace(), profilePanel.load()])
      modelConfig.apply(cfg as AiConfig)
      mode.value = loadAnswerMode(cfg.useWeb)
      updateMode()
      syncWorkspace(ws)
      if (!cfg.model || (!cfg.apiKey && ['openrouter', 'siliconcloud'].includes(cfg.provider))) {
        elements.configBody.style.display = 'flex'
        elements.configToggle.setAttribute('aria-expanded', 'true')
      }
    } catch { status.textContent = '初始化失败，请重新打开应用' }
    finally { state.initialized = true; setBusy(false) }
  })()
  return { workspaceChanged: syncWorkspace }
}
