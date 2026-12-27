/**
 * AI 面板的 DOM 骨架与元素索引。
 * 这里只负责结构与类型化引用,不包含业务行为。
 */

import { icon } from '../ui/icons'

export interface AiPanelElements {
  el: <T extends HTMLElement>(id: string) => T
  provider: HTMLSelectElement
  model: HTMLInputElement
  apiKey: HTMLInputElement
  baseUrl: HTMLInputElement
  local: HTMLInputElement
  web: HTMLInputElement
  messages: HTMLElement
  status: HTMLElement
  question: HTMLTextAreaElement
  sendButton: HTMLButtonElement
  stopButton: HTMLButtonElement
  clearButton: HTMLButtonElement
  saveButton: HTMLButtonElement
  testButton: HTMLButtonElement
  connectionStatus: HTMLElement
  configToggle: HTMLButtonElement
  configBody: HTMLElement
  setup: HTMLButtonElement
  starters: HTMLButtonElement[]
  scope: HTMLSelectElement
  unsaved: HTMLInputElement
  sessionSelect: HTMLSelectElement
  mode: HTMLSelectElement
  profile: HTMLElement
  ragStatus: HTMLElement
  workspaceHint: HTMLElement
  modeHint: HTMLElement
  modelHint: HTMLElement
  scopeLabel: HTMLElement
  unsavedLabel: HTMLElement
  sessionRename: HTMLButtonElement
  sessionDelete: HTMLButtonElement
  sessionExport: HTMLButtonElement
}

