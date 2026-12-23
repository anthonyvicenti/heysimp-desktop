/**
 * Main-process controller for the ONE unified Settings modal (`settings.html`).
 *
 * Powers all 5 tabs (Personality, Look & Models, Voice, Modules, AI Engine),
 * live HeySimp <-> Local mode switching, inline Sign-In, the pinned Character
 * Strip, Pro2D photo-to-model submission + tweaks, HeySimp voice picking &
 * cloning, built-in Pocket TTS voice cloning, embedded Modules control, and
 * 4-tier hardware-aware Local LLM setup (Ollama + llama-server).
 */
import { randomUUID } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { open, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { presetById } from '../../../engine/core/characters/presets.ts';
import {
  addPreset,
  cloneVoice as cloneAccountVoice,
  createCharacter as createAccountCharacter,
  previewVoice as previewAccountVoice,
  setAvatar,
  updateCharacter as updateAccountCharacter,
} from '../../../engine/core/characters/service.ts';
import { describeVoice, ownVoice, STOCK_VOICES } from '../../../engine/core/characters/voices.ts';
import { CHAT_MODELS, DEFAULT_CHAT_MODEL, DEFAULT_WRITER_MODEL, modelFor } from '../../../engine/core/chatModels.ts';
import { AVATAR_FORMATS, AVATAR_LIMITS, type AvatarDetail, type AvatarEntry, type AvatarFormat } from '../../../engine/core/contract/avatars.ts';
import { MAX_CHARACTER_NAME_CHARS, MAX_SHEET_CHARS } from '../../../engine/core/limits.ts';
import { ask } from '../../../engine/core/worker/ask.ts';
import type { ClonedVoice } from '../../../engine/core/worker/client.ts';
import { isPortrait } from '../../../engine/lib/avatarGallery.ts';
import {
  availableEntry,
  checkModelFile,
  ModelProblem,
  modelProblem,
  type AvatarFile,
  type AvatarLibrary,
} from '../../../engine/lib/avatarLibrary.ts';
import { characterListFrom, presetIdOf } from '../../../engine/lib/fromCore.ts';
import {
  buildToShow,
  jobLine,
  jobStatusWord,
  NEW_AVATAR_NAME_MAX,
  parsePro2dJob,
  parsePro2dJobList,
  PRO2D_POLL_MS,
  pro2dUploadWordsFor,
  pro2dWordsFor,
  type Pro2dJob,
} from '../../../engine/lib/pro2d.ts';
import { pro2dRequests, sendPro2d } from '../../../engine/lib/pro2dRequests.ts';
import { toBase64, type Character, type Core } from '../../shared/index.ts';
import type { Appearance } from '../lib/appearance';
import {
  findModelOptionByGguf,
  HARDWARE_TIERS,
  isHardwareTierId,
  recommendModel,
  resolveTierModel,
  tierSpec,
  type HardwareModelOption,
  type HardwareProfile,
  type HardwareTierId,
  type LocalLlmBackend,
} from '../lib/hardware';
import type { ModelView } from '../lib/ipc';
import { isStarterBody, NEW_CHARACTER_VOICE_ID, STARTER_BODIES } from '../lib/localStore';
import type { SelectionView } from '../lib/models';
import type { ProviderUpdate } from '../lib/providers';
import type {
  AppMode,
  CharacterSummary,
  LocalDownloadItemId,
  LocalDownloadItemState,
  LookModelItem,
  ModelThumbnailTarget,
  ModulesState,
  PersonalityState,
  Pro2dJobSummary,
  SettingsAction,
  SettingsActionResult,
  SettingsSnapshot,
  SettingsTab,
  SignInState,
  SkydiveSettings,
  VoiceOption,
} from '../lib/settingsModal';
import { blankDraft, LIMITS, LOCAL_BUDGET, readDraft, renderPersona, shareable, type StudioDraft } from '../lib/studio';
import { AvatarAssets, starterFolderMatchesRevision, starterFolderRevision, ThumbnailAssets } from './avatarAssets';
import { desktopCatalog, desktopTuning } from './avatarCatalog';
import { exportCard, MAX_CARD_BYTES, readCard } from './characterCards';
import type { Connections } from './connections';
import type { LocalCompanion } from './localCompanion';
import type { LocalLlm } from './localLlm';
import type { ModelCleanup } from './modelCleanup';
import { lightVoice } from './lightVoices';
import { DEFAULT_POCKET_VOICE_ID, type PocketTts } from './pocketTts';

export interface ModulesBridgePort {
  snapshot(): Omit<ModulesState, 'available'>;
  open(): void;
  startModule(installationId: string, replay?: boolean): Promise<Omit<ModulesState, 'available'>>;
  stopModule(): Promise<Omit<ModulesState, 'available'>>;
  installStarter(starterId: string): Promise<Omit<ModulesState, 'available'>>;
  installFile(): Promise<Omit<ModulesState, 'available'>>;
  installGithub(repo: string): Promise<Omit<ModulesState, 'available'>>;
  removeModule(installationId: string): Promise<Omit<ModulesState, 'available'>>;
}

export interface SettingsHubDeps {
  getMode(): AppMode;
  isFirstRun(): boolean;
  setMode(mode: AppMode): Promise<void>;
  getSignIn(): SignInState;
  signInGoogle(): Promise<void>;
  signInPassword(email: string, password: string): Promise<void>;
  signInCancel(): void;
  signOut(): Promise<void>;
  getAppearance(): Appearance;
  setAppearance(next: Appearance): void;
  getSkydive?(): SkydiveSettings | undefined;
  setSkydive?(enabled: boolean, speak: boolean): void;
  copySetup?(text: string): boolean;
  getVoiceEnabled(): boolean;
  setVoiceEnabled(enabled: boolean): void;
  // Cloud account hooks (null when not signed in)
  accountCore(): Core | null;
  accountLibrary(): AvatarLibrary | null;
  accountCharacterId(): string | null;
  accountChooseCharacter(id: string): Promise<void>;
  accountEditedCharacter(row: Character): void;
  accountRefreshModel(): Promise<void>;
  accountAppliedModel?(character: Character, detail: AvatarDetail, tuning?: ModelView['tuning']): void;
  accountCleanup(): ModelCleanup | null;
  // Local mode hooks
  localCompanion(): LocalCompanion;
  ensureStarterBundle?(slug: string, signal?: AbortSignal): Promise<{ cached: boolean; reason?: 'auth_required' | 'unavailable' }>;
  whisperInstalled?(): boolean;
  prepareWhisper?(progress: (fraction: number) => void, signal?: AbortSignal): Promise<void>;
  pocketTts(): PocketTts;
  localLlm(): LocalLlm;
  probeHardware(): Promise<HardwareProfile>;
  getLocalLlmConfig(): {
    backend: LocalLlmBackend | 'compatible' | 'agent';
    tier: HardwareTierId;
    model: string;
    ollamaUrl: string;
    gameFriendlySleep: boolean;
  };
  saveLocalLlmConfig(patch: Partial<{
    backend: LocalLlmBackend | 'compatible' | 'agent';
    tier: HardwareTierId;
    model: string;
    ollamaUrl: string;
    gameFriendlySleep: boolean;
  }>): void;
  connections(): Connections;
  systemVoices(): Promise<string[]>;
  // Modules hook (may be lazily created)
  modules(): ModulesBridgePort | null;
  // Native pickers & dialogs
  pickModelFile(): Promise<string | null>;
  pickPhotoFile(): Promise<string | null>;
  pickAudioFile(): Promise<string | null>;
  pickCardFile(): Promise<string | null>;
  pickCardExport(): Promise<string | null>;
  confirmDeleteModel(name: string, wearers: string[]): Promise<boolean>;
  // Notifications & lifecycle
  builtInAvailable?: boolean;
  /** Optional app-lifetime session portrait cache (in-memory only, never written to disk). */
  portraitCache?: Map<string, string>;
  log?: (text: string) => void;
  push(snapshot: SettingsSnapshot): void;
  close(): void;
}

const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
const MAX_VOICE_BYTES = 10 * 1024 * 1024;
const MAX_PORTRAIT_CACHE = 200;
const PREVIEW_TUNING_TIMEOUT_MS = 2_500;

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return fallback;
}

function mimeForImage(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return null;
}

function summarizeJob(job: Pro2dJob): Pro2dJobSummary {
  return {
    jobId: job.jobId,
    jobType: job.jobType,
    slug: job.slug,
    name: job.name || job.slug || 'New model',
    status: job.status,
    progressPct: Math.max(0, Math.min(100, Math.round(job.progressPct))),
    line: jobLine(job),
    statusWord: jobStatusWord(job),
    question: job.question ? { text: job.question.text, options: [...job.question.options] } : null,
  };
}

function draftFromAccountRow(row: Character): StudioDraft {
  if (row.sheet) return blankDraft(row.name, row.sheet);
  return {
    ...blankDraft(row.name, row.personality),
    description: row.backstory,
    style: row.speakingStyle,
  };
}

function draftFromLocalRecord(record: LocalCompanion['activeCharacter']): StudioDraft {
  if (record.studio) return structuredClone(record.studio);
  return {
    ...blankDraft(record.name, record.personality),
    description: record.backstory,
    style: record.speakingStyle,
  };
}

export class SettingsHub {
  readonly previewAssets: AvatarAssets;
  readonly thumbnailAssets: ThumbnailAssets;
  private readonly portraitCache: Map<string, string>;
  private tab: SettingsTab = 'overview';
  private notice = '';
  private error = '';
  private formats: AvatarFormat[] = [...AVATAR_FORMATS];
  private accountCharacters: CharacterSummary[] = [];
  private accountActiveRow: Character | null = null;
  private accountChatModel = DEFAULT_CHAT_MODEL;
  private accountSpending: { spentUsd: number; capUsd: number | null; day: string } | null = null;
  private accountClonedVoices: ClonedVoice[] = [];
  private accountCatalog: AvatarEntry[] = [];
  private accountImports: AvatarFormat[] = [];
  private pro2dJobs: Pro2dJob[] = [];
  private pro2dPoll: ReturnType<typeof setInterval> | null = null;
  private preview: SelectionView | null = null;
  private previewSeq = 0;
  private previewAbort: AbortController | null = null;
  private lookNote = '';
  private pickedUpload?: AvatarFile & { requestId: string };
  private uploadDraftId = '';
  private uploadDraftSlug = '';
  private uploadPhase = '';
  private hardware: HardwareProfile | null = null;
  private cachedSystemVoices: string[] = [];
  private bundleRunning = false;
  private bundleAbort: AbortController | null = null;
  private bundleProgress: Partial<Record<LocalDownloadItemId, { status: LocalDownloadItemState['status']; progress: number; note: string }>> = {};
  private closed = false;
  private readonly abort = new AbortController();

  constructor(private readonly deps: SettingsHubDeps) {
    this.previewAssets = new AvatarAssets(undefined, {
      builtInAvailable: deps.builtInAvailable,
      log: deps.log,
    });
    this.thumbnailAssets = new ThumbnailAssets(undefined, {
      builtInAvailable: deps.builtInAvailable,
      log: deps.log,
    });
    this.portraitCache = deps.portraitCache ?? new Map<string, string>();
  }

  private portraitCacheKey(slug: string, revision: string): string {
    const mode = this.deps.getMode();
    if (mode === 'local') return `local:${slug}:${revision}`;
    const owner = this.deps.getSignIn().email || 'account';
    return `heysimp:${owner}:${slug}:${revision}`;
  }

  private getCachedPortrait(slug: string, revision: string): string | undefined {
    const key = this.portraitCacheKey(slug, revision);
    const cached = this.portraitCache.get(key);
    return cached && isPortrait(cached) ? cached : undefined;
  }

  private setCachedPortrait(slug: string, revision: string, data: string): void {
    if (!isPortrait(data)) return;
    const key = this.portraitCacheKey(slug, revision);
    this.portraitCache.delete(key);
    while (this.portraitCache.size >= MAX_PORTRAIT_CACHE) {
      const oldest = this.portraitCache.keys().next().value;
      if (!oldest) break;
      this.portraitCache.delete(oldest);
    }
    this.portraitCache.set(key, data);
  }

