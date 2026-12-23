/**
 * Shared typed IPC contract for the ONE unified Settings modal (`settings.html`)
 * that replaces welcome, sign-in, models, character studio, AI & voice, and
 * the legacy Open Companion window shell across both HeySimp and Local modes.
 *
 * Pure TypeScript — zero Node, Electron, or DOM imports.
 */
import type { AvatarFormat, AvatarMapping } from '../../../engine/core/contract/avatars.ts';
import type { Appearance } from './appearance';
import type { HardwareProfile, HardwareTierId, HardwareTierSpec, LocalLlmBackend, ModelRecommendation } from './hardware';
import type { SelectionView } from './models';
import type { ProviderOptions } from './providers';
import type { StudioDraft } from './studio';

export type Pro2dJobStatus = 'queued' | 'running' | 'needs_input' | 'ready' | 'failed';
export type Pro2dJobType = 'create' | 'edit' | 'expression' | 'expression_remove' | 'copy';

export type AppMode = 'heysimp' | 'local';
export type SettingsTab = 'overview' | 'engine' | 'personality' | 'look' | 'voice' | 'modules';

export interface SignInState {
  signedIn: boolean;
  email: string;
  busy: boolean;
  note: string;
}

export interface CharacterSummary {
  id: string;
  name: string;
  avatar: string;
  voice: string;
  preset: string | null;
  tagline: string;
  active: boolean;
  archived: boolean;
}

export interface PersonalityState {
  characterId: string;
  name: string;
  draft: StudioDraft;
  canUpdate: boolean;
  maxName: number;
  maxChars: number;
  providerLabel: string;
}

export interface LookModelItem {
  slug: string;
  name: string;
  source: 'builtin' | 'starter' | 'generated' | 'uploaded' | 'local';
  format: AvatarFormat;
  revision: string;
  wearing: boolean;
  owned: boolean;
  unavailable?: string;
  actions: readonly string[];
  /** Session-only portrait data URL (`data:image/jpeg;base64,...`) held in main-process memory. */
  thumbnail?: string;
}

export interface ModelThumbnailTarget {
  slug: string;
  revision: string;
  url: string | null;
  format: AvatarFormat;
  packaged: boolean;
  token: string;
}

export interface Pro2dJobSummary {
  jobId: string;
  jobType: Pro2dJobType;
  slug: string;
  name: string;
  status: Pro2dJobStatus;
  progressPct: number;
  line: string | null;
  statusWord: string;
  question: { text: string; options: string[] } | null;
}

export interface LookState {
  wearing: string;
  appearance: Appearance;
  models: LookModelItem[];
  canUploadFile: boolean;
  canMakeFromPhoto: boolean;
  preview: SelectionView | null;
  activeJob: Pro2dJobSummary | null;
  recentJobs: Pro2dJobSummary[];
  pickedUpload?: { name: string; size: number };
  uploadPhase?: string;
  note: string;
  error: string;
}

export interface VoiceOption {
  id: string;
  name: string;
  detail: string;
  gender?: 'female' | 'male';
  kind: 'stock' | 'cloned' | 'pocket_preset' | 'pocket_custom' | 'system' | 'compatible';
  status?: 'pending' | 'ready' | 'failed';
  removable?: boolean;
}

export interface VoiceState {
  muted: boolean;
  provider: 'heysimp' | 'pocket' | 'system' | 'compatible';
  selectedVoiceId: string;
  voices: VoiceOption[];
  pocketStatus: 'not_installed' | 'downloading' | 'ready' | 'failed';
  pocketProgress: number;
  pocketNote: string;
  canClone: boolean;
  compatible: { url: string; model: string; voice: string; hasKey: boolean };
  systemVoice: string;
  systemVoices: string[];
}

