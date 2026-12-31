import type { AiDocumentContext, AiPrivacySettings, AiSource, AiTurn } from '@shared/ipc'

export interface AiPanelDeps {
  exportContent: (name: string, content: string) => Promise<boolean>
  getWorkspace: () => Promise<string | null>
  getContext: (kind: 'document' | 'selection', allowUnsaved: boolean) => Promise<AiDocumentContext>
  revealContext: (source: AiSource) => Promise<void>
}

export interface AiPanelState {
  workspace: string | null
  turns: AiTurn[]
  busy: boolean
  generation: number
  initialized: boolean
  privacy: AiPrivacySettings
}

export function createPanelState(): AiPanelState {
  return {
    workspace: null,
    turns: [],
    busy: false,
    generation: 0,
    initialized: false,
    privacy: { persistHistory: false, personalize: false, autoLearn: false, localOnly: false }
  }
}