  private effectiveAccountRevision(entry: AvatarEntry): string {
    if (entry.source === 'builtin' || entry.source === 'starter') {
      const starterDir = this.deps.localCompanion().starterFolderPath(entry.slug);
      if (starterDir && starterFolderMatchesRevision(starterDir, entry.revision)) {
        const localRev = starterFolderRevision(starterDir);
        if ((!entry.revision || entry.revision === 'bundled') && localRev) return localRev;
      }
    }
    return entry.revision;
  }

  private effectiveLocalStarterRevision(slug: string, folder: string | null): string {
    if (!folder) return 'bundled';
    return starterFolderRevision(folder) ?? `local-starter-${slug}`;
  }

  private cancelPreviewSelection(): void {
    this.previewSeq += 1;
    this.previewAbort?.abort();
    this.previewAbort = null;
  }

  private beginPreviewSelection(): { seq: number; signal: AbortSignal } {
    this.cancelPreviewSelection();
    const controller = new AbortController();
    this.previewAbort = controller;
    return { seq: this.previewSeq, signal: AbortSignal.any([this.abort.signal, controller.signal]) };
  }

  private clearPreview(): void {
    this.cancelPreviewSelection();
    this.preview = null;
    this.previewAssets.clear();
  }

  setTab(tab: SettingsTab): void {
    this.tab = tab;
    this.notice = '';
    this.error = '';
    if (tab === 'voice') this.warmPocketIfInstalled();
    this.emit();
  }

  private warmPocketIfInstalled(): void {
    const pocket = this.deps.pocketTts();
    if (!pocket.isInstalled()) return;
    const voiceId = this.deps.getMode() === 'local'
      ? this.deps.localCompanion().characterVoice
      : this.deps.connections().profile.view(false).pocketVoice;
    void pocket.warmup(voiceId, this.abort.signal).catch(() => undefined);
  }

  private emit(): void {
    if (!this.closed) this.deps.push(this.buildSnapshot());
  }

  private ensurePro2dPolling(): void {
    const hasInFlight = this.pro2dJobs.some((j) => j.status === 'queued' || j.status === 'running' || j.status === 'needs_input');
    if (hasInFlight && !this.pro2dPoll) {
      this.pro2dPoll = setInterval(() => {
        if (this.closed || this.deps.getMode() !== 'heysimp') {
          this.stopPro2dPolling();
          return;
        }
        void this.refreshPro2dJobs().then(() => this.emit()).catch(() => undefined);
      }, PRO2D_POLL_MS);
      this.pro2dPoll.unref?.();
    } else if (!hasInFlight && this.pro2dPoll) {
      this.stopPro2dPolling();
    }
  }

  private stopPro2dPolling(): void {
    if (this.pro2dPoll) {
      clearInterval(this.pro2dPoll);
      this.pro2dPoll = null;
    }
  }

  private async refreshHardware(): Promise<void> {
    if (this.hardware) return;
    try {
      this.hardware = await this.deps.probeHardware();
      // If no tier saved yet, align with detected tier.
      const cfg = this.deps.getLocalLlmConfig();
      if (!cfg.model && cfg.tier !== this.hardware.recommendedTier) {
        this.deps.saveLocalLlmConfig({ tier: this.hardware.recommendedTier });
      }
    } catch {
      // Non-fatal.
    }
  }

  private async refreshPro2dJobs(): Promise<void> {
    const core = this.deps.accountCore();
    if (!core) {
      this.pro2dJobs = [];
      this.stopPro2dPolling();
      return;
    }
    try {
      const raw = await sendPro2d(core.worker, pro2dRequests.listJobs(), this.abort.signal);
      const parsed = parsePro2dJobList(raw);
      if (parsed) {
        const hadInFlight = this.pro2dJobs.some((j) => j.status === 'queued' || j.status === 'running');
        this.pro2dJobs = parsed;
        const nowReady = hadInFlight && parsed.some((j) => j.status === 'ready');
        if (nowReady) await this.refreshAccountCatalog();
      }
    } catch {
      // Keep last known job list.
    }
    this.ensurePro2dPolling();
  }

  private async refreshAccountCatalog(): Promise<void> {
    const core = this.deps.accountCore();
    const lib = this.deps.accountLibrary();
    if (!core || !lib) {
      this.accountCatalog = [];
      this.accountImports = [];
      return;
    }
    try {
      const cat = await desktopCatalog(core, lib, this.abort.signal);
      // Keep only the 5 current official starter bodies (dropping legacy public starters like
      // ahri/alya/amber/maomao/ryuko/tohru), while preserving all user-owned generated & uploaded models.
      // Deduplicate by slug, preferring a real Worker revision over the synthetic 'bundled' placeholder.
      const deduped = new Map<string, AvatarEntry>();
      for (const raw of cat.models) {
        const entry = availableEntry(raw, this.formats);
        if ((entry.source === 'builtin' || entry.source === 'starter') && !isStarterBody(entry.slug)) {
          continue;
        }
        const existing = deduped.get(entry.slug);
        if (!existing || (existing.revision === 'bundled' && entry.revision !== 'bundled')) {
          deduped.set(entry.slug, entry);
        }
      }
      const starterRank = new Map<string, number>(STARTER_BODIES.map((body, idx) => [body.slug, idx]));
      const starters: AvatarEntry[] = [];
      const owned: AvatarEntry[] = [];
      for (const entry of deduped.values()) {
        if (entry.source === 'builtin' || entry.source === 'starter') starters.push(entry);
        else owned.push(entry);
      }
      starters.sort((a, b) => (starterRank.get(a.slug) ?? 999) - (starterRank.get(b.slug) ?? 999));
      this.accountCatalog = [...starters, ...owned];
      this.accountImports = cat.imports.filter((f) => this.formats.includes(f));
    } catch (err) {
      this.deps.log?.(`settingsHub: account catalog refresh failed: ${err instanceof Error ? err.message : String(err)}`);
      if (this.accountCatalog.length === 0) {
        this.accountCatalog = STARTER_BODIES.map((body) => availableEntry({
          slug: body.slug,
          name: body.name,
          source: body.builtin ? 'builtin' : 'starter',
          format: 'pro2d',
          revision: 'bundled',
          mappingRevision: 0,
          size: 0,
          actions: ['preview', 'apply'],
        }, this.formats));
      }
    }
  }

  async refreshAll(): Promise<void> {
    const mode = this.deps.getMode();
    if (mode === 'local') {
      await this.refreshHardware();
      const cfg = this.deps.getLocalLlmConfig();
      await this.deps.localLlm().checkOllama(cfg.ollamaUrl, this.abort.signal).catch(() => undefined);
      this.cachedSystemVoices = await this.deps.systemVoices().catch(() => []);
      return;
    }
    const core = this.deps.accountCore();
    if (!core) return;
    const activeId = this.deps.accountCharacterId();
    const [listed, archived, profile, voices, spending] = await Promise.all([
      core.store.listCharacters().catch(() => [] as Character[]),
      core.store.listCharacters({ archived: true }).catch(() => [] as Character[]),
      core.store.getProfile().catch(() => null),
      core.worker.listVoices(this.abort.signal).catch(() => [] as ClonedVoice[]),
      core.worker.spending(this.abort.signal).catch(() => null),
    ]);
    const roster = characterListFrom(listed, archived).characters;
    const byId = new Map(listed.map((c) => [c.id, c]));
    this.accountCharacters = roster.map((entry) => {
      const row = byId.get(entry.id);
      const presetSlug = presetIdOf(entry.id);
      const preset = presetSlug ? presetById(presetSlug) : undefined;
      return {
        id: entry.id,
        name: entry.name,
        avatar: row?.avatar ?? preset?.avatar ?? 'ayaka',
        voice: row?.voice ?? preset?.voice ?? STOCK_VOICES[0]!.id,
        preset: row?.preset ?? presetSlug ?? null,
        tagline: row?.tagline ?? preset?.tagline ?? '',
        active: entry.id === activeId,
        archived: false,
      };
    });
    this.accountActiveRow = (activeId ? byId.get(activeId) : null) ?? listed[0] ?? null;
    this.accountChatModel = modelFor(profile?.chatModel) || DEFAULT_CHAT_MODEL;
    this.accountClonedVoices = voices;
    this.accountSpending = spending ? { spentUsd: spending.spentUsd, capUsd: spending.capUsd, day: spending.day } : null;
    await Promise.all([this.refreshAccountCatalog(), this.refreshPro2dJobs()]);
  }

  private buildCharacters(): CharacterSummary[] {
    if (this.deps.getMode() === 'heysimp') {
      const activeId = this.deps.accountCharacterId();
      return this.accountCharacters.map((c) => ({ ...c, active: c.id === activeId }));
    }
    const local = this.deps.localCompanion();
    const activeId = local.characterId;
    return local.listCharacters(false).map((c) => ({
      id: c.id,
      name: c.name,
      avatar: c.avatar,
      voice: c.voice,
      preset: c.preset,
      tagline: c.tagline,
      active: c.id === activeId,
      archived: c.archived,
    }));
  }

  private buildPersonality(): PersonalityState | null {
    const mode = this.deps.getMode();
    const conn = this.deps.connections().profile;
    const providerLabel = mode === 'heysimp' && conn.chat === 'heysimp'
      ? 'HeySimp'
      : conn.chat === 'agent'
        ? 'Your agent'
        : conn.label || 'Local AI';

    if (mode === 'heysimp') {
      const row = this.accountActiveRow;
      if (!row) return null;
      return {
        characterId: row.id,
        name: row.name,
        draft: draftFromAccountRow(row),
        canUpdate: row.preset === null,
        maxName: MAX_CHARACTER_NAME_CHARS,
        maxChars: MAX_SHEET_CHARS,
        providerLabel,
      };
    }

    const active = this.deps.localCompanion().activeCharacter;
    return {
      characterId: active.id,
      name: active.name,
      draft: draftFromLocalRecord(active),
      canUpdate: true,
      maxName: LIMITS.name,
      maxChars: LOCAL_BUDGET,
      providerLabel,
    };
  }

  private buildLook(): SettingsSnapshot['look'] {
    const mode = this.deps.getMode();
    if (mode === 'heysimp') {
      const wearing = this.accountActiveRow?.avatar ?? 'ayaka';
      const models: LookModelItem[] = this.accountCatalog.map((m) => {
        const revision = this.effectiveAccountRevision(m);
        const thumbnail = this.getCachedPortrait(m.slug, revision);
        return {
          slug: m.slug,
          name: m.name,
          source: m.source,
          format: m.format,
          revision,
          wearing: m.slug === wearing,
          owned: m.source === 'generated' || m.source === 'uploaded',
          ...(m.unavailable ? { unavailable: m.unavailable } : {}),
          actions: m.actions,
          ...(thumbnail ? { thumbnail } : {}),
        };
      });
      const top = buildToShow(this.pro2dJobs, Date.now(), new Set());
      return {
        wearing,
        appearance: this.deps.getAppearance(),
        models,
        canUploadFile: this.accountImports.length > 0,
        canMakeFromPhoto: Boolean(this.deps.accountCore()),
        preview: this.preview,
        activeJob: top ? summarizeJob(top) : null,
        recentJobs: this.pro2dJobs.slice(0, 6).map(summarizeJob),
        ...(this.pickedUpload ? { pickedUpload: { name: this.pickedUpload.name, size: this.pickedUpload.size } } : {}),
        ...(this.uploadPhase ? { uploadPhase: this.uploadPhase } : {}),
        note: this.lookNote,
        error: '',
      };
    }

    const local = this.deps.localCompanion();
    const wearing = local.activeCharacter.avatar;
    const starterItems: LookModelItem[] = STARTER_BODIES.map((body) => {
      const folder = local.starterFolderPath(body.slug);
      const revision = this.effectiveLocalStarterRevision(body.slug, folder);
      const thumbnail = this.getCachedPortrait(body.slug, revision);
      return {
        slug: body.slug,
        name: body.name,
        source: body.builtin ? 'builtin' : 'starter',
        format: 'pro2d',
        revision,
        wearing: body.slug === wearing,
        owned: false,
        actions: ['preview', 'apply'],
        ...(thumbnail ? { thumbnail } : {}),
      };
    });
    const localItems: LookModelItem[] = local.listModels().map((m) => {
      const thumbnail = this.getCachedPortrait(m.slug, m.revision);
      return {
        slug: m.slug,
        name: m.name,
        source: 'local',
        format: m.format,
        revision: m.revision,
        wearing: m.slug === wearing,
        owned: true,
        actions: ['preview', 'apply', 'rename', 'delete'],
        ...(thumbnail ? { thumbnail } : {}),
      };
    });
    return {
      wearing,
      appearance: this.deps.getAppearance(),
      models: [...starterItems, ...localItems],
      canUploadFile: true,
      canMakeFromPhoto: false,
      preview: this.preview,
      activeJob: null,
      recentJobs: [],
      note: this.lookNote,
      error: '',
    };
  }

