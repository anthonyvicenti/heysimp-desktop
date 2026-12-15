import type { Offer } from '../../contracts/index.ts'

export type LibraryOperation = 'activate' | 'disable' | 'remove' | 'rollback' | 'restore'
export type ImportMode = 'standard' | 'character' | 'text'

export type LibraryIntent =
  | { readonly type: 'import' | 'share' | 'backup' }
  | { readonly type: 'review'; readonly moduleId: string; readonly operation: LibraryOperation }
  | { readonly type: 'confirm'; readonly previewId: string; readonly mode: ImportMode; readonly grants: readonly string[] }
  | { readonly type: 'alternative'; readonly previewId: string; readonly choiceId: string }
  | { readonly type: 'cancel'; readonly previewId: string }

export interface LibraryModule {
  readonly id: string
  readonly name: string
  readonly publisher: string
  readonly edition: string
  readonly capabilities: readonly string[]
  readonly enabled: boolean
  readonly origin?: 'direct' | 'catalog' | 'local'
  readonly canActivate?: boolean
  readonly canRestore?: boolean
  readonly canRollback?: boolean
}

export interface LibraryPermission {
  readonly id: string
  readonly label: string
  readonly reason: string
  readonly optional?: boolean
  readonly denied?: boolean
}

/** The host retains the exact document and the allowed actions behind this preview's opaque ID. */
export interface LibraryPreview {
  readonly id: string
  readonly kind: 'install' | 'update' | 'share' | LibraryOperation
  readonly name: string
  readonly summary: string
  readonly canConfirm: boolean
  readonly characterOnly?: boolean
  readonly textOnly?: boolean
  readonly compatibility?: string
  readonly dependencies?: readonly string[]
  readonly downloadBytes?: number
  readonly destinations?: readonly string[]
  readonly permissions?: readonly LibraryPermission[]
  readonly changes?: readonly string[]
  readonly offers?: readonly Offer[]
  readonly alternatives?: readonly { id: string; label: string }[]
  readonly affectedScenes?: readonly string[]
  readonly retained?: readonly string[]
  readonly fields?: readonly string[]
}

export interface LibraryState {
  readonly catalog: 'available' | 'unavailable'
  readonly installed: readonly LibraryModule[]
  readonly preview?: LibraryPreview
}
