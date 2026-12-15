/**
 * AI 模型配置表单:供应商默认值、连接测试与保存。
 */
import type { AiConfig } from '@shared/ipc'
import type { AiPanelElements } from './panel-elements'
import type { AiPanelState } from './panel-state'

const DEFAULTS: Record<AiConfig['provider'], { baseUrl: string; model: string }> = {
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free' },
  siliconcloud: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3' },
  ollama: { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' },
  custom: { baseUrl: '', model: '' }
}

export function createModelConfig(options: {
  elements: AiPanelElements
  state: AiPanelState
  setBusy: (value: boolean) => void
}): { bind: () => void; config: () => AiConfig; apply: (config: AiConfig) => void } {
  const { elements, state, setBusy } = options
  const { provider, model, apiKey, baseUrl, local, web, status, connectionStatus, configToggle, configBody, sendButton, saveButton, testButton } = elements

  function config(): AiConfig {
    return { provider: provider.value as AiConfig['provider'], model: model.value.trim(), apiKey: apiKey.value.trim(),
      baseUrl: baseUrl.value.trim(), useLocal: local.checked, useWeb: web.checked }
  }
  function apply(next: AiConfig): void {
    provider.value = next.provider
    model.value = next.model
    apiKey.value = next.apiKey
    baseUrl.value = next.baseUrl
    local.checked = next.useLocal
    web.checked = next.useWeb
  }
  function bind(): void {
    configToggle.addEventListener('click', () => {
      const open = configBody.style.display === 'none'
      configBody.style.display = open ? 'flex' : 'none'
      configToggle.setAttribute('aria-expanded', String(open))
    })
    provider.addEventListener('change', () => {
      const defaults = DEFAULTS[provider.value as AiConfig['provider']]
      baseUrl.value = defaults.baseUrl
      model.value = defaults.model
      apiKey.value = ''
    })
    for (const input of [provider, model, apiKey, baseUrl]) input.addEventListener('input', () => {
      connectionStatus.textContent = '配置已修改，请重新测试；测试不会自动保存配置。'
    })
    testButton.addEventListener('click', () => { void (async () => {
      if (state.busy || !state.initialized) return
      const current = ++state.generation
      setBusy(true); sendButton.textContent = '测试中…'
      status.textContent = ''
      connectionStatus.textContent = '正在测试模型连接…'
      try {
        const result = await window.api.testAiConnection(config())
        if (current !== state.generation) { connectionStatus.textContent = '连接测试已停止'; return }
        connectionStatus.textContent = result.ok
          ? `连接成功：${result.value.model} · ${(result.value.latencyMs / 1000).toFixed(1)} 秒；可保存配置后提问。`
          : result.error + (provider.value === 'ollama' ? '。请确认 Ollama 已运行，且已下载此聊天模型。' : '。请检查模型名称、Key、接口地址及账户额度。')
      } catch { connectionStatus.textContent = '测试失败，请检查连接后重试' }
      finally { if (current !== state.generation) status.textContent = '连接测试已停止'; setBusy(false) }
    })() })
    saveButton.addEventListener('click', () => {
      void (async () => {
        saveButton.disabled = true
        try { await window.api.setAiConfig(config()); status.textContent = '配置已保存' }
        catch { status.textContent = '配置保存失败，请检查系统凭据存储和文件权限' }
        finally { saveButton.disabled = false }
      })()
    })
  }

  return { bind, config, apply }
}