export interface ModuleCard {
  id: string;
  installationId?: string;
  title: string;
  summary: string;
  installed: boolean;
  running: boolean;
  status: string;
  trust: 'data_only' | 'runs_local_code';
  updateAvailable?: boolean;
  starter?: boolean;
  repo?: string;
  canStartLive: boolean;
  canReplay: boolean;
}

export interface ModulesState {
  available: boolean;
  runningTitle: string | null;
  runningMode: 'active' | 'company' | 'quiet' | 'review' | null;
  modules: ModuleCard[];
  notice: string;
}

export interface HeySimpEngineState {
  chatModel: string;
  models: readonly { id: string; name: string; about: string }[];
  spending: { spentUsd: number; capUsd: number | null; day: string } | null;
  chatOverride: ProviderOptions['chat'];
  ollamaUrl: string;
  ollamaModel: string;
  compatible: { url: string; model: string; hasKey: boolean };
  agentPaired: boolean;
  agentWaiting: boolean;
  agentGuidePath: string;
  workBridgeAvailable: boolean;
}

export type LocalDownloadItemId = 'llm' | 'pocket_tts' | 'whisper' | 'starters';

export interface LocalDownloadItemState {
  id: LocalDownloadItemId;
  label: string;
  detail: string;
  sizeLabel: string;
  sizeGb: number;
  installed: boolean;
  status: 'idle' | 'downloading' | 'ready' | 'needs_signin' | 'error';
  progress: number;
  note: string;
}

export interface LocalSetupBundleState {
  running: boolean;
  items: LocalDownloadItemState[];
  cachedStarters: string[];
}

export interface LocalEngineState {
  backend: LocalLlmBackend | 'compatible' | 'agent';
  hardware: HardwareProfile | null;
  /** Null until the hardware has been read. */
  recommendation: ModelRecommendation | null;
  tiers: readonly HardwareTierSpec[];
  selectedTier: HardwareTierId;
  ollamaRunning: boolean;
  ollamaUrl: string;
  ollamaModels: string[];
  selectedModel: string;
  llamaServerInstalled: boolean;
  installedGgufs: string[];
  setupState: 'idle' | 'downloading' | 'starting' | 'ready' | 'error';
  setupProgress: number;
  setupNote: string;
  setupBundle: LocalSetupBundleState;
  gameFriendlySleep: boolean;
  compatible: { url: string; model: string; hasKey: boolean };
  agentPaired: boolean;
  agentWaiting: boolean;
  agentGuidePath: string;
}

export interface EngineState {
  heysimp: HeySimpEngineState;
  local: LocalEngineState;
}

export interface SkydiveSettings {
  enabled: boolean;
  speak: boolean;
  status: string;
}

export interface SettingsSnapshot {
  mode: AppMode;
  tab: SettingsTab;
  firstRun: boolean;
  signIn: SignInState;
  characters: CharacterSummary[];
  activeCharacterId: string | null;
  personality: PersonalityState | null;
  look: LookState;
  skydive?: SkydiveSettings;
  voice: VoiceState;
  modules: ModulesState;
  engine: EngineState;
  status: { ok: boolean; label: string };
  notice: string;
  error: string;
}

