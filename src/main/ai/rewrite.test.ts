// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import type { AiConfig } from '@shared/ipc'
import { DEFAULT_PRIVACY } from './profile'
vi.mock('./providers/openai-compat', () => ({ callOpenAICompat: vi.fn() }))
import { callOpenAICompat } from './providers/openai-compat'
import { readSuggestions, rewriteSelection } from './rewrite'

const target = { provider: 'custom', model: 'model', baseUrl: 'http://localhost:8181/v1' } as const
const config: AiConfig = { ...target, apiKey: '', useLocal: true, useWeb: true }
const input = { target, instruction: '精简', paragraphs: ['周六上午开门。', '小店的门是蓝色的。'] }
afterEach(() => vi.resetAllMocks())

it('只发送选区和要求，不沿用历史、上下文、偏好和网络检索', async () => {
  const extra = { history: [{ question: '秘密', answer: '秘密' }], context: { name: '秘密' }, path: '秘密' }
  vi.mocked(callOpenAICompat).mockResolvedValue('{"paragraphs":["周六上午开门。","小店有扇蓝门。"]}')
  const answer = await rewriteSelection({ ...input, ...extra }, { ...config, ...extra }, DEFAULT_PRIVACY)
  expect(answer[1]).toBe('小店有扇蓝门。')
  const args = vi.mocked(callOpenAICompat).mock.calls[0]
  expect(JSON.stringify(args)).not.toContain('秘密')
  expect(args[0]).toMatchObject({ history: [], mode: 'general', useLocal: false, useWeb: false })
  expect(JSON.parse(args[2])).toEqual({ instruction: input.instruction, paragraphs: input.paragraphs })
})

it('仅本机模式拒绝远程模型，显示的目的地变化时不自动改用新模型', async () => {
  const remote = { ...target, baseUrl: 'https://example.org' }
  const settings = { ...config, ...remote }
  await expect(rewriteSelection(input, settings, DEFAULT_PRIVACY)).rejects.toThrow('设置已变化')
  await expect(rewriteSelection({ ...input, target: remote }, settings, { ...DEFAULT_PRIVACY, localOnly: true }))
    .rejects.toThrow('仅本机')
  expect(callOpenAICompat).not.toHaveBeenCalled()
})

it('不接受空、越界或含换行的选区', async () => {
  for (const paragraphs of [[], [' '], ['a\nb'], ['文'.repeat(6001)], Array(65).fill('一')]) {
    await expect(rewriteSelection({ ...input, paragraphs }, config, DEFAULT_PRIVACY)).rejects.toThrow()
  }
  await expect(rewriteSelection({ ...input, instruction: ' ' }, config, DEFAULT_PRIVACY)).rejects.toThrow()
  expect(callOpenAICompat).not.toHaveBeenCalled()
})

it('解析常见 JSON 围栏，拒绝段数错配、空段、换行和异常输出', () => {
  expect(readSuggestions('```json\n{"paragraphs":["甲","乙"]}\n```', 2)).toEqual(['甲', '乙'])
  for (const output of ['[null]', '[]', '[""]', '["1","2"]', '["a\\nb"]', '说明 ["甲"]', '{}', '["' + 'a'.repeat(12001) + '"]']) {
    expect(() => readSuggestions(output, 1)).toThrow('原文未改动')
  }
})

it('取消时丢弃迟到的模型结果', async () => {
  const controller = new AbortController()
  vi.mocked(callOpenAICompat).mockImplementation(async () => { controller.abort(); return '["甲","乙"]' })
  await expect(rewriteSelection(input, config, DEFAULT_PRIVACY, controller.signal)).rejects.toThrow()
  await expect(rewriteSelection(input, config, DEFAULT_PRIVACY, controller.signal)).rejects.toThrow()
  expect(callOpenAICompat).toHaveBeenCalledTimes(1)
})