  private buildVoice(): SettingsSnapshot['voice'] {
    const mode = this.deps.getMode();
    const muted = !this.deps.getVoiceEnabled();
    const profileView = this.deps.connections().profile.view(false);
    const pocket = this.deps.pocketTts();
    const pocketStatus = pocket.statusView();
    const effectiveProvider = mode === 'heysimp'
      ? profileView.voice
      : (profileView.voice === 'heysimp' ? 'pocket' : profileView.voice);

    if (effectiveProvider === 'heysimp') {
      const stock: VoiceOption[] = STOCK_VOICES.map((v) => ({
        id: v.id,
        name: v.name,
        detail: describeVoice(v),
        gender: v.gender,
        kind: 'stock',
      }));
      const cloned: VoiceOption[] = this.accountClonedVoices.map((c) => ({
        id: ownVoice(c.id),
        name: c.name,
        detail: c.status === 'ready' ? 'Your cloned voice' : c.problem || `Status: ${c.status}`,
        kind: 'cloned',
        status: c.status,
        removable: true,
      }));
      return {
        muted,
        provider: 'heysimp',
        selectedVoiceId: this.accountActiveRow?.voice ?? STOCK_VOICES[0]!.id,
        voices: [...cloned, ...stock],
        pocketStatus: pocketStatus.status,
        pocketProgress: pocketStatus.progress,
        pocketNote: pocketStatus.note,
        canClone: Boolean(this.deps.accountCore()),
        compatible: { ...profileView.tts },
        systemVoice: profileView.systemVoice,
        systemVoices: [...this.cachedSystemVoices],
      };
    }

    if (effectiveProvider === 'system') {
      const sysVoices: VoiceOption[] = this.cachedSystemVoices.length > 0
        ? this.cachedSystemVoices.map((name) => ({
            id: name,
            name,
            detail: 'Installed OS speech voice',
            kind: 'system',
          }))
        : [{
            id: '',
            name: 'Automatic (OS default)',
            detail: 'Your operating system’s default speech voice',
            kind: 'system',
          }];
      const selectedSystem = profileView.systemVoice && sysVoices.some((v) => v.id === profileView.systemVoice)
        ? profileView.systemVoice
        : sysVoices[0]!.id;
      return {
        muted,
        provider: 'system',
        selectedVoiceId: selectedSystem,
        voices: sysVoices,
        pocketStatus: pocketStatus.status,
        pocketProgress: pocketStatus.progress,
        pocketNote: pocketStatus.note,
        canClone: false,
        compatible: { ...profileView.tts },
        systemVoice: profileView.systemVoice,
        systemVoices: [...this.cachedSystemVoices],
      };
    }

    if (effectiveProvider === 'compatible') {
      const compatVoiceId = profileView.tts.voice || 'default';
      const compatModel = profileView.tts.model || 'OpenAI-compatible TTS';
      const compatVoices: VoiceOption[] = [{
        id: compatVoiceId,
        name: compatVoiceId,
        detail: `${compatModel} · ${profileView.tts.url}`,
        kind: 'compatible',
      }];
      return {
        muted,
        provider: 'compatible',
        selectedVoiceId: compatVoiceId,
        voices: compatVoices,
        pocketStatus: pocketStatus.status,
        pocketProgress: pocketStatus.progress,
        pocketNote: pocketStatus.note,
        canClone: false,
        compatible: { ...profileView.tts },
        systemVoice: profileView.systemVoice,
        systemVoices: [...this.cachedSystemVoices],
      };
    }

    const pocketVoices: VoiceOption[] = pocket.listVoices().map((v) => ({
      id: v.id,
      name: v.name,
      detail: v.description,
      ...(v.gender ? { gender: v.gender } : {}),
      kind: v.kind === 'custom' ? 'pocket_custom' : 'pocket_preset',
      removable: v.kind === 'custom',
    }));
    const localCharVoice = mode === 'local' ? this.deps.localCompanion().characterVoice : '';
    const savedPocket = profileView.pocketVoice ?? '';
    const selectedPocket = pocketVoices.some((v) => v.id === localCharVoice)
      ? localCharVoice
      : pocketVoices.some((v) => v.id === savedPocket)
        ? savedPocket
        : DEFAULT_POCKET_VOICE_ID;

    return {
      muted,
      provider: 'pocket',
      selectedVoiceId: selectedPocket,
      voices: pocketVoices,
      pocketStatus: pocketStatus.status,
      pocketProgress: pocketStatus.progress,
      pocketNote: pocketStatus.note,
      canClone: true,
      compatible: { ...profileView.tts },
      systemVoice: profileView.systemVoice,
      systemVoices: [...this.cachedSystemVoices],
    };
  }

  private buildModules(): ModulesState {
    const mod = this.deps.modules();
    if (!mod) {
      return { available: false, runningTitle: null, runningMode: null, modules: [], notice: '' };
    }
    return { available: true, ...mod.snapshot() };
  }

  /** The model to set up in a tier when nobody has picked one. */
  private suggestedModel(tier: HardwareTierId): HardwareModelOption {
    const cfg = this.deps.getLocalLlmConfig();
    // A model that is already here keeps working, even if another would be suggested today.
    if (cfg.backend !== 'ollama' && !cfg.model) {
      for (const file of this.deps.localLlm().status().installedGgufs) {
        const present = findModelOptionByGguf(file);
        if (present) return present;
      }
    }
    const id = this.hardware?.recommendedTier === tier ? recommendModel(this.hardware).modelId : undefined;
    return resolveTierModel(tierSpec(tier), id);
  }

  private buildSetupBundle(): SettingsSnapshot['engine']['local']['setupBundle'] {
    const localCfg = this.deps.getLocalLlmConfig();
    const llmStatus = this.deps.localLlm().status();
    const pocket = this.deps.pocketTts();
    const local = this.deps.localCompanion();
    const spec = tierSpec(localCfg.tier);
    const matchedByGguf = localCfg.backend !== 'ollama' && localCfg.model
      ? findModelOptionByGguf(localCfg.model)
      : undefined;
    const activeOpt = matchedByGguf ?? spec.models.find((m) =>
      localCfg.backend === 'ollama'
        ? m.ollamaTag.toLowerCase() === localCfg.model.toLowerCase()
        : m.ggufFilename.toLowerCase() === localCfg.model.toLowerCase(),
    );
    const opt = activeOpt ?? this.suggestedModel(localCfg.tier);

    const llmInstalled = localCfg.backend === 'ollama'
      ? llmStatus.ollamaRunning && llmStatus.ollamaModels.some((m) => m === opt.ollamaTag || m.startsWith(`${opt.ollamaTag}:`))
      : llmStatus.llamaServerInstalled && llmStatus.installedGgufs.includes(opt.ggufFilename);
    const pocketStatus = pocket.statusView();
    const pocketInstalled = pocketStatus.status === 'ready';
    const whisperInstalled = this.deps.whisperInstalled?.() ?? false;
    const cachedStarters = STARTER_BODIES
      .filter((body) => Boolean(local.starterFolderPath(body.slug)))
      .map((body) => body.slug);
    const startersInstalled = cachedStarters.length === STARTER_BODIES.length;

    const mergeState = (
      id: LocalDownloadItemId,
      installed: boolean,
      base: Omit<LocalDownloadItemState, 'id' | 'installed' | 'status' | 'progress' | 'note'>,
    ): LocalDownloadItemState => {
      const live = this.bundleProgress[id];
      if (live && (live.status === 'downloading' || live.status === 'needs_signin' || live.status === 'error')) {
        if (installed && live.status !== 'downloading') {
          return { id, ...base, installed: true, status: 'ready', progress: 1, note: 'Installed' };
        }
        return { id, ...base, installed, ...live };
      }
      if (id === 'llm' && (llmStatus.state === 'downloading' || llmStatus.state === 'starting')) {
        return { id, ...base, installed, status: 'downloading', progress: llmStatus.progress, note: llmStatus.note };
      }
      if (id === 'pocket_tts' && pocket.statusView().status === 'downloading') {
        const pv = pocket.statusView();
        return { id, ...base, installed, status: 'downloading', progress: pv.progress, note: pv.note };
      }
      return {
        id,
        ...base,
        installed,
        status: installed ? 'ready' : 'idle',
        progress: installed ? 1 : 0,
        note: installed ? 'Ready' : '',
      };
    };

    return {
      running: this.bundleRunning,
      cachedStarters,
      items: [
        mergeState('whisper', whisperInstalled, {
          label: 'Speech to text',
          detail: 'Whisper · listens to your mic locally',
          sizeLabel: '~103 MB',
          sizeGb: 0.1,
        }),
        mergeState('llm', llmInstalled, {
          label: 'LLM',
          detail: localCfg.backend === 'ollama'
            ? `${opt.name} via Ollama`
            : `${opt.name} · built-in local AI`,
          sizeLabel: `~${opt.downloadGb.toFixed(1)} GB`,
          sizeGb: opt.downloadGb,
        }),
        mergeState('pocket_tts', pocketInstalled, {
          label: 'Text to speech',
          detail: 'Pocket TTS · built-in local voices',
          sizeLabel: '~270 MB',
          sizeGb: 0.27,
        }),
        mergeState('starters', startersInstalled, {
          label: 'Starter 2D avatars',
          detail: cachedStarters.length
            ? `${cachedStarters.length}/${STARTER_BODIES.length} downloaded`
            : 'Default 2D character bodies',
          sizeLabel: '~40 MB',
          sizeGb: 0.04,
        }),
      ],
    };
  }

  private buildEngine(): SettingsSnapshot['engine'] {
    const conn = this.deps.connections();
    const connView = conn.profile.view(conn.agentPaired);
    const llmStatus = this.deps.localLlm().status();
    const localCfg = this.deps.getLocalLlmConfig();

    return {
      heysimp: {
        chatModel: this.accountChatModel,
        models: CHAT_MODELS.map(({ id, name, about }) => ({ id, name, about })),
        spending: this.accountSpending,
        chatOverride: connView.chat,
        ollamaUrl: connView.ollama.url,
        ollamaModel: connView.ollama.model,
        compatible: { ...connView.llm },
        agentPaired: conn.agentPaired,
        agentWaiting: conn.agentWaiting,
        agentGuidePath: conn.agentInstructionFile,
        workBridgeAvailable: Boolean(this.deps.accountCore()),
      },
      local: {
        backend: localCfg.backend,
        hardware: this.hardware,
        recommendation: this.hardware ? recommendModel(this.hardware) : null,
        tiers: HARDWARE_TIERS,
        selectedTier: localCfg.tier,
        ollamaRunning: llmStatus.ollamaRunning,
        ollamaUrl: localCfg.ollamaUrl || llmStatus.ollamaUrl,
        ollamaModels: llmStatus.ollamaModels,
        selectedModel: localCfg.model || llmStatus.activeModel,
        llamaServerInstalled: llmStatus.llamaServerInstalled,
        installedGgufs: llmStatus.installedGgufs,
        setupState: llmStatus.state,
        setupProgress: llmStatus.progress,
        setupNote: llmStatus.note,
        setupBundle: this.buildSetupBundle(),
        gameFriendlySleep: localCfg.gameFriendlySleep,
        compatible: { ...connView.llm },
        agentPaired: conn.agentPaired,
        agentWaiting: conn.agentWaiting,
        agentGuidePath: conn.agentInstructionFile,
      },
    };
  }

