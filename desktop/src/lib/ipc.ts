/**
 * Typed Electron IPC contracts shared by the desktop main process, preloads,
 * and renderer pages. Plain TypeScript with no Node, Electron or DOM imports.
 */
import type { AvatarTuning } from '../../../engine/avatar/tuning.ts';
import type { AvatarFormat } from '../../../engine/core/contract/avatars.ts';
import type { AvatarMapping } from '../../../engine/core/contract/avatarMapping.ts';
import type { Appearance } from './appearance';

export type DragPhase = 'start' | 'move' | 'end';
export type AudioSource = 'mic' | 'app';
export type PlaybackStatus = 'started' | 'ended' | 'failed';
export type LiveAction = 'toggle' | 'mute';

export interface PcSendView {
  id: string;
  text: string;
  /** "Claude · heysimp" */
  target: string;
  phase: 'waiting' | 'sending' | 'sent' | 'working' | 'done' | 'failed' | 'offline';
  /** The assistant's own short summary or reply, once answered. */
  answer: string;
}

export interface OverlaySessionView {
  id: string;
  name: string;
  state: string;
  online: boolean;
}

export interface OverlayAskView {
  id: string;
  who: string;
  question: string;
  choices: string[];
}

export interface ModelView {
  format: AvatarFormat;
  revision: string;
  packaged: boolean;
  tuning?: AvatarTuning;
  mappingRevision: number;
  mapping: AvatarMapping | null;
}

/** A call sentence identified by call, turn and sequence. */
export interface ClipFace {
  id: string;
  emotion: string;
  expression?: string;
}

export interface OverlayView {
  signedIn: boolean;
  name?: string;
  character: string;
  characterId: string | null;
  /** A local stage URL, or null for the bundled face. */
  model: string | null;
  asset?: ModelView;
  switching: boolean;
  busy: boolean;
  sessions: OverlaySessionView[];
  ask: OverlayAskView | null;
  sends: PcSendView[];
  /** The latest quiet note from their computer (what she has been told), '' for none. */
  noticed: string;
  error: string;
}

export interface LiveView {
  phase: string;
  caption: string;
  wordsFace?: ClipFace;
  heard: string;
  muted: boolean;
  /** On a call: 'name' when she needs her name to know it's for her, 'open' when she's listening to them. */
  ears?: string;
  herName?: string;
  note: string;
}

export interface HistoryLine {
  id: string;
  who: 'you' | 'her';
  text: string;
  at: string;
  call: boolean;
}

export interface VoiceRow {
  id: number;
  label: string;
  named: boolean;
  lines: number;
  last: string;
}

export interface SaidPayload {
  id: string;
  text: string;
  emotion: string;
  expressions?: { at: number; id: string }[];
  /** Base64 audio of her voice for it, '' for none. */
  audio: string;
  /** When true, queue after any currently playing reply clip instead of cutting it off. */
  append?: boolean;
}

export interface WatchPayload {
  on: boolean;
  tool: string;
  looking: boolean;
}

export interface ModuleOverlayView {
  runId: string;
  revision: number;
  title: string;
  source: string;
  status: string;
  mode: 'active' | 'company' | 'quiet' | 'review';
  muted: boolean;
  caption: string;
  notes: string[];
  facts: Record<string, string>;
  rows: Record<string, string[]>;
  canNext: boolean;
  canAsk: boolean;
  canCorrect: boolean;
  reason?: string;
  busy?: boolean;
  adviserLabel?: string;
  hasExternalAdviser?: boolean;
  offline?: boolean;
  framesRead?: number;
  notice?: string;
  roundEnded?: boolean;
  factOrder?: readonly string[];
  factLabels?: Readonly<Record<string, string>>;
}

export type ModuleOverlayCommand =
  | { type: 'stop' }
  | { type: 'mute'; muted: boolean }
  | { type: 'mode'; mode: 'active' | 'company' | 'quiet' | 'review' }
  | { type: 'next' }
  | { type: 'ask'; text: string }
  | { type: 'correct'; text: string }
  | { type: 'open' };

export interface ListenPayload {
  on: boolean;
  hearing: string;
  lines: number;
  heardCall: boolean;
  heardYou: boolean;
  notes: string;
  notesPath: string;
}

/** Discriminated union of every event sent from main → overlay (`desk:event`). */
export type OverlayEvent =
  | { type: 'status'; signedIn: boolean; voice: boolean; watchesHover: boolean; shortcut: string; frame: Appearance['frame'] }
  | { type: 'skydive'; active: boolean }
  | ({ type: 'view' } & OverlayView)
  | ({ type: 'live' } & LiveView)
  | { type: 'writing'; text: string }
  | ({ type: 'said' } & SaidPayload)
  | { type: 'play'; id: string; audio: string; face?: ClipFace }
  | { type: 'stop-voice' }
  | { type: 'mic'; on: boolean }
  | { type: 'voices'; voices: VoiceRow[]; canSave: boolean; ready: boolean }
  | ({ type: 'listen' } & ListenPayload)
  | ({ type: 'watch' } & WatchPayload)
  | { type: 'mood'; emotion: string }
  | { type: 'app-sound'; on: boolean }
  | { type: 'notice'; text: string }
  | { type: 'talk'; open: boolean }
  | { type: 'visible'; visible: boolean }
  | { type: 'module'; module: ModuleOverlayView | null };

/** What the overlay preload exposes as `window.desk`. */
export interface OverlayBridge {
  ready(): void;
  characters(): Promise<void>;
  appearance(): void;
  openSettings(tab?: string): void;
  expressions(model: string | null, revision: number, list: unknown): void;
  retryModel(): void;
  setHot(rects: unknown): void;
  setHover(inside: boolean): void;
  drag(phase: DragPhase): void;
  talk(open: boolean): void;
  say(message: string): void;
  /** The conversation: the latest messages, or those before a message id. Null if it couldn't be read. */
  history(before?: string): Promise<HistoryLine[] | null>;
  hush(): void;
  live(what: LiveAction): void;
  /** Sound for her to hear: 16 kHz mono samples. */
  audio(samples: Float32Array, source?: AudioSource): void;
  listen(): void;
  stopWatching(): void;
  /** Name a voice on the call she is listening to (kept on this computer for next time). */
  nameVoice(id: number, name: string): void;
  look(): void;
  lookMenu(): void;
  openNotes(): void;
  playback(id: string, status: PlaybackStatus, duration: number): void;
  undoSend(id: string): void;
  answerAsk(id: string, answer: string): void;
  dismissAsk(id: string): void;
  toggleVoice(): void;
  openModules(): void;
  moduleAction(command: ModuleOverlayCommand): void;
  hide(): void;
  signIn(): void;
  onEvent(handler: (event: OverlayEvent) => void): () => void;
}

/** Event sent from main → sign-in window (`signin:event`). */
export interface SignInEvent {
  busy: boolean;
  note: string;
}

/** What the sign-in preload exposes as `window.signin`. */
export interface SignInBridge {
  ready(): void;
  google(): void;
  password(email: string, password: string): void;
  cancel(): void;
  onEvent(handler: (event: SignInEvent) => void): () => void;
}
