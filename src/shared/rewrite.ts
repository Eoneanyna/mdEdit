import type { AiConfig } from './ipc'

export const MAX_REWRITE_PARAGRAPHS = 64
export const MAX_REWRITE_LENGTH = 6000
export const MAX_INSTRUCTION_LENGTH = 500

export interface RewriteRequest {
  instruction: string
  paragraphs: string[]
  // 仅供主进程核对界面显示的目的地。实际凭据和端点从已保存的设置中读取。
  target: Pick<AiConfig, 'provider' | 'model' | 'baseUrl'>
}

export function checkParagraphs(value: unknown, limit = MAX_REWRITE_LENGTH): asserts value is string[] {
  if (!Array.isArray(value) || !value.length) throw new Error('请先在正文中选中文字')
  if (value.length > MAX_REWRITE_PARAGRAPHS) throw new Error('每次最多改写 ' + MAX_REWRITE_PARAGRAPHS + ' 段')
  let length = 0
  for (const part of value) {
    if (typeof part !== 'string' || !part.trim() || /[\u0000-\u0008\u000a-\u001f\u007f\u2028\u2029]/.test(part)) {
      throw new Error('请仅选取含有正文的段落')
    }
    length += part.length
    if (length > limit) throw new Error('选区不能超过 ' + limit + ' 个字符')
  }
}
