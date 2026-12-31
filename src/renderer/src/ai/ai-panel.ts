/**
 * AI 面板装配层:连接 DOM 骨架、模型配置、会话、渲染与提问流程。
 * 具体职责分别位于 panel-*.ts、session-controller.ts、model-config.ts、send-flow.ts。
 */

import { createProfilePanel } from './profile-panel'
import { createRagStatus } from './rag-status'
import { loadAnswerMode, saveAnswerMode, type AnswerMode } from './web-status'
import { mountAiPanel } from './panel-elements'
import { createPanelRenderer } from './panel-render'
import { createPanelState, type AiPanelDeps } from './panel-state'
import { createModelConfig, modelLocation } from './model-config'
import { createSendFlow } from './send-flow'
import { createSessionController } from './session-controller'
import { baseName } from '../utils/path'

export function createAiPanel(container: HTMLElement, deps: AiPanelDeps): { workspaceChanged: (workspace: string) => void } {
  const elements = mountAiPanel(container)
  const state = createPanelState()
  const { status, mode, web, scope, unsaved, stopButton, sessionSelect } = elements

  const renderer = createPanelRenderer(elements.messages, status, deps)
  const ragStatus = createRagStatus(elements.ragStatus, () => state.workspace)
  window.addEventListener('pagehide', () => ragStatus.dispose(), { once: true })

  const sessions = createSessionController({
    exportContent: deps.exportContent,
    state,
    elements,
    renderer,
    clearOutcome: () => ragStatus.clearOutcome()
  })

  const profilePanel = createProfilePanel(elements.profile, next => {
    if (state.initialized && !state.privacy.persistHistory && next.persistHistory) sessions.mergeStored()
    state.privacy = next
    updateHints()
    if (state.initialized) sessions.persist()
  }, () => sessions.clearAll())

  function updateHints(): void {
    const cfg = modelConfig.config()
    const location = modelLocation(cfg)
    const missing = !cfg.model || (!cfg.apiKey && ['openrouter', 'siliconcloud'].includes(cfg.provider)) ||
      (cfg.provider === 'custom' && !cfg.baseUrl)
    const localOnly = state.privacy.localOnly
    const general = mode.value === 'general'
    web.checked = !localOnly && (mode.value === 'notes-web' || mode.value === 'auto')
    web.disabled = state.busy || localOnly
    scope.hidden = general
    elements.scopeLabel.hidden = !general
    elements.setup.hidden = !missing
    elements.unsavedLabel.hidden = general || scope.value === 'workspace'
    const workspace = !elements.local.checked ? '工作区检索已关闭' : state.workspace ? '工作区 · ' + baseName(state.workspace) : '未打开工作区，可选择当前文档或选区'
    elements.workspaceHint.hidden = general || scope.value !== 'workspace'
    elements.workspaceHint.textContent = workspace
    elements.workspaceHint.title = state.workspace && elements.local.checked ? state.workspace : workspace
    elements.modelHint.textContent = location + (missing ? '（待配置）' : ' · ' + elements.provider.selectedOptions[0].text)
    elements.modelHint.title = [cfg.model, '模型可接收问题、本轮资料、最近最多 6 轮问答和已启用的偏好。'].filter(Boolean).join('\n')
    const blocked = localOnly && (location !== '本机模型' || !['custom', 'ollama'].includes(cfg.provider) || mode.value === 'notes-web')
    elements.modeHint.textContent = blocked ? '仅本机模式将拦截此请求'
      : mode.value === 'notes-web' ? '每轮搜网页'
      : mode.value === 'auto' && !localOnly ? '按需搜网页'
      : '不搜网页'
    elements.modeHint.title = web.checked && !localOnly ? '检索词会发送给搜索引擎' : '网页搜索已关闭，模型仍会收到问答内容。'
  }

  function updateMode(persist = false): void {
    scope.disabled = state.busy || mode.value === 'general'
    if (mode.value === 'general') unsaved.checked = false
    updateHints()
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
    for (const starter of elements.starters) starter.disabled = value
    profilePanel.setBusy(value)
    elements.testButton.disabled = value || !state.initialized
    elements.saveButton.disabled = value || !state.initialized
    for (const input of [elements.provider, elements.model, elements.apiKey, elements.baseUrl, elements.local]) input.disabled = value
    web.disabled = value || state.privacy.localOnly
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
    updateHints()
    status.textContent = ''
    ragStatus.clearOutcome()
  }

  const modelConfig = createModelConfig({ elements, state, setBusy })
  modelConfig.bind()
  sessions.bind()

  elements.provider.addEventListener('change', updateHints)
  elements.local.addEventListener('change', updateHints)
  for (const input of [elements.model, elements.apiKey, elements.baseUrl]) input.addEventListener('input', updateHints)
  scope.addEventListener('change', () => {
    unsaved.checked = false
    updateHints()
    status.textContent = scope.value === 'selection' ? '发送时读取编辑器中选中的文字。' : ''
  })
  for (const starter of elements.starters) starter.addEventListener('click', () => {
    const { question } = elements
    const draft = [question.value, starter.dataset.prompt].filter(Boolean).join('\n')
    if (draft.length > question.maxLength) {
      status.textContent = '问题过长，请缩短后再添加。'
      return
    }
    // 示例只填充草稿。收窄到指定范围，不授权发送未保存内容，也不改写保存的回答模式。
    question.value = draft
    scope.value = starter.dataset.scope!
    mode.value = 'notes'
    unsaved.checked = false
    updateMode()
    status.textContent = scope.value === 'selection' ? '发送前请在文档中选中要对比的内容。' : ''
    question.focus()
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
      modelConfig.apply(cfg)
      mode.value = loadAnswerMode(cfg.useWeb)
      updateMode()
      syncWorkspace(ws)
    } catch { status.textContent = '初始化失败，请重新打开应用' }
    finally { state.initialized = true; setBusy(false) }
  })()
  return { workspaceChanged: syncWorkspace }
}
