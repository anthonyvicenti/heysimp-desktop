import type { ModuleDraft } from './modules.ts'

export type StudioAction =
  | { type: 'create' | 'window' | 'blank' | 'leave' | 'apply' | 'reject' | 'project' }
  | { type: 'open'; draftId: string }
  | { type: 'remix'; installationId: string }
  | { type: 'save'; draft: ModuleDraft }
  | { type: 'prepare'; client: 'Claude Code' | 'Codex' }
  | { type: 'publish' | 'export' | 'return' | 'skill' | 'close'; draftId: string; revision: number }

export interface StudioView {
  drafts: { id: string; title: string; revision: number }[]
  draft?: ModuleDraft
  panel?: 'client' | 'brief' | 'review'
  message?: string
  error?: string
  change?: { changes: string[]; errors: string[]; canApply: boolean }
}
