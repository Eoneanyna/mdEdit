import { afterEach, expect, it, vi } from 'vitest'
import type { AiConfig, RendererApi } from '@shared/ipc'
import { createAiPanel } from './ai-panel'
import { saveAnswerMode, loadAnswerMode } from './web-status'

const config: AiConfig = {
  provider: 'openrouter', model: 'test', apiKey: '', baseUrl: '', useLocal: true, useWeb: false
}
const oldApi = window.api
const field = <T extends HTMLElement>(id: string): T => document.querySelector<T>('#' + id)!
function select(id: string, value: string): void {
  const el = field<HTMLSelectElement>(id)
  el.value = value
  el.dispatchEvent(new Event('change'))
}

async function mount(localOnly = false) {
  const aiQuery = vi.fn()
  window.api = {
    getAiConfig: async () => config,
    getAiProfile: async () => ({
      markdown: '', canUndo: false, path: 'preferences.md',
      privacy: { localOnly, persistHistory: false, autoLearn: false, personalize: false }
    }),
    getRagStatus: async () => ({ available: false }),
    aiQuery
  } as unknown as RendererApi
  const container = document.createElement('div')
  document.body.append(container)
  createAiPanel(container, {
    exportContent: vi.fn(),
    getWorkspace: async () => 'D:/notes',
    getContext: vi.fn(),
    revealContext: vi.fn()
  })
  await vi.waitFor(() => expect(field<HTMLButtonElement>('ai-send').disabled).toBe(false))
  return aiQuery
}

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'))
  window.api = oldApi
  localStorage.clear()
  document.body.replaceChildren()
})

it('fills editable prompts without sending, overwriting drafts or sharing unsaved text', async () => {
  saveAnswerMode('notes-web')
  const aiQuery = await mount()
  const draft = field<HTMLTextAreaElement>('ai-question')
  const unsaved = field<HTMLInputElement>('ai-unsaved')
  select('ai-scope', 'document')
  unsaved.checked = true
  draft.value = '请保持简短。'
  document.querySelector<HTMLButtonElement>('.ai-starter[data-scope="selection"]')!.click()
  expect(draft.value).toMatch(/^请保持简短。\n.*对比/)
  expect(document.activeElement).toBe(draft)
  expect(field<HTMLSelectElement>('ai-scope').value).toBe('selection')
  expect(field<HTMLSelectElement>('ai-mode').value).toBe('notes')
  expect(unsaved.checked).toBe(false)
  expect(loadAnswerMode(false)).toBe('notes-web')
  expect(aiQuery).not.toHaveBeenCalled()
})

it('makes setup reachable and distinguishes model location from web search', async () => {
  await mount()
  const modelHint = field('ai-model-hint')
  const modeHint = field('ai-mode-hint')
  expect(field('ai-config-body').hidden).toBe(true)
  expect(field('ai-setup').hidden).toBe(false)
  field('ai-setup').click()
  expect(field('ai-config-body').hidden).toBe(false)
  expect(field('ai-config-toggle').getAttribute('aria-expanded')).toBe('true')
  expect(modelHint.textContent).toContain('云端模型')
  expect(modeHint.textContent).toContain('按需搜网页')
  select('ai-mode', 'general')
  expect(field('ai-scope').hidden).toBe(true)
  expect(field('ai-unsaved-label').hidden).toBe(true)
  expect(modeHint.textContent).toBe('不搜网页')
  select('ai-provider', 'ollama')
  expect(modelHint.textContent).toContain('本机模型')
  expect(field('ai-setup').hidden).toBe(true)
  const endpoint = field<HTMLInputElement>('ai-baseurl')
  endpoint.value = 'https://models.example.test/v1'
  endpoint.dispatchEvent(new Event('input'))
  expect(modelHint.textContent).toContain('远程模型')
  expect(modeHint.textContent).toBe('不搜网页')
})

it('reflects local-only restrictions on both the model and the selected mode', async () => {
  await mount(true)
  const hint = field('ai-mode-hint')
  expect(hint.textContent).toContain('仅本机模式')
  expect(field<HTMLInputElement>('ai-web').checked).toBe(false)
  expect(field<HTMLInputElement>('ai-web').disabled).toBe(true)
  select('ai-provider', 'ollama')
  expect(hint.textContent).toBe('不搜网页')
  select('ai-mode', 'notes-web')
  expect(hint.textContent).toContain('仅本机模式')
})