  private buildStatus(): { ok: boolean; label: string } {
    const mode = this.deps.getMode();
    if (mode === 'heysimp') {
      const signIn = this.deps.getSignIn();
      if (!signIn.signedIn) return { ok: false, label: 'Sign in to connect' };
      const who = this.accountActiveRow?.name || 'Connected';
      return { ok: true, label: `HeySimp · ${who}` };
    }
    const cfg = this.deps.getLocalLlmConfig();
    const llm = this.deps.localLlm().status();
    if (cfg.backend === 'ollama') {
      if (llm.ollamaRunning && (cfg.model || llm.ollamaModels.length)) {
        return { ok: true, label: `Local · ${cfg.model || llm.ollamaModels[0]}` };
      }
      return { ok: false, label: 'Local · Set up Ollama' };
    }
    if (cfg.backend === 'llama_server') {
      if (llm.llamaServerInstalled && (cfg.model || llm.installedGgufs.length)) {
        return { ok: true, label: `Local · ${cfg.model || llm.installedGgufs[0]}` };
      }
      return { ok: false, label: 'Local · Set up engine' };
    }
    if (cfg.backend === 'compatible') {
      const model = this.deps.connections().profile.view(false).llm.model;
      return model ? { ok: true, label: `Local · ${model}` } : { ok: false, label: 'Local · Add API model' };
    }
    const paired = this.deps.connections().agentPaired;
    return paired
      ? { ok: true, label: 'Local · CLI Agent' }
      : { ok: false, label: 'Local · Pair CLI Agent' };
  }

  buildSnapshot(): SettingsSnapshot {
    const mode = this.deps.getMode();
    const skydive = this.deps.getSkydive?.();
    return {
      mode,
      tab: this.tab,
      firstRun: this.deps.isFirstRun(),
      signIn: this.deps.getSignIn(),
      characters: this.buildCharacters(),
      activeCharacterId: mode === 'heysimp' ? this.deps.accountCharacterId() : this.deps.localCompanion().characterId,
      personality: this.buildPersonality(),
      look: this.buildLook(),
      ...(skydive ? { skydive } : {}),
      voice: this.buildVoice(),
      modules: this.buildModules(),
      engine: this.buildEngine(),
      status: this.buildStatus(),
      notice: this.notice,
      error: this.error,
    };
  }

  /** Called when background starter caching completes for a slug; upgrades active fallback preview live. */
  async onStarterCached(slug: string): Promise<void> {
    if (this.closed) return;
    if (this.preview && this.preview.model.slug === slug && this.preview.url === null) {
      if (this.deps.getMode() === 'local') {
        await this.selectLocalPreview(slug).catch(() => undefined);
      } else {
        await this.selectAccountPreview(slug).catch(() => undefined);
      }
      this.emit();
    }
  }

  private async selectLocalPreview(slug: string): Promise<void> {
    const { seq, signal } = this.beginPreviewSelection();
    this.lookNote = '';
    const local = this.deps.localCompanion();
    const localModel = local.listModels().find((m) => m.slug === slug);
    if (localModel) {
      const file = local.modelFilePath(slug);
      if (!file) throw new Error('Model file missing on disk.');
      if (seq !== this.previewSeq || this.closed || signal.aborted) return;
      const isFolder = localModel.storage === 'folder';
      const url = isFolder
        ? this.previewAssets.selectLocalFolder(file)
        : this.previewAssets.selectLocalPackage(file, localModel.format);
      this.preview = {
        model: {
          slug: localModel.slug,
          name: localModel.name,
          source: 'uploaded',
          format: localModel.format,
          revision: localModel.revision,
          mappingRevision: 0,
          size: localModel.size,
          actions: ['preview', 'apply', 'rename', 'delete'],
        },
        url,
        draft: false,
        asset: { format: localModel.format, revision: localModel.revision, mappingRevision: 0, packaged: !isFolder, mapping: null },
      };
      return;
    }

    const starter = STARTER_BODIES.find((b) => b.slug === slug);
    if (!starter) throw new Error('Model not found.');
    let folder = local.starterFolderPath(slug);
    let cacheReason: 'auth_required' | 'unavailable' | undefined;
    if (!folder && this.deps.ensureStarterBundle) {
      const fetched = await this.deps.ensureStarterBundle(slug, signal).catch(() => ({ cached: false, reason: 'unavailable' as const }));
      if (seq !== this.previewSeq || this.closed || signal.aborted) return;
      cacheReason = fetched.reason;
      if (fetched.cached) {
        folder = local.starterFolderPath(slug);
        if (local.activeCharacter.avatar === slug) local.refreshModel();
      }
    }
    if (seq !== this.previewSeq || this.closed || signal.aborted) return;
    const url = folder ? this.previewAssets.selectLocalFolder(folder) : null;
    if (!folder) {
      this.previewAssets.clear();
      this.lookNote = cacheReason === 'auth_required'
        ? 'Sign in to HeySimp once to cache the 5 starter 2D bodies for offline Local Mode, or click Import file to load any .vrm, .pro2d, .zip, or Pro2D model.json from your PC.'
        : 'Starter 2D files are not cached locally yet. Sign in to HeySimp once to download them for offline use, or import any .vrm, .pro2d, .zip, or Pro2D model.json.';
    }
    const revision = this.effectiveLocalStarterRevision(slug, folder);
    this.preview = {
      model: {
        slug: starter.slug,
        name: starter.name,
        source: starter.builtin ? 'builtin' : 'starter',
        format: 'pro2d',
        revision,
        mappingRevision: 0,
        size: 0,
        actions: ['preview', 'apply'],
      },
      url,
      draft: false,
      asset: { format: 'pro2d', revision, mappingRevision: 0, packaged: false, mapping: null },
    };
  }

  private async selectAccountPreview(slug: string): Promise<void> {
    const { seq, signal } = this.beginPreviewSelection();
    this.lookNote = '';
    const core = this.deps.accountCore();
    const library = this.deps.accountLibrary();
    if (!core || !library) throw new Error('Sign in to preview HeySimp models.');
    let entry = this.accountCatalog.find((m) => m.slug === slug);
    if (!entry) {
      await this.refreshAccountCatalog();
      if (seq !== this.previewSeq || this.closed || signal.aborted) return;
      entry = this.accountCatalog.find((m) => m.slug === slug);
    }
    if (!entry) throw new Error('Model not found.');

    let detail: AvatarDetail = entry;
    if (entry.source === 'uploaded') {
      try {
        detail = await library.detail(entry.slug, signal);
      } catch (err) {
        if (seq !== this.previewSeq || this.closed || signal.aborted) return;
        this.deps.log?.(
          `settingsHub: detail lookup failed for ${entry.slug}, falling back to catalog entry: ${err instanceof Error ? err.message : String(err)}`,
        );
        detail = { ...entry, mapping: null };
      }
      if (seq !== this.previewSeq || this.closed || signal.aborted) return;
    }

    const tuning = await desktopTuning(core, detail, AbortSignal.any([signal, AbortSignal.timeout(PREVIEW_TUNING_TIMEOUT_MS)]));
    if (seq !== this.previewSeq || this.closed || signal.aborted) return;

    const model = availableEntry(detail, this.formats);
    const packaged = model.source === 'uploaded';
    const starterDir = (!packaged && (model.source === 'builtin' || model.source === 'starter'))
      ? this.deps.localCompanion().starterFolderPath(model.slug)
      : null;
    const useLocalStarter = Boolean(starterDir && starterFolderMatchesRevision(starterDir, model.revision));
    const url = packaged
      ? this.previewAssets.selectUpload(model, (m, sig) => library.access(m, sig))
      : useLocalStarter
        ? this.previewAssets.selectLocalFolder(starterDir!)
        : this.previewAssets.select(core.worker, model.slug, model);
    const revision = this.effectiveAccountRevision(model);
    this.preview = {
      model,
      url,
      draft: Boolean(this.uploadDraftId && this.uploadDraftSlug === model.slug),
      asset: {
        format: model.format,
        revision,
        mappingRevision: model.mappingRevision,
        packaged,
        mapping: detail.mapping ?? null,
        tuning,
      },
    };
  }

  private prepareThumbnailTarget(slug: string): { target: ModelThumbnailTarget | null; cached: string | null } {
    if (this.deps.getMode() === 'local') {
      const local = this.deps.localCompanion();
      const localModel = local.listModels().find((m) => m.slug === slug);
      if (localModel) {
        const cached = this.getCachedPortrait(localModel.slug, localModel.revision);
        if (cached) return { target: null, cached };
        const file = local.modelFilePath(slug);
        if (!file) return { target: null, cached: null };
        const isFolder = localModel.storage === 'folder';
        const slot = isFolder
          ? this.thumbnailAssets.registerLocalFolder(file)
          : this.thumbnailAssets.registerLocalPackage(file);
        return {
          cached: null,
          target: {
            slug: localModel.slug,
            revision: localModel.revision,
            url: slot.url,
            format: localModel.format,
            packaged: !isFolder,
            token: slot.token,
          },
        };
      }

      const starter = STARTER_BODIES.find((b) => b.slug === slug);
      if (!starter) return { target: null, cached: null };
      const folder = local.starterFolderPath(slug);
      const revision = this.effectiveLocalStarterRevision(slug, folder);
      const cached = this.getCachedPortrait(slug, revision);
      if (cached) return { target: null, cached };
      if (folder) {
        const slot = this.thumbnailAssets.registerLocalFolder(folder);
        return {
          cached: null,
          target: { slug, revision, url: slot.url, format: 'pro2d', packaged: false, token: slot.token },
        };
      }
      if (starter.builtin && this.deps.builtInAvailable) {
        return {
          cached: null,
          target: { slug, revision, url: null, format: 'pro2d', packaged: false, token: randomUUID() },
        };
      }
      return { target: null, cached: null };
    }

    const core = this.deps.accountCore();
    const library = this.deps.accountLibrary();
    if (!core || !library) return { target: null, cached: null };
    const entry = this.accountCatalog.find((m) => m.slug === slug);
    if (!entry || entry.unavailable) return { target: null, cached: null };
    const revision = this.effectiveAccountRevision(entry);
    const cached = this.getCachedPortrait(entry.slug, revision);
    if (cached) return { target: null, cached };

    const packaged = entry.source === 'uploaded';
    if (packaged) {
      const slot = this.thumbnailAssets.registerUpload(entry, (m, sig) => library.access(m, sig));
      return {
        cached: null,
        target: { slug: entry.slug, revision, url: slot.url, format: entry.format, packaged: true, token: slot.token },
      };
    }

    const starterDir = (entry.source === 'builtin' || entry.source === 'starter')
      ? this.deps.localCompanion().starterFolderPath(entry.slug)
      : null;
    const useLocalStarter = Boolean(starterDir && starterFolderMatchesRevision(starterDir, entry.revision));
    const slot = useLocalStarter
      ? this.thumbnailAssets.registerLocalFolder(starterDir!)
      : this.thumbnailAssets.registerBundle(core.worker, entry.slug, entry);
    return {
      cached: null,
      target: { slug: entry.slug, revision, url: slot.url, format: entry.format, packaged: false, token: slot.token },
    };
  }

