import type { CharacterText } from './providers.ts'
import type { Capability, Category } from './routes.ts'

export type SetupChoice =
  | { readonly kind: 'writer'; readonly requiredFor: 'conversation'; readonly select: 'ask' }
  | { readonly kind: 'voice'; readonly optional: true; readonly language: string; readonly prefer: 'device' }
  | { readonly kind: 'portrait'; readonly optional: true; readonly pack: string }
  | { readonly kind: 'activity'; readonly optional: true; readonly pack: string; readonly start: 'external' }

export interface SetupDocument {
  readonly format: 'heysimp.setup'
  readonly version: 1
  readonly name: string
  readonly creator: string
  readonly character: CharacterText
  readonly capabilities: readonly SetupChoice[]
}

/** Header check only. M1 must parse and validate the entire record before use. */
export function hasSetupVersion(value: unknown): value is Pick<SetupDocument, 'format' | 'version'> {
  return typeof value === 'object' && value !== null && 'format' in value && value.format === 'heysimp.setup'
    && 'version' in value && value.version === 1
}

export interface ModuleManifest {
  readonly format: 'heysimp.module'
  readonly version: 1
  readonly publisherId: string
  readonly moduleId: string
  readonly edition: string
  readonly hostVersions: readonly number[]
  readonly capabilities: readonly (Capability | 'portrait')[]
  readonly assets: readonly string[]
  readonly access: readonly Category[]
}
