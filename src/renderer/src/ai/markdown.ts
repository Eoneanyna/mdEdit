import type { AiSource } from '@shared/ipc'
import { renderMarkdown } from '../ui/markdown'

/** 模型生成的相对链接不具有读取本机文档的能力。 */
export function renderAnswer(target: HTMLElement, markdown: string, citations?: {
  sources: AiSource[]
  open: (source: AiSource) => void
}): void {
  renderMarkdown(target, markdown, { citations })
}