  async act(action: SettingsAction): Promise<SettingsActionResult> {
    if (this.closed) return { snapshot: this.buildSnapshot() };

    // Background thumbnail prep/release never clears active notices/errors or broadcasts full snapshots.
    if (action.type === 'prepareModelThumbnail') {
      try {
        const { target, cached } = this.prepareThumbnailTarget(action.slug);
        return { snapshot: this.buildSnapshot(), thumbnailTarget: target, cachedThumbnail: cached };
      } catch (err) {
        this.deps.log?.(`settingsHub: prepareModelThumbnail failed for ${action.slug}: ${err instanceof Error ? err.message : String(err)}`);
        return { snapshot: this.buildSnapshot(), thumbnailTarget: null, cachedThumbnail: null };
      }
    }
    if (action.type === 'releaseModelThumbnail') {
      if (action.token) this.thumbnailAssets.release(action.token);
      if (action.slug && action.revision && typeof action.data === 'string' && isPortrait(action.data)) {
        this.setCachedPortrait(action.slug, action.revision, action.data);
      }
      return { snapshot: this.buildSnapshot() };
    }

    this.error = '';
    this.notice = '';

    try {
      switch (action.type) {
        case 'snapshot': {
          await this.refreshAll();
          return { snapshot: this.buildSnapshot() };
        }
        case 'setMode': {
          this.clearPreview();
          this.thumbnailAssets.clear();
          this.pickedUpload = undefined;
          this.uploadDraftId = '';
          this.uploadDraftSlug = '';
          await this.deps.setMode(action.mode);
          await this.refreshAll();
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'setTab': {
          this.tab = action.tab;
          if (action.tab === 'voice') this.warmPocketIfInstalled();
          if (action.tab === 'overview' || action.tab === 'engine' || action.tab === 'voice' || action.tab === 'look') {
            await this.refreshAll();
          }
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'signInGoogle': {
          this.clearPreview();
          this.thumbnailAssets.clear();
          await this.deps.signInGoogle();
          await this.refreshAll();
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'signInPassword': {
          this.clearPreview();
          this.thumbnailAssets.clear();
          await this.deps.signInPassword(action.email, action.password);
          await this.refreshAll();
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'signInCancel': {
          this.deps.signInCancel();
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'signOut': {
          await this.deps.signOut();
          this.clearPreview();
          this.thumbnailAssets.clear();
          this.portraitCache.clear();
          this.uploadDraftId = '';
          this.uploadDraftSlug = '';
          this.accountCharacters = [];
          this.accountActiveRow = null;
          this.accountCatalog = [];
          this.pro2dJobs = [];
          this.stopPro2dPolling();
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }

        // --- Characters & Personality ---
        case 'selectCharacter': {
          this.clearPreview();
          if (this.deps.getMode() === 'heysimp') {
            await this.deps.accountChooseCharacter(action.id);
            await this.refreshAll();
            if (this.tab === 'look') {
              const wearing = this.accountActiveRow?.avatar ?? 'ayaka';
              await this.selectAccountPreview(wearing).catch(() => undefined);
            }
          } else {
            this.deps.localCompanion().chooseCharacter(action.id);
            if (this.tab === 'look') {
              const wearing = this.deps.localCompanion().activeCharacter.avatar;
              await this.selectLocalPreview(wearing).catch(() => undefined);
            }
          }
          this.notice = 'Switched character.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'createCharacter': {
          const preset = action.presetId ? presetById(action.presetId) : undefined;
          if (this.deps.getMode() === 'heysimp') {
            const core = this.deps.accountCore();
            if (!core) throw new Error('Sign in to create a HeySimp character.');
            const row = preset
              ? await addPreset(core.store, preset.id)
              : await createAccountCharacter(core.store, {
                  name: action.name.trim(),
                  personality: action.personality.trim() || 'Warm, friendly and curious.',
                  voice: STOCK_VOICES[0]!.id,
                  avatar: action.avatar || 'ayaka',
                });
            await this.deps.accountChooseCharacter(row.id);
            await this.refreshAll();
          } else {
            const local = this.deps.localCompanion();
            if (preset) {
              const existing = local.listCharacters(true).find((c) => c.preset === preset.id || c.id === preset.id);
              if (existing) {
                if (existing.archived) local.archiveCharacter(existing.id, false);
                local.chooseCharacter(existing.id);
              } else {
                const created = local.createCharacter({
                  name: preset.name,
                  personality: preset.personality,
                  avatar: preset.avatar,
                  voice: STARTER_BODIES.find((b) => b.slug === preset.id)?.pocketVoice ?? NEW_CHARACTER_VOICE_ID,
                  preset: preset.id,
                  tagline: preset.tagline,
                  traits: [...preset.traits],
                });
                local.chooseCharacter(created.id);
              }
            } else {
              const created = local.createCharacter({
                name: action.name.trim(),
                personality: action.personality.trim() || 'Warm, curious and friendly.',
                avatar: action.avatar || 'ayaka',
                voice: NEW_CHARACTER_VOICE_ID,
              });
              local.chooseCharacter(created.id);
            }
          }
          this.notice = 'Character ready.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'archiveCharacter': {
          if (this.deps.getMode() === 'heysimp') {
            const core = this.deps.accountCore();
            if (!core) throw new Error('Sign in first.');
            await core.store.archiveCharacter(action.id);
            const remaining = await core.store.listCharacters();
            if (remaining[0]) await this.deps.accountChooseCharacter(remaining[0].id);
            await this.refreshAll();
          } else {
            this.deps.localCompanion().archiveCharacter(action.id, true);
          }
          this.notice = 'Character archived.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'savePersonality': {
          const draft = readDraft(action.draft);
          const rendered = renderPersona(draft);
          if (!draft.name || !rendered) throw new Error('Enter a name and personality.');
          if (this.deps.getMode() === 'heysimp') {
            const core = this.deps.accountCore();
            const row = this.accountActiveRow;
            if (!core || !row) throw new Error('Choose a character first.');
            const createNew = action.createNew || row.preset !== null;
            const changes = {
              name: draft.name,
              voice: row.voice,
              ...(createNew ? { avatar: row.avatar } : {}),
              personality: draft.personality,
              backstory: draft.description,
              speakingStyle: draft.style,
              sheet: rendered,
            };
            const saved = createNew
              ? await createAccountCharacter(core.store, changes)
              : await updateAccountCharacter(core.store, row.id, changes);
            if (!saved) throw new Error('Could not save character.');
            if (saved.id === row.id) this.deps.accountEditedCharacter(saved);
            else await this.deps.accountChooseCharacter(saved.id);
            await this.refreshAll();
          } else {
            const local = this.deps.localCompanion();
            if (action.createNew) {
              const created = local.createCharacter({
                name: draft.name,
                personality: rendered,
                studio: draft,
                avatar: local.activeCharacter.avatar,
                voice: local.activeCharacter.voice,
              });
              local.chooseCharacter(created.id);
            } else {
              local.updateCharacter(local.characterId, {
                name: draft.name,
                personality: rendered,
                backstory: draft.description,
                speakingStyle: draft.style,
                studio: draft,
              });
            }
          }
          this.notice = 'Personality saved.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'assistPersonality': {
          const draft = readDraft(action.draft);
          const prompt = JSON.stringify({
            name: draft.name,
            personality: draft.personality,
            traits: draft.traits,
            style: draft.style,
            description: draft.description,
          });
          const messages = [
            {
              role: 'system' as const,
              content: 'Rewrite this character personality into one or two vivid, natural paragraphs under 900 characters. Return only the revised personality text.',
            },
            { role: 'user' as const, content: prompt },
          ];
          let assistedText = '';
          if (this.deps.getMode() === 'heysimp' && this.deps.accountCore()) {
            const answer = await ask(this.deps.accountCore()!.worker, {
              feature: 'character', model: DEFAULT_WRITER_MODEL, messages, maxTokens: 600,
            }, 60_000, this.abort.signal);
            assistedText = answer.text.trim();
          } else {
            const cfg = this.deps.getLocalLlmConfig();
            const llm = this.deps.localLlm();
            if (cfg.backend === 'ollama' && cfg.model) {
              assistedText = await llm.chatStreamOllama(cfg.ollamaUrl, cfg.model, messages, { signal: this.abort.signal });
            } else if (cfg.backend === 'llama_server' && cfg.model) {
              const spec = tierSpec(cfg.tier);
              await llm.ensureLlamaServer({ preferGpu: cfg.tier !== 'no_gpu', signal: this.abort.signal });
              await llm.startLlamaServer(cfg.model, {
                ctxSize: spec.primary.ctxSize,
                gpuLayers: cfg.tier === 'no_gpu' ? 0 : 99,
                signal: this.abort.signal,
              });
              assistedText = await llm.chatStreamLlamaServer(messages, { signal: this.abort.signal });
            } else {
              assistedText = await this.deps.connections().profile.complete(messages, this.abort.signal);
            }
          }
          return { snapshot: this.buildSnapshot(), assistedText };
        }
        case 'importCard': {
          const file = await this.deps.pickCardFile();
          if (!file) return { snapshot: this.buildSnapshot() };
          const ext = path.extname(file).toLowerCase();
          if (!['.png', '.json', '.charx', '.txt'].includes(ext)) throw new Error('Choose a PNG, JSON, CHARX, or TXT card.');
          const fh = await open(file, 'r');
          let bytes: Buffer;
          try {
            const info = await fh.stat();
            if (!info.isFile() || info.size <= 0 || info.size > MAX_CARD_BYTES) throw new Error('Card must be under 32 MB.');
            bytes = Buffer.alloc(info.size);
            await fh.read(bytes, 0, info.size, 0);
          } finally {
            await fh.close();
          }
          const parsed = readCard(bytes, ext);
          const draft = { ...blankDraft(parsed.data.name, parsed.data.personality), ...parsed.data };
          return { snapshot: this.buildSnapshot(), importedDraft: { draft, warnings: parsed.warnings, format: parsed.format } };
        }
        case 'exportCard': {
          const draft = readDraft(action.draft);
          const dest = await this.deps.pickCardExport();
          if (!dest) return { snapshot: this.buildSnapshot(), exported: false };
          const json = exportCard(shareable(draft));
          await writeFile(dest, json, { mode: 0o600 });
          this.notice = 'Exported V2 character card.';
          this.emit();
          return { snapshot: this.buildSnapshot(), exported: true };
        }

        // --- Look & Models ---
        case 'listModels': {
          this.formats = AVATAR_FORMATS.filter((f) => action.formats.includes(f));
          await this.refreshAll();
          const wearing = this.deps.getMode() === 'heysimp'
            ? (this.accountActiveRow?.avatar ?? 'ayaka')
            : this.deps.localCompanion().activeCharacter.avatar;
          const previewMissing = this.preview && this.deps.getMode() === 'heysimp' &&
            !this.uploadDraftId &&
            !this.accountCatalog.some((m) => m.slug === this.preview!.model.slug);
          if (!this.preview || previewMissing) {
            try {
              if (this.deps.getMode() === 'heysimp') {
                const initialSlug = this.accountCatalog.some((m) => m.slug === wearing)
                  ? wearing
                  : (this.accountCatalog[0]?.slug ?? '');
                if (initialSlug) await this.selectAccountPreview(initialSlug);
              } else {
                const local = this.deps.localCompanion();
                const localKnown = isStarterBody(wearing) || local.listModels().some((m) => m.slug === wearing);
                const initialSlug = localKnown ? wearing : (STARTER_BODIES[0]?.slug ?? 'ayaka');
                await this.selectLocalPreview(initialSlug);
              }
            } catch {
              // Ignore preview errors when listing.
            }
          }
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'refreshModels': {
          if (this.deps.getMode() === 'heysimp') {
            await Promise.all([this.refreshAccountCatalog(), this.refreshPro2dJobs()]);
            const currentSlug = this.preview?.model.slug ?? this.accountActiveRow?.avatar ?? 'ayaka';
            const refreshed = this.accountCatalog.find((m) => m.slug === currentSlug)
              ?? (!this.uploadDraftId ? this.accountCatalog[0] : undefined);
            if (
              refreshed &&
              (!this.preview ||
                this.preview.model.slug !== refreshed.slug ||
                this.preview.asset.revision !== this.effectiveAccountRevision(refreshed))
            ) {
              await this.selectAccountPreview(refreshed.slug).catch(() => undefined);
            }
          } else if (this.preview) {
            await this.selectLocalPreview(this.preview.model.slug).catch(() => undefined);
          }
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'previewModel': {
          if (this.deps.getMode() === 'heysimp') await this.selectAccountPreview(action.slug);
          else await this.selectLocalPreview(action.slug);
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'useModel': {
          let slug = action.slug ?? this.preview?.model.slug;
          if (!slug) throw new Error('Choose a model first.');
          if (this.deps.getMode() === 'heysimp') {
            const core = this.deps.accountCore();
            const library = this.deps.accountLibrary();
            const charId = this.deps.accountCharacterId();
            if (!core || !library || !charId) throw new Error('Sign in and select a character first.');
            if (this.uploadDraftId && (!action.slug || action.slug === this.uploadDraftSlug)) {
              const savedDetail = await library.save(this.uploadDraftId, action.mapping);
              this.uploadDraftId = '';
              this.uploadDraftSlug = '';
              slug = savedDetail.slug;
              await this.refreshAccountCatalog();
              await this.selectAccountPreview(savedDetail.slug);
            } else if (this.preview?.model.slug !== slug) {
              await this.selectAccountPreview(slug).catch(() => undefined);
            }
            const saved = await setAvatar(core.store, charId, slug);
            if (!saved) throw new Error('Could not apply model.');
            this.accountActiveRow = saved;
            this.accountCharacters = this.accountCharacters.map((c) => (c.id === saved.id ? { ...c, avatar: saved.avatar } : c));
            if (this.deps.accountAppliedModel && this.preview && this.preview.model.slug === slug) {
              this.deps.accountAppliedModel(saved, { ...this.preview.model, mapping: this.preview.asset.mapping }, this.preview.asset.tuning);
            } else {
              await this.deps.accountRefreshModel();
            }
          } else {
            const local = this.deps.localCompanion();
            if (!local.starterFolderPath(slug) && this.deps.ensureStarterBundle) {
              await this.deps.ensureStarterBundle(slug, this.abort.signal).catch(() => undefined);
            }
            local.updateCharacter(local.characterId, { avatar: slug });
            local.refreshModel();
            if (this.preview?.model.slug !== slug) {
              await this.selectLocalPreview(slug).catch(() => undefined);
            }
          }
          this.notice = 'Look updated.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'saveModel': {
          if (this.deps.getMode() === 'heysimp' && this.uploadDraftId) {
            const library = this.deps.accountLibrary();
            if (!library) throw new Error('Sign in first.');
            const savedDetail = await library.save(this.uploadDraftId, action.mapping);
            this.uploadDraftId = '';
            this.uploadDraftSlug = '';
            await this.refreshAccountCatalog();
            await this.selectAccountPreview(savedDetail.slug);
            this.notice = 'Model saved to your library.';
          }
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'pickModelFile': {
          const file = await this.deps.pickModelFile();
          if (!file) return { snapshot: this.buildSnapshot() };
          if (this.deps.getMode() === 'local') {
            const record = await this.deps.localCompanion().importModel(file);
            await this.selectLocalPreview(record.slug);
            this.notice = `Imported ${record.name}.`;
            this.emit();
            return { snapshot: this.buildSnapshot() };
          }
          const body = await openAsBlob(file);
          const name = path.basename(file);
          const kind = checkModelFile({ name, size: body.size });
          if (!this.accountImports.some((f) => (kind === 'zip' ? f !== 'vrm' : f === 'vrm'))) {
            throw new ModelProblem('Uploads for this format are unavailable.');
          }
          this.pickedUpload = { name, size: body.size, body, requestId: randomUUID() };
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'confirmUploadModel': {
          const library = this.deps.accountLibrary();
          const picked = this.pickedUpload;
          if (!library || !picked) throw new Error('Choose a model file first.');
          const result = await library.upload(picked, picked.requestId, (phase) => {
            this.uploadPhase = phase;
            this.emit();
          }, this.abort.signal);
          this.uploadPhase = '';
          if (!result.model || (result.state !== 'valid' && result.state !== 'saved')) {
            if (result.state === 'failed') {
              picked.requestId = randomUUID();
              await library.cancel(result.id).catch(() => undefined);
            }
            throw new ModelProblem(result.error || 'Model validation is still running. Retry in a moment.');
          }
          this.pickedUpload = undefined;
          this.uploadDraftId = result.state === 'saved' ? '' : result.id;
          this.uploadDraftSlug = result.state === 'saved' ? '' : result.model.slug;
          await this.refreshAccountCatalog();
          await this.selectAccountPreview(result.model.slug);
          this.notice = 'Preview ready. Click Use this look to apply.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'cancelModelUpload': {
          this.pickedUpload = undefined;
          this.uploadPhase = '';
          const draft = this.uploadDraftId;
          this.uploadDraftId = '';
          this.uploadDraftSlug = '';
          if (draft) await this.deps.accountLibrary()?.cancel(draft).catch(() => undefined);
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'renameModel': {
          const clean = action.name.trim();
          if (!clean || clean.length > AVATAR_LIMITS.name) throw new Error('Use 1–64 characters.');
          if (this.deps.getMode() === 'local') {
            this.deps.localCompanion().renameModel(action.slug, clean);
            await this.selectLocalPreview(action.slug);
          } else {
            const library = this.deps.accountLibrary();
            const entry = this.accountCatalog.find((m) => m.slug === action.slug);
            if (!library || !entry) throw new Error('Model not found.');
            await library.update(entry.slug, { revision: entry.revision, name: clean });
            await this.refreshAccountCatalog();
            await this.selectAccountPreview(entry.slug);
          }
          this.notice = 'Model renamed.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'deleteModel': {
          if (this.deps.getMode() === 'local') {
            const local = this.deps.localCompanion();
            const model = local.listModels().find((m) => m.slug === action.slug);
            if (!model) throw new Error('Model not found.');
            const wearers = local.listCharacters(true).filter((c) => c.avatar === action.slug).map((c) => c.name);
            if (!await this.deps.confirmDeleteModel(model.name, wearers)) return { snapshot: this.buildSnapshot() };
            local.deleteModel(action.slug);
            this.clearPreview();
          } else {
            const core = this.deps.accountCore();
            const library = this.deps.accountLibrary();
            const cleanup = this.deps.accountCleanup();
            const entry = this.accountCatalog.find((m) => m.slug === action.slug);
            if (!core || !library || !cleanup || !entry) throw new Error('Model not found.');
            if (!await this.deps.confirmDeleteModel(entry.name, [])) return { snapshot: this.buildSnapshot() };
            await cleanup.retire(core, library, entry.slug);
            this.clearPreview();
            await this.refreshAccountCatalog();
            await this.deps.accountRefreshModel();
          }
          this.notice = 'Model deleted.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'makeFromPhoto': {
          const core = this.deps.accountCore();
          if (!core) throw new Error('Sign in to HeySimp to generate a Pro2D avatar from a photo.');
          const file = await this.deps.pickPhotoFile();
          if (!file) return { snapshot: this.buildSnapshot() };
          const mime = mimeForImage(file);
          if (!mime) throw new Error('Choose a PNG, JPEG, or WebP portrait.');
          const bytes = await readFile(file);
          if (!bytes.length || bytes.length > MAX_PHOTO_BYTES) throw new Error('Choose a portrait image up to 15 MB.');
          const name = action.name.trim().slice(0, NEW_AVATAR_NAME_MAX) || path.basename(file, path.extname(file)).slice(0, NEW_AVATAR_NAME_MAX);
          try {
            const raw = await sendPro2d(core.worker, pro2dRequests.createJob({
              image: bytes.toString('base64'),
              mime,
              name,
            }), this.abort.signal);
            const job = parsePro2dJob(raw);
            if (job) this.pro2dJobs = [job, ...this.pro2dJobs.filter((j) => j.jobId !== job.jobId)];
            await this.refreshPro2dJobs();
            this.notice = `Submitted "${name}". Your new Pro2D model is building.`;
          } catch (err) {
            throw new Error(pro2dUploadWordsFor(err, 'Could not submit your photo right now.'));
          }
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'tweakModel': {
          const core = this.deps.accountCore();
          if (!core) throw new Error('Sign in to tweak a model.');
          const prompt = action.prompt.trim();
          if (!prompt) throw new Error('Describe the tweak you want.');
          const entry = this.accountCatalog.find((m) => m.slug === action.slug);
          try {
            const raw = await sendPro2d(core.worker, pro2dRequests.edit(action.slug, {
              prompt,
              parentHash: entry?.revision ?? null,
            }), this.abort.signal);
            const job = parsePro2dJob(raw);
            if (job) this.pro2dJobs = [job, ...this.pro2dJobs.filter((j) => j.jobId !== job.jobId)];
            await this.refreshPro2dJobs();
            this.notice = 'Tweak submitted.';
          } catch (err) {
            throw new Error(pro2dUploadWordsFor(err, 'Could not submit that tweak.'));
          }
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'copyStarterModel': {
          const core = this.deps.accountCore();
          if (!core) throw new Error('Sign in first.');
          try {
            const raw = await sendPro2d(core.worker, pro2dRequests.copy(action.slug, action.name ?? null), this.abort.signal);
            const job = parsePro2dJob(raw);
            if (job) this.pro2dJobs = [job, ...this.pro2dJobs.filter((j) => j.jobId !== job.jobId)];
            await this.refreshPro2dJobs();
            this.notice = 'Copying starter so you can customize it.';
          } catch (err) {
            throw new Error(pro2dWordsFor(err, 'Could not copy that starter.'));
          }
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'replyPro2dJob': {
          const core = this.deps.accountCore();
          if (!core) throw new Error('Sign in first.');
          try {
            await sendPro2d(core.worker, pro2dRequests.reply(action.jobId, action.answer), this.abort.signal);
            await this.refreshPro2dJobs();
            this.notice = 'Answer sent.';
          } catch (err) {
            throw new Error(pro2dUploadWordsFor(err, 'Could not send that answer.'));
          }
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'refreshPro2dJobs': {
          await this.refreshPro2dJobs();
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'setAppearance': {
          this.deps.setAppearance(action.appearance);
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'setSkydive': {
          if (!this.deps.getSkydive?.() || !this.deps.setSkydive) throw new Error('Skydive companion requires Windows.');
          if (typeof action.enabled !== 'boolean' || typeof action.speak !== 'boolean') {
            throw new Error('Invalid Skydive settings.');
          }
          this.deps.setSkydive(action.enabled, action.enabled && action.speak);
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'copySkydiveInstruction': {
          const skydive = this.deps.getSkydive?.();
          if (!skydive?.enabled || !skydive.speak) throw new Error('Turn on Speak replies first.');
          const instruction = 'Show each final reply as one short, plain text note on screen starting with "HeySimp says:" followed by your answer.';
          if (!this.deps.copySetup?.(instruction)) throw new Error('Could not copy the Skydive instruction.');
          this.notice = 'Copied. Paste into Custom instructions in Skydive settings.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }

        // --- Voice ---
        case 'setMuted': {
          this.deps.setVoiceEnabled(!action.muted);
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'selectVoice': {
          const cur = this.deps.connections().profile.view(false);
          const mode = this.deps.getMode();
          const effectiveProvider = action.provider ?? (mode === 'heysimp'
            ? cur.voice
            : (cur.voice === 'heysimp' ? 'pocket' : cur.voice));

          if (effectiveProvider === 'heysimp' && mode === 'heysimp') {
            const core = this.deps.accountCore();
            const row = this.accountActiveRow;
            if (!core || !row) throw new Error('Choose a character first.');
            if (cur.voice !== 'heysimp') {
              this.deps.connections().profile.save({ ...cur, voice: 'heysimp' });
            }
            const updated = await updateAccountCharacter(core.store, row.id, {
              name: row.name,
              personality: row.personality,
              backstory: row.backstory,
              speakingStyle: row.speakingStyle,
              traits: row.traits,
              sheet: row.sheet,
              voice: action.voiceId,
            });
            if (updated) {
              this.accountActiveRow = updated;
              this.deps.accountEditedCharacter(updated);
            }
          } else if (effectiveProvider === 'system') {
            this.deps.connections().profile.save({ ...cur, voice: 'system', systemVoice: action.voiceId });
          } else if (effectiveProvider === 'compatible') {
            this.deps.connections().profile.save({
              ...cur,
              voice: 'compatible',
              tts: { ...cur.tts, voice: action.voiceId || cur.tts.voice },
            });
          } else {
            if (mode === 'local') {
              const local = this.deps.localCompanion();
              local.updateCharacter(local.characterId, { voice: action.voiceId });
            }
            this.deps.connections().profile.save({ ...cur, voice: 'pocket', pocketVoice: action.voiceId });
            void this.deps.pocketTts().ensurePresetVoice(action.voiceId, this.abort.signal).catch(() => undefined);
          }
          this.notice = 'Voice updated.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'previewVoice': {
          let audioBase64 = '';
          const sampleLine = "Hi, it's me. This is how I sound when we talk.";
          const cur = this.deps.connections().profile.view(false);
          const mode = this.deps.getMode();
          const voiceMode = mode === 'heysimp'
            ? cur.voice
            : (cur.voice === 'heysimp' ? 'pocket' : cur.voice);

          if (voiceMode === 'heysimp' && mode === 'heysimp') {
            const core = this.deps.accountCore();
            if (!core) throw new Error('Sign in to preview HeySimp voices.');
            const clip = await previewAccountVoice(core.worker, action.voiceId, this.abort.signal);
            audioBase64 = toBase64(clip.audio);
          } else if (voiceMode === 'pocket') {
            const pocket = this.deps.pocketTts();
            if (!pocket.ready && !lightVoice(action.voiceId)) {
              await pocket.prepare((f) => {
                this.emit();
                void f;
              }, this.abort.signal);
            }
            audioBase64 = await pocket.speak(sampleLine, {
              voiceId: action.voiceId,
              requirePresetSample: true,
              signal: this.abort.signal,
            });
          } else if (voiceMode === 'system') {
            audioBase64 = await this.deps.connections().profile.speak(sampleLine, this.abort.signal, {
              ...cur,
              voice: 'system',
              systemVoice: action.voiceId,
            });
          } else {
            audioBase64 = await this.deps.connections().profile.speak(sampleLine, this.abort.signal, {
              ...cur,
              voice: 'compatible',
              tts: { ...cur.tts, voice: action.voiceId || cur.tts.voice },
            });
          }
          return { snapshot: this.buildSnapshot(), audioBase64 };
        }
        case 'cloneVoice': {
          const file = await this.deps.pickAudioFile();
          if (!file) return { snapshot: this.buildSnapshot() };
          const name = action.name.trim() || path.basename(file, path.extname(file)).slice(0, 40);
          const cur = this.deps.connections().profile.view(false);
          const useHeySimpClone = this.deps.getMode() === 'heysimp' && cur.voice === 'heysimp';
          if (useHeySimpClone) {
            const core = this.deps.accountCore();
            if (!core) throw new Error('Sign in to clone a voice on HeySimp.');
            const bytes = await readFile(file);
            if (!bytes.length || bytes.length > MAX_VOICE_BYTES) throw new Error('Choose a recording up to 10 MB.');
            const blob = new Blob([bytes]);
            await cloneAccountVoice(core.worker, name, blob, { bytes: bytes.length, head: bytes.subarray(0, 16) }, this.abort.signal);
            await this.refreshAll();
            this.notice = `Voice "${name}" submitted for cloning.`;
          } else {
            const added = await this.deps.pocketTts().importVoice(name, file);
            if (this.deps.getMode() === 'local') {
              this.deps.localCompanion().updateCharacter(this.deps.localCompanion().characterId, { voice: added.id });
            }
            this.deps.connections().profile.save({ ...cur, voice: 'pocket', pocketVoice: added.id });
            this.notice = `Added local voice "${added.name}".`;
          }
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'deleteVoice': {
          const cur = this.deps.connections().profile.view(false);
          if (this.deps.getMode() === 'heysimp' && cur.voice === 'heysimp') {
            const core = this.deps.accountCore();
            if (!core) throw new Error('Sign in first.');
            const rawId = action.voiceId.startsWith('own:') ? action.voiceId.slice(4) : action.voiceId;
            await core.worker.deleteVoice(rawId, this.abort.signal);
            await this.refreshAll();
          } else {
            await this.deps.pocketTts().deleteVoice(action.voiceId);
          }
          this.notice = 'Voice removed.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'setupPocketTts': {
          const pocket = this.deps.pocketTts();
          await pocket.prepare(() => this.emit(), this.abort.signal);
          const cur = this.deps.connections().profile.view(false);
          if (this.deps.getMode() === 'local') {
            this.deps.connections().profile.save({ ...cur, voice: 'pocket' });
          }
          this.notice = 'Pocket TTS is ready.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'saveVoiceAdvanced': {
          const cur = this.deps.connections().profile.view(false);
          const next: ProviderUpdate = {
            ...cur,
            voice: action.provider,
            ...(action.systemVoice !== undefined ? { systemVoice: action.systemVoice } : {}),
            ...(action.compatible
              ? {
                  tts: {
                    url: action.compatible.url,
                    model: action.compatible.model,
                    voice: action.compatible.voice,
                    hasKey: cur.tts.hasKey,
                  },
                  ...(action.compatible.key !== undefined ? { ttsKey: action.compatible.key } : {}),
                }
              : {}),
          };
          this.deps.connections().profile.save(next);
          if (action.provider === 'system' && this.cachedSystemVoices.length === 0) {
            this.cachedSystemVoices = await this.deps.systemVoices().catch(() => []);
          }
          this.notice = 'Voice settings saved.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }

        // --- Modules ---
        case 'refreshModules': {
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'startModule': {
          const mod = this.deps.modules();
          if (!mod) throw new Error('Modules unavailable in this build.');
          await mod.startModule(action.installationId, action.replay);
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'stopModule': {
          const mod = this.deps.modules();
          if (mod) await mod.stopModule();
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'installStarterModule': {
          const mod = this.deps.modules();
          if (!mod) throw new Error('Modules unavailable.');
          await mod.installStarter(action.starterId);
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'installModuleFile': {
          const mod = this.deps.modules();
          if (!mod) throw new Error('Modules unavailable.');
          await mod.installFile();
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'installModuleGithub': {
          const mod = this.deps.modules();
          if (!mod) throw new Error('Modules unavailable.');
          await mod.installGithub(action.repo);
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'removeModule': {
          const mod = this.deps.modules();
          if (!mod) throw new Error('Modules unavailable.');
          await mod.removeModule(action.installationId);
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'openModulesWindow': {
          this.deps.modules()?.open();
          return { snapshot: this.buildSnapshot() };
        }

        // --- AI Engine ---
        case 'setHeySimpChatModel': {
          const core = this.deps.accountCore();
          if (!core) throw new Error('Sign in first.');
          const chosen = modelFor(action.modelId);
          await core.store.updateProfile({ chatModel: chosen });
          this.accountChatModel = chosen;
          const cur = this.deps.connections().profile.view(false);
          if (cur.chat !== 'heysimp') {
            this.deps.connections().profile.save({ ...cur, chat: 'heysimp' });
          }
          this.notice = 'Chat model updated.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'useHeySimpAgent': {
          const core = this.deps.accountCore();
          if (!core) throw new Error('Sign in first.');
          const conn = this.deps.connections();
          const cur = conn.profile.view(conn.agentPaired);
          if (cur.chat !== 'agent') {
            conn.profile.save({ ...cur, chat: 'agent' });
          }
          this.notice = conn.agentPaired
            ? 'Now chatting with your paired CLI agent.'
            : 'Switched to CLI agent. Copy the 1-line prompt and paste it into Codex or Claude Code to pair.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'setLocalBackend': {
          this.deps.saveLocalLlmConfig({ backend: action.backend });
          const conn = this.deps.connections();
          const cur = conn.profile.view(conn.agentPaired);
          if (action.backend === 'ollama' || action.backend === 'llama_server') {
            this.deps.localLlm().setBackend(action.backend);
          }
          if (action.backend === 'ollama') {
            const cfg = this.deps.getLocalLlmConfig();
            const found = await this.deps.localLlm().checkOllama(cfg.ollamaUrl, this.abort.signal);
            const resolvedModel = cfg.model || (found.running ? found.models[0] ?? '' : '');
            if (resolvedModel && !cfg.model) {
              this.deps.saveLocalLlmConfig({ model: resolvedModel });
            }
            if (resolvedModel) {
              conn.profile.save({ ...cur, chat: 'ollama', ollama: { url: cfg.ollamaUrl, model: resolvedModel } });
            }
          } else if (action.backend === 'llama_server') {
            const cfg = this.deps.getLocalLlmConfig();
            const installed = this.deps.localLlm().listInstalledGgufs();
            if (installed.length && (!cfg.model || !installed.includes(cfg.model))) {
              this.deps.saveLocalLlmConfig({ model: installed[0]! });
            }
            if (cur.chat !== 'llama_server') {
              conn.profile.save({ ...cur, chat: 'llama_server' });
            }
          } else if (action.backend === 'agent') {
            if (cur.chat !== 'agent') {
              conn.profile.save({ ...cur, chat: 'agent' });
            }
            this.notice = conn.agentPaired
              ? 'Now chatting with your paired CLI agent.'
              : 'Switched to CLI agent. Copy the 1-line prompt and paste it into Codex or Claude Code to pair.';
          }
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'setLocalTier': {
          if (!isHardwareTierId(action.tier)) throw new Error('Unknown hardware tier.');
          this.deps.saveLocalLlmConfig({ tier: action.tier });
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'setupLocalTier': {
          const spec = tierSpec(action.tier);
          const opt = action.modelId || action.useAlternative
            ? resolveTierModel(spec, action.modelId, action.useAlternative)
            : this.suggestedModel(action.tier);
          const llm = this.deps.localLlm();
          llm.setBackend(action.backend);
          this.deps.saveLocalLlmConfig({ backend: action.backend, tier: action.tier });
          if (action.backend === 'ollama') {
            const url = this.deps.getLocalLlmConfig().ollamaUrl;
            const check = await llm.checkOllama(url, this.abort.signal);
            if (!check.running) {
              throw new Error('Ollama is not running on this PC. Start Ollama first, or switch back to Built-in (llama-server).');
            }
            if (!check.models.includes(opt.ollamaTag)) {
              await llm.pullOllamaModel(opt.ollamaTag, url, () => this.emit(), this.abort.signal);
            }
            this.deps.saveLocalLlmConfig({ model: opt.ollamaTag });
            const cur = this.deps.connections().profile.view(false);
            this.deps.connections().profile.save({ ...cur, chat: 'ollama', ollama: { url, model: opt.ollamaTag } });
            this.notice = `${opt.name} is ready in Ollama.`;
          } else {
            await llm.ensureLlamaServer({
              preferGpu: action.tier !== 'no_gpu',
              progress: () => this.emit(),
              signal: this.abort.signal,
            });
            await llm.downloadGguf(opt, () => this.emit(), this.abort.signal);
            this.deps.saveLocalLlmConfig({ model: opt.ggufFilename });
            const cur = this.deps.connections().profile.view(false);
            this.deps.connections().profile.save({ ...cur, chat: 'llama_server' });
            this.notice = `${opt.name} is ready to run locally.`;
            void llm.practice(opt.ggufFilename, { ctxSize: opt.ctxSize, gpuLayers: action.tier === 'no_gpu' ? 0 : 99, signal: this.abort.signal });
          }
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'downloadLocalBundle': {
          if (this.bundleRunning) return { snapshot: this.buildSnapshot() };
          const requested = new Set<LocalDownloadItemId>(action.items);
          if (!requested.size) throw new Error('Check at least one item to download.');
          if (!isHardwareTierId(action.tier)) throw new Error('Unknown hardware tier.');

          const controller = new AbortController();
          this.bundleAbort = controller;
          this.bundleRunning = true;
          const signal = AbortSignal.any([this.abort.signal, controller.signal]);
          this.deps.saveLocalLlmConfig({ tier: action.tier });
          for (const id of requested) {
            this.bundleProgress[id] = { status: 'idle', progress: 0, note: 'Queued…' };
          }
          this.emit();

          const finished: string[] = [];
          const issues: string[] = [];

          try {
            // 1. Whisper speech recognition (~103 MB — fast)
            if (requested.has('whisper') && !signal.aborted) {
              if (this.deps.whisperInstalled?.()) {
                this.bundleProgress.whisper = { status: 'ready', progress: 1, note: 'Ready' };
              } else if (this.deps.prepareWhisper) {
                this.bundleProgress.whisper = { status: 'downloading', progress: 0.02, note: 'Downloading Whisper…' };
                this.emit();
                try {
                  await this.deps.prepareWhisper((frac) => {
                    this.bundleProgress.whisper = {
                      status: 'downloading',
                      progress: frac,
                      note: `Downloading Whisper (${Math.round(frac * 100)}%)…`,
                    };
                    this.emit();
                  }, signal);
                  this.bundleProgress.whisper = { status: 'ready', progress: 1, note: 'Ready' };
                  finished.push('Whisper');
                } catch (err) {
                  if (!signal.aborted) {
                    const msg = errorMessage(err, 'Whisper download failed.');
                    this.bundleProgress.whisper = { status: 'error', progress: 0, note: msg };
                    issues.push(`Whisper: ${msg}`);
                  }
                }
                this.emit();
              }
            }

            // 2. Pocket TTS local voices (~150 MB — fast)
            if (requested.has('pocket_tts') && !signal.aborted) {
              const pocket = this.deps.pocketTts();
              const ensurePocketActive = () => {
                if (this.deps.getMode() === 'local') {
                  const cur = this.deps.connections().profile.view(false);
                  if (cur.voice !== 'pocket' && cur.voice !== 'compatible') {
                    this.deps.connections().profile.save({ ...cur, voice: 'pocket' });
                  }
                }
              };
              if (pocket.statusView().status === 'ready') {
                ensurePocketActive();
                this.bundleProgress.pocket_tts = { status: 'ready', progress: 1, note: 'Ready' };
              } else {
                this.bundleProgress.pocket_tts = { status: 'downloading', progress: 0.02, note: 'Downloading Pocket TTS…' };
                this.emit();
                try {
                  await pocket.prepare((frac) => {
                    this.bundleProgress.pocket_tts = {
                      status: 'downloading',
                      progress: frac,
                      note: pocket.statusView().note || `Downloading Pocket TTS (${Math.round(frac * 100)}%)…`,
                    };
                    this.emit();
                  }, signal);
                  ensurePocketActive();
                  const voice = lightVoice(this.deps.localCompanion().characterVoice);
                  if (voice) {
                    this.bundleProgress.pocket_tts = { status: 'downloading', progress: 0.99, note: `Downloading ${voice.name}…` };
                    this.emit();
                    // Without it she speaks in the closest Pocket TTS voice, and it is tried again then.
                    await pocket.ensurePresetVoice(voice.id, signal).catch(() => undefined);
                  }
                  this.bundleProgress.pocket_tts = { status: 'ready', progress: 1, note: 'Ready' };
                  finished.push('Pocket TTS');
                } catch (err) {
                  if (!signal.aborted) {
                    const msg = errorMessage(err, 'Pocket TTS download failed.');
                    this.bundleProgress.pocket_tts = { status: 'error', progress: 0, note: msg };
                    issues.push(`Pocket TTS: ${msg}`);
                  }
                }
                this.emit();
              }
            }

            // 3. Starter 2D Pro2D avatars (~40 MB total)
            if (requested.has('starters') && !signal.aborted) {
              const local = this.deps.localCompanion();
              const wantedSlugs = action.starters?.length
                ? STARTER_BODIES.map((b) => b.slug).filter((slug) => action.starters!.includes(slug))
                : STARTER_BODIES.map((b) => b.slug);
              const missing = wantedSlugs.filter((slug) => !local.starterFolderPath(slug));
              if (!missing.length) {
                this.bundleProgress.starters = { status: 'ready', progress: 1, note: 'All selected avatars ready' };
              } else if (!this.deps.ensureStarterBundle) {
                this.bundleProgress.starters = {
                  status: 'needs_signin',
                  progress: 0,
                  note: 'Sign in to HeySimp once to download starter 2D avatars.',
                };
              } else {
                let authBlocked = false;
                let doneCount = 0;
                for (let i = 0; i < missing.length; i++) {
                  if (signal.aborted) break;
                  const slug = missing[i]!;
                  const label = STARTER_BODIES.find((b) => b.slug === slug)?.name ?? slug;
                  this.bundleProgress.starters = {
                    status: 'downloading',
                    progress: i / missing.length,
                    note: `Downloading ${label} (${i + 1}/${missing.length})…`,
                  };
                  this.emit();
                  const res = await this.deps.ensureStarterBundle(slug, signal).catch(() => ({ cached: false, reason: 'unavailable' as const }));
                  if (res.cached) {
                    doneCount += 1;
                    if (local.activeCharacter.avatar === slug) local.refreshModel();
                  } else if (res.reason === 'auth_required') {
                    authBlocked = true;
                    break;
                  }
                }
                if (!signal.aborted) {
                  if (authBlocked) {
                    this.bundleProgress.starters = {
                      status: 'needs_signin',
                      progress: 0,
                      note: 'Sign in to HeySimp once to download starter 2D avatars, or import any 2D/3D file in Look & Models.',
                    };
                  } else if (doneCount === missing.length) {
                    this.bundleProgress.starters = { status: 'ready', progress: 1, note: 'All starter 2D avatars ready' };
                    finished.push('Starter 2D Avatars');
                  } else {
                    this.bundleProgress.starters = {
                      status: 'error',
                      progress: doneCount / missing.length,
                      note: `Downloaded ${doneCount}/${missing.length} starter avatars. Retry when online.`,
                    };
                    issues.push('Some starter 2D avatars could not download');
                  }
                }
                this.emit();
              }
            }

            // 4. Local AI Brain (`llama-server` default, or Ollama if explicitly requested)
            if (requested.has('llm') && !signal.aborted) {
              const cfg = this.deps.getLocalLlmConfig();
              const backend: LocalLlmBackend = action.backend ?? (cfg.backend === 'ollama' ? 'ollama' : 'llama_server');
              const spec = tierSpec(action.tier);
              const opt = action.modelId || action.useAlternative
                ? resolveTierModel(spec, action.modelId, action.useAlternative)
                : this.suggestedModel(action.tier);
              const llm = this.deps.localLlm();
              llm.setBackend(backend);
              this.deps.saveLocalLlmConfig({ backend, tier: action.tier });
              this.bundleProgress.llm = { status: 'downloading', progress: 0.02, note: `Setting up ${opt.name}…` };
              this.emit();
              try {
                if (backend === 'ollama') {
                  const check = await llm.checkOllama(cfg.ollamaUrl, signal);
                  if (!check.running) {
                    throw new Error('Ollama is not running. Start Ollama or reset to Built-in in Advanced.');
                  }
                  if (!check.models.includes(opt.ollamaTag)) {
                    await llm.pullOllamaModel(opt.ollamaTag, cfg.ollamaUrl, (frac, note) => {
                      this.bundleProgress.llm = { status: 'downloading', progress: frac, note };
                      this.emit();
                    }, signal);
                  }
                  this.deps.saveLocalLlmConfig({ model: opt.ollamaTag });
                  const cur = this.deps.connections().profile.view(false);
                  this.deps.connections().profile.save({ ...cur, chat: 'ollama', ollama: { url: cfg.ollamaUrl, model: opt.ollamaTag } });
                } else {
                  await llm.ensureLlamaServer({
                    preferGpu: action.tier !== 'no_gpu',
                    progress: (frac, note) => {
                      this.bundleProgress.llm = { status: 'downloading', progress: frac * 0.12, note };
                      this.emit();
                    },
                    signal,
                  });
                  await llm.downloadGguf(opt, (frac, note) => {
                    this.bundleProgress.llm = { status: 'downloading', progress: 0.12 + frac * 0.88, note };
                    this.emit();
                  }, signal);
                  this.deps.saveLocalLlmConfig({ model: opt.ggufFilename });
                  const cur = this.deps.connections().profile.view(false);
                  this.deps.connections().profile.save({ ...cur, chat: 'llama_server' });
                  void llm.practice(opt.ggufFilename, { ctxSize: opt.ctxSize, gpuLayers: action.tier === 'no_gpu' ? 0 : 99, signal: this.abort.signal });
                }
                this.bundleProgress.llm = { status: 'ready', progress: 1, note: `${opt.name} ready` };
                finished.push(opt.name);
              } catch (err) {
                if (!signal.aborted) {
                  const msg = errorMessage(err, 'AI model download failed.');
                  this.bundleProgress.llm = { status: 'error', progress: 0, note: msg };
                  issues.push(`AI Brain: ${msg}`);
                }
              }
              this.emit();
            }

            if (signal.aborted) {
              for (const id of requested) {
                if (this.bundleProgress[id]?.status === 'downloading' || this.bundleProgress[id]?.note === 'Queued…') {
                  this.bundleProgress[id] = { status: 'idle', progress: 0, note: 'Cancelled' };
                }
              }
              this.notice = 'Local setup cancelled.';
            } else if (issues.length) {
              this.error = issues[0]!;
            } else if (finished.length) {
              this.notice = `Ready: ${finished.join(', ')}.`;
            } else {
              this.notice = 'Everything selected is already set up.';
            }
          } finally {
            if (this.bundleAbort === controller) this.bundleAbort = null;
            this.bundleRunning = false;
            this.emit();
          }
          return { snapshot: this.buildSnapshot() };
        }
        case 'cancelLocalBundle': {
          this.bundleAbort?.abort();
          this.notice = 'Cancelling downloads…';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'selectLocalModel': {
          const url = action.ollamaUrl?.trim() || this.deps.getLocalLlmConfig().ollamaUrl;
          const cleanModel = action.model.trim();
          const prevBackend = this.deps.getLocalLlmConfig().backend;
          const nextBackend = action.backend ?? prevBackend;
          if (this.deps.getMode() === 'local') {
            this.deps.saveLocalLlmConfig({ backend: nextBackend, model: cleanModel, ollamaUrl: url });
            if (nextBackend === 'ollama' || nextBackend === 'llama_server') {
              this.deps.localLlm().setBackend(nextBackend);
            }
          }
          const conn = this.deps.connections();
          const cur = conn.profile.view(conn.agentPaired);
          if (nextBackend === 'ollama' && cleanModel) {
            conn.profile.save({ ...cur, chat: 'ollama', ollama: { url, model: cleanModel } });
          } else if (nextBackend === 'llama_server' && this.deps.getMode() === 'local') {
            conn.profile.save({ ...cur, chat: 'llama_server' });
          }
          const display = findModelOptionByGguf(cleanModel)?.name ?? cleanModel;
          this.notice = cleanModel ? `Selected ${display}.` : 'Updated Ollama address.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'refreshLocalEngine': {
          this.hardware = null;
          await this.refreshHardware();
          const cfg = this.deps.getLocalLlmConfig();
          await this.deps.localLlm().checkOllama(cfg.ollamaUrl, this.abort.signal);
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'setGameFriendlySleep': {
          this.deps.saveLocalLlmConfig({ gameFriendlySleep: action.enabled });
          this.deps.localLlm().setGameFriendlySleep(action.enabled);
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'saveCompatibleLlm': {
          const cur = this.deps.connections().profile.view(false);
          this.deps.connections().profile.save({
            ...cur,
            chat: 'compatible',
            llm: { url: action.url, model: action.model, hasKey: cur.llm.hasKey },
            ...(action.key !== undefined ? { llmKey: action.key } : {}),
          });
          if (this.deps.getMode() === 'local') {
            this.deps.saveLocalLlmConfig({ backend: 'compatible', model: action.model });
          }
          this.notice = 'Custom API model saved.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'copyAgentPrompt': {
          await this.deps.connections().act('copyAgent', undefined, this.abort.signal);
          this.notice = 'Copied 1-line prompt. Paste it into Codex, Claude Code, or any CLI agent.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'copyWorkBridge': {
          await this.deps.connections().act('copyCodex', undefined, this.abort.signal);
          this.notice = 'Work bridge instructions copied.';
          this.emit();
          return { snapshot: this.buildSnapshot() };
        }
        case 'close': {
          this.deps.close();
          return { snapshot: this.buildSnapshot() };
        }
      }
    } catch (err) {
      this.error = modelProblem(err, errorMessage(err, 'Could not complete that action.'));
      this.emit();
      return { snapshot: this.buildSnapshot() };
    }
  }

  close(): void {
    this.closed = true;
    this.stopPro2dPolling();
    this.bundleAbort?.abort();
    this.cancelPreviewSelection();
    this.abort.abort();
    this.previewAssets.clear();
    this.thumbnailAssets.clear();
  }
}
