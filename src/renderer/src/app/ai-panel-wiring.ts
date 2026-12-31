/**
 * AI 面板与编辑器的接线:抽屉开关、文档上下文、引用定位。
 * 面板自身的渲染留在 ai/ai-panel.ts。
 */

import { createAiPanel } from '../ai/ai-panel'
import { createRewritePanel } from '../ai/rewrite-panel'
import { documentHash } from '../editor/citation'
import type { EditorHandle } from '../editor/editor'
import type { DocumentState } from '../state/document'
import { el } from './dom'
import type { TabManager } from './tab-manager'
import type { FileActions } from './file-actions'

export interface AiPanelWiring {
  toggle: (force?: boolean, page?: 'chat' | 'rewrite') => void
  panel: ReturnType<typeof createAiPanel>
}

export interface AiPanelWiringOptions {
  exportContent: FileActions['exportContent']
  tabs?: TabManager
}

export function createAiPanelWiring(
  editor: EditorHandle,
  doc: DocumentState,
  notify: (message: string) => void,
  options: AiPanelWiringOptions
): AiPanelWiring {
  const panel = createAiPanel(el('#ai-panel'), {
    exportContent: options.exportContent,
    getWorkspace: () => window.api.getWorkspacePath(),
    getContext: async (kind, allowUnsaved) => {
      const content = editor.getMarkdown()
      const dirty = doc.dirty || !doc.path
      if (dirty && !allowUnsaved) throw new Error('请先保存文档，或勾选“包含未保存内容”')
      const selection = editor.getSelection()
      if (kind === 'selection' && !selection.text.trim()) throw new Error('请先在编辑器中选中需要询问的文字')
      return { kind, name: doc.name, path: doc.path, content: kind === 'selection' ? selection.text : content,
        documentHash: await documentHash(content), dirty, allowUnsaved,
        ...(kind === 'selection' ? { selectionFrom: selection.from, selectionTo: selection.to } : {}) }
    },
    revealContext: async source => {
      // 来源文档已打开时自动切过去;没打开才提示用户先打开
      if (source.path && options.tabs) {
        const opened = options.tabs.tabs().find(tab => tab.path === source.path)
        if (!opened) {
          throw new Error(`该引用来自「${source.title}」，该文档尚未打开，请先打开后再定位引用`)
        }
        if (options.tabs.activeId() !== opened.id) await options.tabs.activate(opened.id)
      } else if (options.tabs) {
        // 未保存文档没有路径,按标签名找回对应的空白标签
        const opened = options.tabs.tabs().find(tab => tab.path === null && tab.name === source.title)
        if (opened && options.tabs.activeId() !== opened.id) await options.tabs.activate(opened.id)
      }
      if (source.path !== (doc.path || undefined)) {
        throw new Error('该引用来自当时的编辑快照；当前文档已切换，请切回原文档并重新提问')
      }
      if (source.title !== doc.name || source.documentHash !== await documentHash(editor.getMarkdown())) {
        throw new Error('该引用来自当时的编辑快照；文档内容已变化，请重新提问')
      }
      const match = editor.revealSource(source)
      if (match === 'missing') throw new Error('未找到引用片段，请重新提问')
      notify(match === 'exact' ? '已定位编辑快照中的引用' : '仅定位到部分内容，请核对引用')
    }
  })

  const drawer = document.querySelector<HTMLElement>('#ai-drawer')
  const close = document.querySelector<HTMLButtonElement>('#ai-drawer-close')
  const rewriteContainer = document.getElementById('rewrite-panel')
  const rewrite = rewriteContainer && options.tabs && createRewritePanel(rewriteContainer, editor, doc, options.tabs, () => {
    toggle(true, 'chat')
    if (el('#ai-config-body').hidden) el('#ai-config-toggle').click()
    el('#ai-provider').focus()
  }, notify)
  let open = false
  let editing = false
  const toggle = (force?: boolean, page: 'chat' | 'rewrite' = 'chat'): void => {
    open = force === undefined ? !open : force
    drawer?.classList.toggle('is-open', open)
    if (drawer) drawer.inert = !open
    document.getElementById('btn-ai')?.setAttribute('aria-expanded', String(open))
    const next = open && !!rewrite && page === 'rewrite'
    if (editing && !next) rewrite?.close()
    if (rewriteContainer) rewriteContainer.hidden = !next
    el('#ai-panel').hidden = next
    document.getElementById('ai-chat')?.setAttribute('aria-pressed', String(!next))
    document.getElementById('ai-rewrite')?.setAttribute('aria-pressed', String(next))
    if (next && !editing) void rewrite?.open()
    else if (open && !next) document.getElementById('ai-question')?.focus()
    else if (!open) editor.focus()
    editing = next
  }
  document.getElementById('ai-chat')?.addEventListener('click', () => toggle(true, 'chat'))
  document.getElementById('ai-rewrite')?.addEventListener('click', () => toggle(true, 'rewrite'))
  close?.addEventListener('click', () => toggle(false))

  return { toggle, panel }
}
