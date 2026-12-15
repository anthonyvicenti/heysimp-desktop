import type { CharacterText, FreshRequest, BoundRequest, Pair, PlaybackEvent, VoiceSelection, Writer } from './providers.ts'
import type { Category, Destination, Grant } from './routes.ts'

export interface Character extends CharacterText {
  readonly id: string
  readonly portrait?: string
  readonly archived?: boolean
}

export interface Pin {
  readonly id: string
  readonly text: string
  readonly approved: boolean
}

export type Transfer =
  | { readonly kind: 'none' }
  | { readonly kind: 'range'; readonly from: number; readonly to: number }
  | { readonly kind: 'recap'; readonly text: string }

export interface WriterBinding {
  readonly id: string
  readonly mode: 'fresh' | 'bound'
  readonly destination: Destination
  /** Only exchanges from this sequence onward belong to this selection by default. */
  readonly firstSequence: number
  readonly transfer: Transfer
}

export interface Exchange extends Pair {
  readonly turnId: string
  readonly sequence: number
  readonly writerId: string | null
  readonly speaker: string
}

export interface Scene {
  readonly id: string
  readonly title: string
  readonly character: Character
  readonly pins: readonly Pin[]
  readonly writer: WriterBinding | null
  readonly revision: number
  readonly generation: number
  readonly draft: string
  readonly exchanges: readonly Exchange[]
}

export interface TurnRef {
  readonly sceneId: string
  readonly generation: number
  readonly turnId: string
  readonly operationId: string
}

export type Recovery =
  | { readonly state: 'none' }
  | { readonly state: 'draft' | 'uncertain'; readonly ref: TurnRef; readonly text: string }
  | { readonly state: 'staged'; readonly ref: TurnRef; readonly text: string; readonly reply: string }
  | { readonly state: 'committed'; readonly ref: TurnRef; readonly exchange: Exchange }

/** Private, portable content only. No active binding, grant, module, draft or pending turn. */
export interface Snapshot {
  readonly characters: readonly Omit<Character, 'portrait'>[]
  readonly scenes: readonly {
    readonly id: string
    readonly title: string
    readonly characterId: string
    readonly pins: readonly Pin[]
    readonly exchanges: readonly Omit<Exchange, 'writerId'>[]
  }[]
}

export interface Edition {
  readonly moduleId: string
  readonly edition: string
  readonly assets: readonly string[]
}

export interface Preferences {
  readonly localOnly: boolean
  readonly voice: VoiceSelection
  readonly sceneId?: string
}

/** One synchronous handle per local profile. Open via openSceneStore(path). */
export interface SceneStore {
  readonly profileId: string
  close(): void
  listScenes(): readonly { id: string; title: string; characterId: string }[]
  listCharacters(): readonly Character[]
  createScene(input: { id: string; characterId: string; title: string }): Scene
  readScene(sceneId: string): Scene
  saveDraft(sceneId: string, text: string): void
  saveCharacter(character: Character): void
  savePins(sceneId: string, pins: readonly Pin[]): void
  archiveCharacter(characterId: string): void
  deleteScene(sceneId: string): void
  switchWriter(sceneId: string, revision: number, writer: WriterBinding | null): Scene
  beginTurn(ref: TurnRef, text: string): void
  markDispatched(ref: TurnRef): void
  stageReply(ref: TurnRef, reply: string): void
  finishTurn(ref: TurnRef): Exchange
  cancelTurn(ref: TurnRef): void
  reconcile(sceneId: string, turnId?: string): Recovery
  recordPlayback(event: PlaybackEvent): void
  readPlayback(sceneId: string): readonly PlaybackEvent[]
  readGrants(): readonly Grant[]
  updateGrant(grant: Grant): void
  readPreferences(): Preferences
  savePreferences(preferences: Preferences): void
  exportSnapshot(sceneIds: readonly string[]): Snapshot
  importSnapshot(snapshot: Snapshot): readonly string[]
  stageEdition(edition: Edition): void
  commitEdition(moduleId: string): void
  recoverEdition(moduleId: string): { current: Edition | null; staged: Edition | null }
  rollbackEdition(moduleId: string): void
}

export interface ContextInput {
  readonly scene: Scene
  readonly writer: Writer
  readonly text: string
  readonly signal: AbortSignal
  readonly turnId: string
}

export type ContextResult =
  | { readonly ok: false; readonly reason: 'over-budget' | 'invalid-binding' | 'invalid-transfer' }
  | ({ readonly ok: true; readonly categories: readonly Category[]; readonly revision: number; readonly binding: WriterBinding } & (
      | { readonly mode: 'fresh'; readonly request: FreshRequest; readonly units: number }
      | { readonly mode: 'bound'; readonly request: BoundRequest }
    ))

export interface SwitchPreview {
  readonly sceneId: string
  readonly revision: number
  readonly binding: WriterBinding
  readonly history: readonly Pair[]
  readonly missed: number
  readonly categories: readonly Category[]
}

export interface ContextBuilder {
  build(input: ContextInput): ContextResult
  previewSwitch(scene: Scene, writer: Writer, transfer?: Transfer): SwitchPreview
}

export type TurnEvent = {
  readonly ref: TurnRef
  readonly text: string
  readonly stage: 'draft' | 'writing' | 'uncertain' | 'failed' | 'unsaved' | 'staged' | 'saved'
    | 'synthesizing' | 'playing' | 'speech-failed' | 'stopped'
  readonly reply?: string
  readonly reason?: string
  readonly playback?: PlaybackEvent
}

export interface TurnController {
  send(input: { sceneId: string; text: string; turnId?: string }): Promise<void>
  stop(): void
  recover(sceneId: string): Recovery
  retrySave(ref: TurnRef): Promise<void>
  replay(sceneId: string, turnId: string): Promise<void>
}