export type SettingsAction =
  | { type: 'snapshot' }
  | { type: 'setMode'; mode: AppMode }
  | { type: 'setTab'; tab: SettingsTab }
  | { type: 'signInGoogle' }
  | { type: 'signInPassword'; email: string; password: string }
  | { type: 'signInCancel' }
  | { type: 'signOut' }
  // Characters & Personality
  | { type: 'selectCharacter'; id: string }
  | { type: 'createCharacter'; name: string; personality: string; avatar?: string; presetId?: string }
  | { type: 'archiveCharacter'; id: string }
  | { type: 'savePersonality'; draft: StudioDraft; createNew: boolean }
  | { type: 'assistPersonality'; draft: StudioDraft }
  | { type: 'importCard' }
  | { type: 'exportCard'; draft: StudioDraft }
  // Look & Models
  | { type: 'listModels'; formats: AvatarFormat[] }
  | { type: 'refreshModels' }
  | { type: 'previewModel'; slug: string }
  | { type: 'prepareModelThumbnail'; slug: string }
  | { type: 'releaseModelThumbnail'; token?: string; slug?: string; revision?: string; data?: string | null }
  | { type: 'useModel'; slug?: string; mapping?: AvatarMapping }
  | { type: 'saveModel'; mapping?: AvatarMapping }
  | { type: 'pickModelFile' }
  | { type: 'confirmUploadModel'; permitted: true }
  | { type: 'cancelModelUpload' }
  | { type: 'renameModel'; slug: string; name: string }
  | { type: 'deleteModel'; slug: string }
  | { type: 'makeFromPhoto'; name: string }
  | { type: 'tweakModel'; slug: string; prompt: string }
  | { type: 'copyStarterModel'; slug: string; name?: string }
  | { type: 'replyPro2dJob'; jobId: string; answer: string }
  | { type: 'refreshPro2dJobs' }
  | { type: 'setAppearance'; appearance: Appearance }
  | { type: 'setSkydive'; enabled: boolean; speak: boolean }
  | { type: 'copySkydiveInstruction' }
  // Voice
  | { type: 'setMuted'; muted: boolean }
  | { type: 'selectVoice'; voiceId: string; provider?: VoiceState['provider'] }
  | { type: 'previewVoice'; voiceId: string }
  | { type: 'cloneVoice'; name: string }
  | { type: 'deleteVoice'; voiceId: string }
  | { type: 'setupPocketTts' }
  | { type: 'saveVoiceAdvanced'; provider: VoiceState['provider']; systemVoice?: string; compatible?: { url: string; model: string; voice: string; key?: string } }
  // Modules
  | { type: 'refreshModules' }
  | { type: 'startModule'; installationId: string; replay?: boolean }
  | { type: 'stopModule' }
  | { type: 'installStarterModule'; starterId: string }
  | { type: 'installModuleFile' }
  | { type: 'installModuleGithub'; repo: string }
  | { type: 'removeModule'; installationId: string }
  | { type: 'openModulesWindow' }
  // AI Engine
  | { type: 'setHeySimpChatModel'; modelId: string }
  | { type: 'useHeySimpAgent' }
  | { type: 'setLocalBackend'; backend: LocalEngineState['backend'] }
  | { type: 'setLocalTier'; tier: HardwareTierId }
  | { type: 'setupLocalTier'; tier: HardwareTierId; backend: LocalLlmBackend; modelId?: string; useAlternative?: boolean }
  | { type: 'downloadLocalBundle'; items: LocalDownloadItemId[]; tier: HardwareTierId; modelId?: string; useAlternative?: boolean; starters?: string[]; backend?: LocalLlmBackend }
  | { type: 'cancelLocalBundle' }
  | { type: 'selectLocalModel'; model: string; ollamaUrl?: string; backend?: LocalLlmBackend }
  | { type: 'refreshLocalEngine' }
  | { type: 'setGameFriendlySleep'; enabled: boolean }
  | { type: 'saveCompatibleLlm'; url: string; model: string; key?: string }
  | { type: 'copyAgentPrompt' }
  | { type: 'copyWorkBridge' }
  | { type: 'close' };

export interface SettingsActionResult {
  snapshot: SettingsSnapshot;
  audioBase64?: string;
  assistedText?: string;
  importedDraft?: { draft: StudioDraft; warnings: string[]; format: string };
  exported?: boolean;
  thumbnailTarget?: ModelThumbnailTarget | null;
  cachedThumbnail?: string | null;
}

export interface SettingsBridge {
  act(action: SettingsAction): Promise<SettingsActionResult>;
  onSnapshot(listener: (snapshot: SettingsSnapshot) => void): () => void;
}

declare global {
  interface Window {
    settings: SettingsBridge;
  }
}
