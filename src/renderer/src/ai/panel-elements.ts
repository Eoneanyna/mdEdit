/**
 * AI 面板的 DOM 骨架与元素索引。
 * 这里只负责结构与类型化引用,不包含业务行为。
 */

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
  scope: HTMLSelectElement
  unsaved: HTMLInputElement
  sessionSelect: HTMLSelectElement
  mode: HTMLSelectElement
  profile: HTMLElement
  ragStatus: HTMLElement
  workspaceHint: HTMLElement
  modeHint: HTMLElement
  unsavedLabel: HTMLElement
  sessionRename: HTMLButtonElement
  sessionDelete: HTMLButtonElement
  sessionExport: HTMLButtonElement
}

export function mountAiPanel(container: HTMLElement): AiPanelElements {
  container.innerHTML = `
    <div class="ai-panel">
      <div class="ai-panel__controls">
      <div class="ai-panel__config-header">
        <button class="ai-btn" id="ai-config-toggle" type="button" aria-expanded="false">配置</button>
        <button class="ai-btn" id="ai-clear" type="button">新对话</button>
      </div>
      <div class="ai-panel__config" id="ai-config-body" style="display:none">
        <div class="ai-panel__privacy" id="ai-setup-hint">① 选择模型服务，填写模型与 Key（Ollama 可留空） ② 测试连接并保存 ③ 打开笔记文件夹提问</div>
        <select class="ai-select" id="ai-provider" aria-label="模型供应商">
          <option value="openrouter">OpenRouter</option><option value="siliconcloud">SiliconCloud</option>
          <option value="ollama">Ollama</option><option value="custom">自定义</option>
        </select>
        <input class="ai-input" id="ai-model" aria-label="模型名称" placeholder="模型名称，如 openrouter/free" />
        <input class="ai-input" id="ai-key" type="password" aria-label="API Key" placeholder="API Key（Ollama 可留空）" autocomplete="off" />
        <input class="ai-input" id="ai-baseurl" aria-label="Base URL" placeholder="Base URL" />
        <div class="ai-panel__row">
          <label class="ai-check"><input type="checkbox" id="ai-local" checked />检索本地文档</label>
          <label class="ai-check"><input type="checkbox" id="ai-web" />检索网页</label>
          <button class="ai-btn" id="ai-savecfg" type="button">保存配置</button>
          <button class="ai-btn" id="ai-test-connection" type="button">测试连接</button>
        </div>
        <div class="ai-panel__privacy">连接测试仅发送固定的“回复 OK”请求，不附带笔记、会话或偏好；云端测试可能产生少量费用，最长等待 15 秒。</div>
        <div class="ai-panel__privacy" id="ai-connection-status" role="status" aria-live="polite"></div>
        <div class="ai-panel__privacy">安装包内置轻量检索，无需 Python。选择模型并保存 Key，或连接本机 Ollama 即可开始。云端模型会接收问题、偏好、最近 6 轮问答及本轮资料。未保存内容仅在勾选后发送。会话与偏好以明文保存在本机，不会写回笔记。</div>
      </div>
      <div class="ai-session-row"><select class="ai-select" id="ai-session" aria-label="历史会话"></select><button class="ai-btn" id="ai-session-rename">改名</button><button class="ai-btn" id="ai-session-delete">删除</button><button class="ai-btn" id="ai-session-export">导出</button></div>
      <div id="ai-profile"></div>
      <div class="ai-panel__hint" id="ai-workspace-hint"></div>
      <div class="ai-scope-row">
        <label for="ai-scope">范围</label>
        <select class="ai-select" id="ai-scope" aria-label="问答范围">
          <option value="workspace">工作区文档</option><option value="document">当前文档</option><option value="selection">当前选区</option>
        </select>
        <label class="ai-check" id="ai-unsaved-label" hidden><input type="checkbox" id="ai-unsaved" />包含未保存内容</label>
      </div>
      <div id="ai-rag-status"></div>
      </div>
      <select class="ai-select" id="ai-mode" aria-label="回答模式"><option value="auto">智能助手（按需调用工具）</option><option value="notes">笔记问答（不联网）</option><option value="notes-web">联网搜索＋文档（每轮实时检索）</option><option value="general">通用问答（不联网）</option></select>
      <div class="ai-panel__privacy" id="ai-mode-hint"></div>
      <div class="ai-panel__messages" id="ai-messages" role="log" aria-label="问答记录"></div>
      <div class="ai-panel__status" id="ai-status" role="status" aria-live="polite"></div>
      <div class="ai-panel__input">
        <textarea class="ai-textarea" id="ai-question" aria-label="问题" maxlength="4000" placeholder="询问文档，也可以继续追问；Shift+Enter 换行"></textarea>
        <button class="ai-btn" id="ai-stop" type="button" hidden>停止</button>
        <button class="ai-btn ai-btn--primary" id="ai-send" type="button" disabled>发送</button>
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
    scope: el<HTMLSelectElement>('ai-scope'),
    unsaved: el<HTMLInputElement>('ai-unsaved'),
    sessionSelect: el<HTMLSelectElement>('ai-session'),
    mode: el<HTMLSelectElement>('ai-mode'),
    profile: el('ai-profile'),
    ragStatus: el('ai-rag-status'),
    workspaceHint: el('ai-workspace-hint'),
    modeHint: el('ai-mode-hint'),
    unsavedLabel: el('ai-unsaved-label'),
    sessionRename: el<HTMLButtonElement>('ai-session-rename'),
    sessionDelete: el<HTMLButtonElement>('ai-session-delete'),
    sessionExport: el<HTMLButtonElement>('ai-session-export')
  }
}
