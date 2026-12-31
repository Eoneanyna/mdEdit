import { afterEach, expect, it, vi } from 'vitest'
import type { AiSource } from '@shared/ipc'
import type { EditorHandle } from '../editor/editor'
import { documentHash } from '../editor/citation'
import type { DocumentState } from '../state/document'
import type { TabManager } from './tab-manager'

const captured: { reveal?: (source: AiSource) => Promise<void> } = {}

vi.mock('../ai/ai-panel', () => ({
  createAiPanel: (_root: unknown, deps: { revealContext: (source: AiSource) => Promise<void> }) => {
    captured.reveal = deps.revealContext
    return {}
  }
}))

import { createAiPanelWiring } from './ai-panel-wiring'

const source: AiSource = {
  id: 1,
  type: 'context',
  title: '甲.md',
  path: 'D:/notes/甲.md',
  snippet: '重点',
  contextKind: 'document',
  dirty: false
}

function tab(id: string, name: string, path: string | null): TabManager['tabs'] extends () => readonly (infer T)[] ? T : never {
  return { id, name, path, dirty: false }
}

function wiring(active: string, activate: (id: string) => Promise<void>) {
  document.body.innerHTML = '<div id="ai-panel"></div>'
  const tabs = {
    tabs: () => [tab('a', '乙.md', 'D:/notes/乙.md'), tab('b', '甲.md', 'D:/notes/甲.md')],
    activeId: () => active,
    activate
  }
  const doc = { path: 'D:/notes/甲.md', name: '甲.md', dirty: false } as DocumentState
  const editor = {
    getMarkdown: () => '重点\n',
    revealSource: () => 'exact' as const
  } as unknown as EditorHandle
  createAiPanelWiring(editor, doc, () => {}, { tabs: tabs as unknown as TabManager, exportContent: vi.fn() })
}

it('activates the source tab before revealing a citation', async () => {
  const activate = vi.fn(async () => {})
  wiring('a', activate)
  await captured.reveal!({ ...source, documentHash: await documentHash('重点\n') })
  expect(activate).toHaveBeenCalledWith('b')
})

it('refuses a citation whose document is not open', async () => {
  const activate = vi.fn(async () => {})
  document.body.innerHTML = '<div id="ai-panel"></div>'
  const tabs = { tabs: () => [], activeId: () => null, activate }
  const doc = { path: null, name: '未命名.md', dirty: false } as DocumentState
  const editor = { getMarkdown: () => '', revealSource: () => 'exact' as const } as unknown as EditorHandle
  createAiPanelWiring(editor, doc, () => {}, { tabs: tabs as unknown as TabManager, exportContent: vi.fn() })

  await expect(captured.reveal!(source)).rejects.toThrow('尚未打开')
  expect(activate).not.toHaveBeenCalled()
})

afterEach(() => document.body.replaceChildren())
