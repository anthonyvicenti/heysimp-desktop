import type { Recovery, Scene } from './core.ts'
import type { HostAction } from './views.ts'

/** Calculated by the host. "advanced" deliberately opens the existing setup tools. */
export type Entry = 'welcome' | 'returning' | 'advanced'

export function deriveEntry(scene: Scene, recovery: Recovery): Exclude<Entry, 'advanced'> {
  return scene.writer || scene.draft || scene.exchanges.length || recovery.state !== 'none'
    ? 'returning' : 'welcome'
}

/** Display values only. The host owns the reviewed source and exact installation target. */
export interface LocalOffer {
  readonly offerId: string
  readonly name: string
  readonly source: string
  readonly downloadBytes: number
  readonly storageBytes: number
  readonly location: string
  readonly note: string
}

export type LocalSetup = Readonly<
  | { state: 'idle' | 'checking' }
  | { state: 'choose'; choiceIds: readonly string[] }
  | { state: 'ready'; choiceId: string; offerId: string; sharing: string }
  | { state: 'missing' | 'failed'; reason: string; remedy: string; setup?: LocalOffer }
  | { state: 'consent'; setup: LocalOffer }
  | { state: 'installing'; operationId: string; progress: string }
>

/** Only a host that actually holds a valid binding may offer Reconnect. */
export interface PhoneAvailability {
  readonly canReconnect: boolean
  readonly elsewhere?: boolean
  readonly needsModel?: boolean
  readonly permitted: boolean
  readonly usb?: 'checking' | 'ready' | 'unavailable'
  readonly guidance?: string
}

export interface SpeechAvailability {
  readonly state: 'idle' | 'checking' | 'ready' | 'unavailable'
  readonly turnId?: string
  readonly voiceId?: string
  readonly micGuidance?: string
  readonly dictation?: 'checking' | 'unavailable' | 'off' | 'ready' | 'listening' | 'transcribing'
  readonly guidance?: string
}

export type ConversationIntent =
  | { type: 'checkText' | 'revokePhone' }
  | { type: 'firstSend'; sceneId: string; offerId: string; choiceId: string; text: string }
  | { type: 'reviewSetup' | 'approveSetup'; offerId: string }
  | { type: 'cancelSetup' | 'removeSetup'; operationId: string }
  | { type: 'hearReply'; turnId: string }
  | { type: 'playOnce'; turnId: string; voiceId: string }
  | { type: 'autoplay'; enabled: boolean }
  | { type: 'dictate'; phase: 'enable' | 'press' | 'release' | 'cancel' | 'revoke'; operationId: string }
  | { type: 'allowPhone'; sceneId: string; mode: 'browser' | 'android' }

/** Main-process only. The renderer can name an offer, never supply its lifetime or target. */
export interface FirstOffer {
  readonly offerId: string
  readonly choiceId: string
  readonly sceneId: string
  readonly sceneRevision: number
  readonly generation: number
  readonly expiresAt: number
}

/** Before consuming once, additionally verify current inventory, route and grants in the host. */
export function matchesFirstOffer(
  action: Extract<HostAction, { type: 'firstSend' }>, offer: FirstOffer | undefined,
  revision: number, scene: Scene, recovery: Recovery, now: number,
): boolean {
  return !!offer && action.revision === revision && action.offerId === offer.offerId
    && action.choiceId === offer.choiceId && action.sceneId === offer.sceneId
    && scene.id === offer.sceneId && scene.revision === offer.sceneRevision
    && scene.generation === offer.generation && now < offer.expiresAt
    && !scene.writer && !scene.exchanges.length && recovery.state === 'none'
}
