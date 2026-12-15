import type { CatalogAction, CatalogView } from '../ui/discover/model.ts'
import type { AvatarChoice } from '../avatar/portrait.ts'
import type { AskAction, AskSpeech } from '../audio/ask.ts'
import type { LiveAction, LiveView } from './live.ts'
import type { StudioAction, StudioView } from './studio.ts'
import type { ModuleAction, ModulesView } from './modules.ts'
import type { ConversationIntent, Entry, LocalOffer, LocalSetup, PhoneAvailability, SpeechAvailability } from './conversation.ts'
import type { Character, Pin, Recovery, Scene, SwitchPreview, Transfer, TurnEvent } from './core.ts'
import type { Activity, Offer } from './extensions.ts'
import type { Availability, Pair, PlaybackEvent, VoiceSelection } from './providers.ts'
import type { Grant, RouteDecision } from './routes.ts'

/** Reserved for the user-operated copy and paste choice, never a connected session. */
export const manualStoryId = 'manual-exchange'

export interface Choice {
  readonly id: string
  readonly label: string
  readonly kind: 'sample' | 'device' | 'story' | 'hosted'
  readonly availability: Availability
  readonly decision?: RouteDecision
  readonly signIn?: string
  readonly offer?: Offer
}

export interface HostView {
  readonly revision: number
  readonly screen: 'setup' | 'chat' | 'character' | 'library'
  readonly entry?: Entry
  readonly local?: LocalSetup
  readonly managed?: { operationId: string; model: string }
  readonly alternatives?: readonly LocalOffer[]
  readonly phone?: PhoneAvailability
  readonly speech?: SpeechAvailability
  readonly character: Character
  readonly scene: Scene | null
  readonly history: 'loading' | 'empty' | 'ready' | 'unavailable'
  readonly hasOlder?: boolean
  readonly scenes: readonly { readonly id: string; readonly title: string; readonly characterId: string }[]
  readonly writers: readonly Choice[]
  readonly voices: readonly Choice[]
  readonly writerId: string | null
  readonly voice: VoiceSelection
  readonly localOnly: boolean
  readonly sample?: readonly Pair[]
  readonly turn?: TurnEvent
  readonly recovery?: Recovery
  readonly playback?: PlaybackEvent
  readonly notice?: string
  readonly preview?: SwitchPreview
  readonly backup?: { readonly kind: 'export' | 'restore'; readonly summary: string; readonly id: string }
  readonly grants?: readonly Grant[]
  readonly installs?: readonly string[]
  readonly activities?: readonly Activity[]
  readonly avatarImage?: string
  readonly avatarChoices?: readonly AvatarChoice[]
  readonly askSpeech?: AskSpeech
  readonly activityPlayback?: PlaybackEvent
  readonly catalog?: CatalogView
  readonly live?: LiveView
  readonly studio?: StudioView
  readonly starters?: readonly { id: string; title: string; update?: boolean; replaces?: readonly string[] }[]
  readonly modules?: ModulesView
  readonly characters?: readonly Character[]
  readonly savedCharacterId?: string
}

export type LibraryAction =
  | { type: 'import' | 'share' | 'backup' }
  | { type: 'review'; moduleId: string; operation: 'activate' | 'disable' | 'remove' | 'rollback' | 'restore' }
  | { type: 'confirm'; previewId: string; mode: 'standard' | 'character' | 'text'; grants: readonly string[] }
  | { type: 'alternative'; previewId: string; choiceId: string }
  | { type: 'cancel'; previewId: string }

export type WatchAction = { type: 'allow' | 'decline' | 'stop' | 'retry' | 'revoke' | 'mute' | 'unmute'; runId: string }

export type Intent =
  | ConversationIntent
  | { type: 'catalog'; action: CatalogAction }
  | { type: 'live'; action: LiveAction }
  | { type: 'importPortrait' }
  | { type: 'askMic'; action: AskAction }
  | { type: 'studio'; action: StudioAction }
  | { type: 'starter'; starterId: string }
  | { type: 'module'; action: ModuleAction }
  | { type: 'disconnectServices' | 'showCatalog' | 'restorePurchase' }
  | { type: 'reviewListing'; choiceId: string }
  | { type: 'library'; action: LibraryAction }
  | { type: 'watch'; action: WatchAction }
  | { type: 'sample' | 'closeSample' | 'previewSetup' | 'checkDevices' | 'importAssets' | 'retryOpen'
      | 'older' | 'stop' | 'previewRestore' | 'cancelBackup' | 'cancelSwitch' }
  | { type: 'navigate'; screen: HostView['screen'] }
  | { type: 'selectWriter' | 'retryInstall'; choiceId: string }
  | { type: 'selectVoice'; voice: VoiceSelection }
  | { type: 'testVoice'; voiceId: string }
  | { type: 'localOnly'; enabled: boolean }
  | { type: 'draft' | 'send'; text: string }
  | { type: 'manualReply'; turnId: string; text: string }
  | { type: 'revokeStory'; writerId: string }
  | { type: 'retrySave' | 'checkSession' | 'retrySend' | 'replay'; turnId: string }
  | { type: 'newScene'; characterId: string; title: string }
  | { type: 'selectScene' | 'deleteScene'; sceneId: string }
  | { type: 'archiveCharacter' | 'selectCharacter'; characterId: string }
  | { type: 'saveCharacter'; character: Character }
  | { type: 'savePins'; pins: readonly Pin[] }
  | { type: 'previewSwitch'; writerId: string; transfer: Transfer }
  | { type: 'confirmSwitch'; writerId: string }
  | { type: 'previewExport'; sceneIds: readonly string[] }
  | { type: 'confirmBackup'; previewId: string }

export type HostAction = Readonly<{ id: string; revision: number } & Intent>
export type Dispatch = (action: HostAction) => void