export function mountAiPanel(container: HTMLElement): AiPanelElements {
  container.innerHTML = `
    <div class="ai-panel">
      <div class="ai-panel__controls">
        <div class="ai-session-row">
          <select class="ai-select" id="ai-session" aria-label="历史会话"></select>
          <button class="ai-btn ai-icon" id="ai-session-rename" type="button" title="重命名会话" aria-label="重命名会话">${icon('rename')}</button>
          <button class="ai-btn ai-icon" id="ai-session-export" type="button" title="导出会话为 Markdown" aria-label="导出会话为 Markdown">${icon('download')}</button>
          <button class="ai-btn ai-icon" id="ai-session-delete" type="button" title="删除当前会话" aria-label="删除当前会话">${icon('trash')}</button>
          <button class="ai-btn" id="ai-clear" type="button">${icon('plus')}新对话</button>
        </div>
        <div class="ai-panel__tools">
          <button class="ai-btn" id="ai-config-toggle" type="button" aria-controls="ai-config-body" aria-expanded="false">${icon('sliders')}模型配置</button>
          <div id="ai-profile"></div>
          <div id="ai-rag-status"></div>
        </div>
        <div class="ai-panel__config" id="ai-config-body" hidden>
          <div class="ai-panel__privacy" id="ai-setup-hint">选择模型服务，测试连接后保存配置。Ollama 需要在本机运行，API Key 可留空。</div>
          <label>服务<select class="ai-select" id="ai-provider" aria-label="模型供应商">
            <option value="openrouter">OpenRouter</option><option value="siliconcloud">SiliconCloud</option>
            <option value="ollama">Ollama</option><option value="custom">自定义</option>
          </select></label>
          <label>模型<input class="ai-input" id="ai-model" aria-label="模型名称" placeholder="如 openrouter/free" /></label>
          <label>API Key<input class="ai-input" id="ai-key" type="password" aria-label="API Key" placeholder="输入密钥" autocomplete="off" /></label>
          <label>接口地址<input class="ai-input" id="ai-baseurl" aria-label="Base URL" placeholder="Base URL" /></label>
          <div class="ai-panel__row">
            <label class="ai-check"><input type="checkbox" id="ai-local" checked />检索工作区文档</label>
            <label class="ai-check"><input type="checkbox" id="ai-web" />允许搜索网页</label>
          </div>
          <div class="ai-panel__row">
            <button class="ai-btn" id="ai-test-connection" type="button">测试连接</button>
            <button class="ai-btn ai-btn--primary" id="ai-savecfg" type="button">保存配置</button>
          </div>
          <div class="ai-panel__privacy" id="ai-connection-status" role="status" aria-live="polite"></div>
          <div class="ai-panel__privacy">测试仅发送“回复 OK”，不附带笔记、会话或偏好。最长等待 15 秒，云端测试可能产生少量费用。</div>
          <div class="ai-panel__privacy">提问时，模型会收到问题、最近最多 6 轮问答、本轮资料和已启用的偏好。网页搜索会将检索词发送给搜索引擎。会话与偏好以明文保存在本机。</div>
        </div>
      </div>
      <div class="ai-panel__messages" id="ai-messages" role="log" aria-label="问答记录"></div>
      <div class="ai-empty">
        <div class="ai-empty__intro">
          ${icon('documentSpark')}
          <h2>从文档开始</h2>
        </div>
        <p>选择一项填入问题，确认后再发送。</p>
        <button type="button" class="ai-starter" data-scope="document" data-prompt="请用三点概括当前文档的主要内容，并标明原文依据。">${icon('summary')}总结当前文档</button>
        <button type="button" class="ai-starter" data-scope="document" data-prompt="请从当前文档提取待办事项，列出负责人和截止日期。缺少的信息标为待确认。">${icon('tasks')}提取文档中的待办</button>
        <button type="button" class="ai-starter" data-scope="selection" data-prompt="请用表格对比所选内容中的方案，列出各自的优点、限制和适用场景。">${icon('compare')}对比选区中的方案</button>
        <button type="button" class="ai-btn" id="ai-setup" hidden>连接云端模型或本机 Ollama ${icon('chevron')}</button>
      </div>
      <div class="ai-compose">
        <div class="ai-panel__status" id="ai-status" role="status" aria-live="polite"></div>
        <div class="ai-panel__row">
          <select class="ai-select" id="ai-mode" aria-label="回答模式" aria-describedby="ai-mode-hint">
            <option value="auto">智能助手</option><option value="notes">笔记问答</option>
            <option value="notes-web">笔记与网页</option><option value="general">通用问答</option>
          </select>
          <select class="ai-select" id="ai-scope" aria-label="问答范围" aria-describedby="ai-workspace-hint">
            <option value="workspace">工作区文档</option><option value="document">当前文档</option><option value="selection">当前选区</option>
          </select>
          <span id="ai-scope-label" hidden>不使用文档</span>
        </div>
        <div class="ai-panel__hint" id="ai-workspace-hint"></div>
        <label class="ai-check" id="ai-unsaved-label" hidden><input type="checkbox" id="ai-unsaved" />包含未保存内容</label>
        <div class="ai-panel__hint" aria-live="polite"><span id="ai-model-hint"></span><span id="ai-mode-hint"></span></div>
        <div class="ai-panel__input">
          <textarea class="ai-textarea" rows="2" id="ai-question" aria-label="问题" maxlength="4000" placeholder="输入问题，或继续追问…" aria-describedby="ai-model-hint ai-mode-hint ai-key-hint"></textarea>
          <div class="ai-panel__row">
            <span id="ai-key-hint">Shift + Enter 换行</span>
            <button class="ai-btn" id="ai-stop" type="button" hidden>停止</button>
            <button class="ai-btn ai-btn--primary" id="ai-send" type="button" disabled>发送</button>
          </div>
        </div>
      </div>
    </div>`
  const el = <T extends HTMLElement>(id: string): T => container.querySelector<T>('#' + id)!
  return {
    el,
    provider: el<HTMLSelectElement>('ai-provider'),
    model: el<HTMLInputElement>('ai-model'),
    apiKey: el<HTMLInputElement>('ai-key'),
    baseUrl: el<HTMLInputElement>('ai-baseurl'),
    local: el<HTMLInputElement>('ai-local'),
    web: el<HTMLInputElement>('ai-web'),
    messages: el('ai-messages'),
    status: el('ai-status'),
    question: el<HTMLTextAreaElement>('ai-question'),
    sendButton: el<HTMLButtonElement>('ai-send'),
    stopButton: el<HTMLButtonElement>('ai-stop'),
    clearButton: el<HTMLButtonElement>('ai-clear'),
    saveButton: el<HTMLButtonElement>('ai-savecfg'),
    testButton: el<HTMLButtonElement>('ai-test-connection'),
    connectionStatus: el('ai-connection-status'),
    configToggle: el<HTMLButtonElement>('ai-config-toggle'),
    configBody: el('ai-config-body'),
    setup: el<HTMLButtonElement>('ai-setup'),
    starters: Array.from(container.querySelectorAll<HTMLButtonElement>('.ai-starter')),
    scope: el<HTMLSelectElement>('ai-scope'),
    unsaved: el<HTMLInputElement>('ai-unsaved'),
    sessionSelect: el<HTMLSelectElement>('ai-session'),
    mode: el<HTMLSelectElement>('ai-mode'),
    profile: el('ai-profile'),
    ragStatus: el('ai-rag-status'),
    workspaceHint: el('ai-workspace-hint'),
    modeHint: el('ai-mode-hint'),
    modelHint: el('ai-model-hint'),
    scopeLabel: el('ai-scope-label'),
    unsavedLabel: el('ai-unsaved-label'),
    sessionRename: el<HTMLButtonElement>('ai-session-rename'),
    sessionDelete: el<HTMLButtonElement>('ai-session-delete'),
    sessionExport: el<HTMLButtonElement>('ai-session-export')
  }
}
