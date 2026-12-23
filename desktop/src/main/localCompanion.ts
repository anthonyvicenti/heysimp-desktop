/**
 * Local Mode session controller: manages multi-character state, local
 * `.vrm`/`.zip` avatar models, optional extracted starter Pro2D bundles,
 * persistent per-character chat history, and streaming chat + voice replies
 * so Local Mode drives the exact same floating overlay (`overlay.html`) as
 * signed-in HeySimp accounts with zero network dependencies.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { AVATAR_LIMITS } from '../../../engine/core/contract/avatars.ts';
import {
  DEFAULT_EMOTION,
  EMOTIONS,
  EmotionTagFilter,
  isEmotion,
  type Emotion,
} from '../../../engine/core/voice/emotion.ts';
import type { HistoryLine, ModelView, OverlayView } from '../lib/ipc';
import { SpeechPieces, speechPieces } from '../lib/speechPieces';
import {
  checkLocalModelFile,
  DEFAULT_LOCAL_CHARACTER_ID,
  defaultLocalCharacters,
  LocalModelProblem,
  MAX_LOCAL_HISTORY,
  NEW_CHARACTER_VOICE_ID,
  type LocalCharacterRecord,
  type LocalChatRecord,
  type LocalModelRecord,
} from '../lib/localStore';
import { LIMITS, LOCAL_BUDGET, readDraft, renderPersona, type StudioDraft } from '../lib/studio';
import { AvatarAssets } from './avatarAssets';
import { lightVoice } from './lightVoices';
import { DEFAULT_POCKET_VOICE_ID } from './pocketTts';
import { collectModelTextures } from './starterCache';

/** Messages returned per history page (matches `companion.ts` `HISTORY_PAGE`). */
export const LOCAL_HISTORY_PAGE = 30;

const MAX_PROMPT_HISTORY_MESSAGES = 20;
const MAX_PROMPT_HISTORY_CHARS = 20_000;
const MAX_TAGLINE_CHARS = 160;
const MAX_SPEAKING_STYLE_CHARS = 2_000;
const MAX_VOICE_CHARS = 80;
const MAX_TRAITS = 16;

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SAFE_MODEL_FILE_RE = /^[a-z0-9][a-z0-9_-]{0,63}\.(vrm|zip|pro2d)$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const SINGLE_LINE_CONTROL = /[\u0000-\u001f\u007f]/g;

const EMOTION_ALIASES: Readonly<Record<string, Emotion>> = {
  thinking: 'curious',
  thoughtful: 'curious',
  focused: 'curious',
  amused: 'playful',
  teasing: 'playful',
  warm: 'happy',
  cheerful: 'happy',
  hyped: 'excited',
  pumped: 'excited',
  shocked: 'surprised',
  amazed: 'surprised',
  worried: 'concerned',
  nervous: 'concerned',
  cautious: 'concerned',
  annoyed: 'angry',
  frustrated: 'angry',
  calm: 'relaxed',
  chill: 'relaxed',
};

export interface LocalChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LocalSaid {
  id: string;
  text: string;
  emotion: Emotion;
  audio: string;
}

export interface LocalSaidChunk {
  id: string;
  turnId: string;
  seq: number;
  text: string;
  emotion: Emotion;
  audio: string;
  first: boolean;
}

export interface CreateLocalCharacterInput {
  name: string;
  personality: string;
  avatar?: string;
  voice?: string;
  studio?: StudioDraft;
  preset?: string;
  tagline?: string;
  backstory?: string;
  speakingStyle?: string;
  traits?: string[];
}

export type UpdateLocalCharacterPatch = Partial<
  Pick<
    LocalCharacterRecord,
    'name' | 'personality' | 'backstory' | 'speakingStyle' | 'avatar' | 'voice' | 'traits' | 'studio' | 'tagline'
  >
>;

export interface LocalCompanionDeps {
  /** Base folder for Local Mode persistence (e.g. `path.join(userData, 'local')`). */
  folder: string;
  /** Optional directory or directories containing extracted starter Pro2D bundles (`<dir>/<slug>/model.json`). */
  startersDir?: string | readonly string[];
  /**
   * Generate a reply for the given chat messages. Implementations may stream
   * text incrementally via `onDelta` (returning the full string or void) or
   * return the full reply string without calling `onDelta`.
   */
  replyStream: (
    messages: LocalChatMessage[],
    onDelta: (delta: string) => void,
    signal: AbortSignal,
  ) => Promise<string | void>;
  /** Optional voice synthesis returning bare base64 audio (MP3 or WAV), or `''`. */
  speak?: (sentence: string, voiceId: string, signal: AbortSignal) => Promise<string>;
  /** Whether voice output is currently enabled (defaults to `() => true`). */
  voiceOn?: () => boolean;
  /** Whether the overlay is currently speaking (used by `speakFocusReply`). */
  speaking?: () => boolean;
  /** Pushed whenever the overlay view state changes. */
  onView?: (view: OverlayView) => void;
  /** Streamed partial reply text (`''` when cleared). */
  onWriting?: (text: string) => void;
  /** Completed spoken/captioned line with emotion and optional base64 audio. */
  onSaid?: (said: LocalSaid) => void;
  /**
   * Optional streaming sentence callback: when provided alongside `speak`,
   * completed sentences are synthesized and emitted incrementally while the
   * LLM is still streaming so audio playback overlaps with text generation.
   */
  onSaidChunk?: (chunk: LocalSaidChunk) => void;
  /** Called whenever the active character changes. */
  onCharacterChanged?: (character: LocalCharacterRecord) => void;
  /** Optional short user-facing status notice. */
  notice?: (text: string) => void;
  /** Optional clock override for deterministic tests. */
  now?: () => Date;
}

interface PersistedCharactersFile {
  activeCharacterId: string;
  characters: LocalCharacterRecord[];
}

interface PersistedModelsFile {
  models: LocalModelRecord[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const next = `${filePath}.next`;
  writeFileSync(next, JSON.stringify(payload, null, 2), { mode: 0o600 });
  renameSync(next, filePath);
}

function readJsonSafe(filePath: string): unknown {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function cleanSingleLine(value: string, max: number, label: string, required = false): string {
  if (typeof value !== 'string') throw new Error(`Invalid ${label}.`);
  const cleaned = value.replace(SINGLE_LINE_CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (required && !cleaned) throw new Error(`${label} is required.`);
  if (cleaned.length > max) throw new Error(`${label} must be at most ${max} characters.`);
  return cleaned;
}

function cleanMultiline(value: string, max: number, label: string): string {
  if (typeof value !== 'string' || CONTROL_CHARS.test(value)) throw new Error(`Invalid ${label}.`);
  const cleaned = value.replace(/\r\n?/g, '\n').trim();
  if (cleaned.length > max) throw new Error(`${label} must be at most ${max} characters.`);
  return cleaned;
}

function cleanTraits(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (out.length >= MAX_TRAITS) break;
    if (typeof item !== 'string') continue;
    const cleaned = item.replace(SINGLE_LINE_CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, 32);
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

function cleanAvatarSlug(slug: string): string {
  const trimmed = slug.trim();
  if (!SAFE_SLUG_RE.test(trimmed)) throw new Error('Invalid avatar identifier.');
  return trimmed;
}

function normalizeEmotion(raw?: string): Emotion {
  if (!raw) return DEFAULT_EMOTION;
  const key = raw.trim().toLowerCase();
  if (isEmotion(key)) return key;
  return EMOTION_ALIASES[key] ?? DEFAULT_EMOTION;
}

function sanitizeStoredCharacter(raw: unknown, fallbackStamp: string): LocalCharacterRecord | null {
  if (!isObject(raw)) return null;
  const id = typeof raw.id === 'string' && SAFE_ID_RE.test(raw.id) ? raw.id : '';
  const name = typeof raw.name === 'string' ? raw.name.replace(SINGLE_LINE_CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, LIMITS.name) : '';
  if (!id || !name) return null;

  let studio: StudioDraft | undefined;
  if (raw.studio !== undefined) {
    try {
      const parsed = readDraft(raw.studio);
      const rendered = renderPersona(parsed);
      if (rendered && rendered.length <= LOCAL_BUDGET) studio = parsed;
    } catch {
      // Ignore damaged studio draft while keeping the core character record.
    }
  }

  const rawAvatar = typeof raw.avatar === 'string' ? raw.avatar.trim() : '';
  const avatar = SAFE_SLUG_RE.test(rawAvatar) ? rawAvatar : DEFAULT_LOCAL_CHARACTER_ID;
  const preset = typeof raw.preset === 'string' && SAFE_ID_RE.test(raw.preset) ? raw.preset : null;
  const createdAt = typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt)) ? raw.createdAt : fallbackStamp;
  const updatedAt = typeof raw.updatedAt === 'string' && !Number.isNaN(Date.parse(raw.updatedAt)) ? raw.updatedAt : createdAt;

  return {
    id,
    preset,
    name,
    tagline: typeof raw.tagline === 'string' ? raw.tagline.replace(SINGLE_LINE_CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TAGLINE_CHARS) : '',
    personality: typeof raw.personality === 'string' ? raw.personality.replace(/\r\n?/g, '\n').trim().slice(0, LOCAL_BUDGET) : '',
    backstory: typeof raw.backstory === 'string' ? raw.backstory.replace(/\r\n?/g, '\n').trim().slice(0, LOCAL_BUDGET) : '',
    speakingStyle: typeof raw.speakingStyle === 'string' ? raw.speakingStyle.replace(/\r\n?/g, '\n').trim().slice(0, MAX_SPEAKING_STYLE_CHARS) : '',
    avatar,
    voice: typeof raw.voice === 'string' && raw.voice.trim() ? raw.voice.replace(SINGLE_LINE_CONTROL, ' ').trim().slice(0, MAX_VOICE_CHARS) : DEFAULT_POCKET_VOICE_ID,
    traits: cleanTraits(raw.traits),
    ...(studio ? { studio } : {}),
    archived: raw.archived === true,
    createdAt,
    updatedAt,
  };
}

function sanitizeStoredModel(raw: unknown, modelsDir: string, fallbackStamp: string): LocalModelRecord | null {
  if (!isObject(raw)) return null;
  const slug = typeof raw.slug === 'string' && SAFE_SLUG_RE.test(raw.slug) ? raw.slug : '';
  const storage = raw.storage === 'folder' ? 'folder' : 'package';
  const filename = typeof raw.filename === 'string'
    && (storage === 'folder' ? SAFE_SLUG_RE.test(raw.filename) : SAFE_MODEL_FILE_RE.test(raw.filename))
    ? raw.filename
    : '';
  const format = raw.format === 'vrm' || raw.format === 'pro2d' ? raw.format : null;
  if (!slug || !filename || !format) return null;
  const fullPath = path.resolve(modelsDir, filename);
  if (!isInside(modelsDir, fullPath) || !existsSync(fullPath)) return null;
  let actualSize = typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size > 0 ? Math.round(raw.size) : 0;
  try {
    const info = statSync(fullPath);
    if (storage === 'folder') {
      const manifest = path.join(fullPath, 'model.json');
      if (!info.isDirectory() || !existsSync(manifest) || !statSync(manifest).isFile()) return null;
      if (!actualSize) actualSize = statSync(manifest).size;
    } else {
      if (!info.isFile() || info.size < 1 || info.size > AVATAR_LIMITS.bytes) return null;
      actualSize = info.size;
    }
  } catch {
    return null;
  }
  const name = typeof raw.name === 'string'
    ? raw.name.replace(SINGLE_LINE_CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, AVATAR_LIMITS.name) || 'Model'
    : 'Model';
  const revision = typeof raw.revision === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(raw.revision)
    ? raw.revision
    : String(actualSize);
  const createdAt = typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt))
    ? raw.createdAt
    : fallbackStamp;
  return { slug, name, format, ...(storage === 'folder' ? { storage } : {}), filename, size: actualSize, revision, createdAt };
}

function sanitizeStoredChat(raw: unknown, characterId: string): LocalChatRecord | null {
  if (!isObject(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : '';
  const text = typeof raw.text === 'string' ? raw.text.trim() : '';
  const at = typeof raw.at === 'string' && !Number.isNaN(Date.parse(raw.at)) ? raw.at : '';
  if (!id || !text || !at) return null;
  return {
    id,
    characterId,
    who: raw.who === 'you' ? 'you' : 'her',
    text,
    at,
    call: raw.call === true,
  };
}

function buildSystemPrompt(character: LocalCharacterRecord): string {
  const persona = character.personality.trim() || (character.studio ? renderPersona(character.studio) : '');
  const parts: string[] = [
    `You are ${character.name}. Stay in character and speak in the first person.`,
  ];
  if (persona) parts.push(persona);
  if (character.backstory.trim()) parts.push(`Background: ${character.backstory.trim()}`);
  if (character.speakingStyle.trim()) parts.push(`How you speak: ${character.speakingStyle.trim()}`);
  const tags = EMOTIONS.map((e) => `[${e}]`).join(', ');
  parts.push(
    'Reply conversationally in the user\'s language. Keep replies natural and concise for speech (1-3 short sentences, starting with a very short one), with no markdown or stage directions.',
    `Optionally begin your reply with one emotion tag chosen from: ${tags}.`,
  );
  return parts.join('\n\n');
}

export class LocalCompanion {
  readonly avatars = new AvatarAssets();

  private readonly folder: string;
  private readonly charactersFile: string;
  private readonly modelsDir: string;
  private readonly modelsIndexFile: string;
  private readonly historyDir: string;
  private readonly starterDirs: string[];

  private characters: LocalCharacterRecord[] = [];
  private activeId: string = DEFAULT_LOCAL_CHARACTER_ID;
  private models: LocalModelRecord[] = [];

  private modelUrl: string | null = null;
  private modelAsset: ModelView | undefined = undefined;
  private wornKey = '';

  private replying = false;
  /** Settles when the current say() has let go. */
  private turn: Promise<void> = Promise.resolve();
  private hushed = false;
  private error = '';
  private closed = false;
  private generation = 0;
  private lastTimestampMs = 0;
  private sessionAbort = new AbortController();
  private turnAbort: AbortController | null = null;
  private focusAbort: AbortController | null = null;

  constructor(private readonly deps: LocalCompanionDeps) {
    this.folder = path.resolve(deps.folder);
    this.charactersFile = path.join(this.folder, 'characters.json');
    this.modelsDir = path.join(this.folder, 'models');
    this.modelsIndexFile = path.join(this.modelsDir, 'index.json');
    this.historyDir = path.join(this.folder, 'history');

    const extraStarters = deps.startersDir
      ? (typeof deps.startersDir === 'string' ? [deps.startersDir] : [...deps.startersDir])
      : [];
    this.starterDirs = [...new Set([...extraStarters, path.join(this.folder, 'starters')].map((d) => path.resolve(d)))];

    this.loadModels();
    this.loadCharacters();
    this.resolveActiveModel(true);
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private nextTimestampIso(): string {
    const ms = Math.max(this.now().getTime(), this.lastTimestampMs + 1);
    this.lastTimestampMs = ms;
    return new Date(ms).toISOString();
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('Local companion is closed.');
  }

  // --- persistence ---------------------------------------------------------------------------

  private loadModels(): void {
    const raw = readJsonSafe(this.modelsIndexFile);
    const list = isObject(raw) && Array.isArray(raw.models) ? raw.models : [];
    const stamp = this.nowIso();
    const seen = new Set<string>();
    const loaded: LocalModelRecord[] = [];
    for (const item of list) {
      const record = sanitizeStoredModel(item, this.modelsDir, stamp);
      if (!record || seen.has(record.slug)) continue;
      seen.add(record.slug);
      loaded.push(record);
    }
    this.models = loaded;
  }

  private saveModels(): void {
    const payload: PersistedModelsFile = { models: this.models };
    writeJsonAtomic(this.modelsIndexFile, payload);
  }

  private loadCharacters(): void {
    const raw = readJsonSafe(this.charactersFile);
    const stamp = this.nowIso();
    const seen = new Set<string>();
    const loaded: LocalCharacterRecord[] = [];
    if (isObject(raw) && Array.isArray(raw.characters)) {
      for (const item of raw.characters) {
        const record = sanitizeStoredCharacter(item, stamp);
        if (!record || seen.has(record.id)) continue;
        seen.add(record.id);
        loaded.push(record);
      }
    }
    const hasActive = loaded.some((c) => !c.archived);
    this.characters = hasActive ? loaded : this.starterCharacters(stamp);

    const savedActive = isObject(raw) && typeof raw.activeCharacterId === 'string' ? raw.activeCharacterId : '';
    const picked = this.characters.find((c) => c.id === savedActive && !c.archived)
      ?? this.characters.find((c) => c.id === DEFAULT_LOCAL_CHARACTER_ID && !c.archived)
      ?? this.characters.find((c) => !c.archived);
    if (!picked) {
      this.characters = this.starterCharacters(stamp);
      this.activeId = this.characters[0]!.id;
    } else {
      this.activeId = picked.id;
    }
    // Kept from the first start on, so that a later change of the starters' defaults cannot reach them.
    // A file that is there but cannot be read is left for the person to rescue.
    if (!existsSync(this.charactersFile)) {
      try {
        this.saveCharacters();
      } catch {
        // Written with the next change instead.
      }
    }
  }

  /**
   * The starters. Until 0.5.27 they were only written once something about
   * them changed, so a folder with chats and no characters is an earlier
   * install, whose starters keep the full Pocket TTS voices they spoke with.
   */
  private starterCharacters(stamp: string): LocalCharacterRecord[] {
    const starters = defaultLocalCharacters(stamp);
    if (!existsSync(this.historyDir)) return starters;
    return starters.map((c) => ({ ...c, voice: lightVoice(c.voice)?.standIn ?? c.voice }));
  }

  private saveCharacters(): void {
    const payload: PersistedCharactersFile = {
      activeCharacterId: this.activeId,
      characters: this.characters,
    };
    writeJsonAtomic(this.charactersFile, payload);
  }

  private historyFileFor(characterId: string): string {
    if (!SAFE_ID_RE.test(characterId)) throw new Error('Invalid character identifier.');
    const file = path.resolve(this.historyDir, `${characterId}.json`);
    if (!isInside(this.historyDir, file)) throw new Error('Invalid history path.');
    return file;
  }

  private readHistoryRecords(characterId: string): LocalChatRecord[] {
    const file = this.historyFileFor(characterId);
    const raw = readJsonSafe(file);
    if (!Array.isArray(raw)) return [];
    const out: LocalChatRecord[] = [];
    for (const item of raw) {
      const record = sanitizeStoredChat(item, characterId);
      if (record) out.push(record);
    }
    return out.slice(-MAX_LOCAL_HISTORY);
  }

  private writeHistoryRecords(characterId: string, records: LocalChatRecord[]): void {
    const file = this.historyFileFor(characterId);
    writeJsonAtomic(file, records.slice(-MAX_LOCAL_HISTORY));
  }

  // --- avatar resolution ---------------------------------------------------------------------

  /** Resolved disk path for an imported local model, or null if not found. */
  modelFilePath(slug: string): string | null {
    const record = this.models.find((m) => m.slug === slug);
    if (!record) return null;
    const file = path.resolve(this.modelsDir, record.filename);
    if (!isInside(this.modelsDir, file) || !existsSync(file)) return null;
    return file;
  }

  /** Resolved disk path for an extracted starter Pro2D folder if `model.json` exists on disk. */
  starterFolderPath(slug: string): string | null {
    if (!SAFE_SLUG_RE.test(slug)) return null;
    for (const dir of this.starterDirs) {
      const candidate = path.resolve(dir, slug);
      if (!isInside(dir, candidate)) continue;
      const manifest = path.join(candidate, 'model.json');
      try {
        if (existsSync(manifest) && statSync(manifest).isFile()) return candidate;
      } catch {
        // Continue checking fallback starter directories.
      }
    }
    return null;
  }

  private resolveActiveModel(force = false): void {
    const active = this.activeRecord();
    const slug = active.avatar;

    // 1. Locally imported `.vrm`, `.pro2d`/`.zip`, or unpacked Pro2D folder
    const localModel = this.models.find((m) => m.slug === slug);
    if (localModel) {
      const filePath = this.modelFilePath(slug);
      if (filePath) {
        const isFolder = localModel.storage === 'folder';
        const key = `${isFolder ? 'lfolder' : 'pkg'}:${localModel.slug}:${localModel.revision}`;
        if (!force && this.wornKey === key && this.modelUrl) return;
        this.modelUrl = isFolder
          ? this.avatars.selectLocalFolder(filePath)
          : this.avatars.selectLocalPackage(filePath, localModel.format);
        this.modelAsset = {
          format: localModel.format,
          revision: localModel.revision,
          packaged: !isFolder,
          mappingRevision: 0,
          mapping: null,
        };
        this.wornKey = key;
        return;
      }
    }

    // 2. Extracted local starter Pro2D bundle folder on disk (`<startersDir>/<slug>/model.json`)
    const starterDir = this.starterFolderPath(slug);
    if (starterDir) {
      let revision = slug;
      try {
        const stat = statSync(path.join(starterDir, 'model.json'));
        revision = `${slug}-${Math.floor(stat.mtimeMs)}-${stat.size}`;
      } catch {
        // Keep slug revision fallback.
      }
      const key = `folder:${starterDir}:${revision}`;
      if (!force && this.wornKey === key && this.modelUrl) return;
      this.modelUrl = this.avatars.selectLocalFolder(starterDir);
      this.modelAsset = {
        format: 'pro2d',
        revision,
        packaged: false,
        mappingRevision: 0,
        mapping: null,
      };
      this.wornKey = key;
      return;
    }

    // 3. Built-in bundled stage (Ayaka) — zero network errors!
    const key = 'builtin:ayaka';
    if (!force && this.wornKey === key && this.modelUrl === null) return;
    this.avatars.clear();
    this.modelUrl = null;
    this.modelAsset = undefined;
    this.wornKey = key;
  }

  refreshModel(): void {
    if (this.closed) return;
    this.resolveActiveModel(true);
    this.push();
  }

  // --- getters -------------------------------------------------------------------------------

  private activeRecord(): LocalCharacterRecord {
    const found = this.characters.find((c) => c.id === this.activeId && !c.archived)
      ?? this.characters.find((c) => !c.archived);
    if (!found) {
      this.characters = defaultLocalCharacters(this.nowIso());
      this.activeId = this.characters[0]!.id;
      return this.characters[0]!;
    }
    this.activeId = found.id;
    return found;
  }

  get activeCharacter(): LocalCharacterRecord {
    return structuredClone(this.activeRecord());
  }

  get characterId(): string {
    return this.activeRecord().id;
  }

  get characterName(): string {
    return this.activeRecord().name;
  }

  get characterVoice(): string {
    return this.activeRecord().voice;
  }

  get voice(): string {
    return this.characterVoice;
  }

  get signedIn(): boolean {
    return !this.closed;
  }

  get switching(): boolean {
    return false;
  }

  get characterPersona(): { name: string; personality: string; speakingStyle?: string } {
    const active = this.activeRecord();
    return {
      name: active.name,
      personality: active.personality,
      ...(active.speakingStyle ? { speakingStyle: active.speakingStyle } : {}),
    };
  }

  get busy(): boolean {
    return this.replying;
  }

  // --- characters ----------------------------------------------------------------------------

  listCharacters(includeArchived = false): LocalCharacterRecord[] {
    return this.characters
      .filter((c) => includeArchived || !c.archived)
      .map((c) => structuredClone(c));
  }

  characterChoices(): { id: string; name: string }[] {
    return this.characters
      .filter((c) => !c.archived)
      .map(({ id, name }) => ({ id, name }));
  }

  chooseCharacter(id: string): LocalCharacterRecord {
    this.assertOpen();
    const next = this.characters.find((c) => c.id === id);
    if (!next) throw new Error('Character not found.');
    if (next.archived) throw new Error('Restore this character before selecting it.');
    const changed = next.id !== this.activeId;
    if (changed) {
      this.generation += 1;
      this.hush();
      this.replying = false;
      this.error = '';
    }
    this.activeId = next.id;
    this.resolveActiveModel();
    this.saveCharacters();
    const snapshot = structuredClone(next);
    if (changed) this.deps.onCharacterChanged?.(snapshot);
    this.push();
    return snapshot;
  }

  createCharacter(input: CreateLocalCharacterInput): LocalCharacterRecord {
    this.assertOpen();
    let studio: StudioDraft | undefined;
    if (input.studio !== undefined) {
      studio = readDraft(input.studio);
      const rendered = renderPersona(studio);
      if (!rendered || rendered.length > LOCAL_BUDGET) {
        throw new Error('Review the character fields and keep the total sheet within the local limit.');
      }
    }

    const name = cleanSingleLine(input.name, LIMITS.name, 'Name', true);
    const rawPersonality = typeof input.personality === 'string' && input.personality.trim()
      ? input.personality
      : studio
        ? renderPersona(studio)
        : '';
    const personality = cleanMultiline(rawPersonality, LOCAL_BUDGET, 'Personality');
    if (!personality) throw new Error('Personality is required.');

    const avatar = input.avatar !== undefined ? cleanAvatarSlug(input.avatar) : DEFAULT_LOCAL_CHARACTER_ID;
    const voice = input.voice !== undefined
      ? cleanSingleLine(input.voice, MAX_VOICE_CHARS, 'Voice', false) || NEW_CHARACTER_VOICE_ID
      : NEW_CHARACTER_VOICE_ID;
    const preset = input.preset !== undefined && SAFE_ID_RE.test(input.preset) ? input.preset : null;
    const tagline = input.tagline !== undefined ? cleanSingleLine(input.tagline, MAX_TAGLINE_CHARS, 'Tagline', false) : '';
    const backstory = input.backstory !== undefined ? cleanMultiline(input.backstory, LOCAL_BUDGET, 'Backstory') : '';
    const speakingStyle = input.speakingStyle !== undefined
      ? cleanMultiline(input.speakingStyle, MAX_SPEAKING_STYLE_CHARS, 'Speaking style')
      : '';
    const traits = input.traits !== undefined ? cleanTraits(input.traits) : [];

    const stamp = this.nowIso();
    const record: LocalCharacterRecord = {
      id: `char-${randomUUID().slice(0, 12)}`,
      preset,
      name,
      tagline,
      personality,
      backstory,
      speakingStyle,
      avatar,
      voice,
      traits,
      ...(studio ? { studio } : {}),
      archived: false,
      createdAt: stamp,
      updatedAt: stamp,
    };
    this.characters.push(record);
    this.saveCharacters();
    this.push();
    return structuredClone(record);
  }

  updateCharacter(id: string, patch: UpdateLocalCharacterPatch): LocalCharacterRecord {
    this.assertOpen();
    const record = this.characters.find((c) => c.id === id);
    if (!record) throw new Error('Character not found.');

    const next: LocalCharacterRecord = structuredClone(record);
    let avatarChanged = false;

    if (patch.studio !== undefined) {
      const validated = readDraft(patch.studio);
      const rendered = renderPersona(validated);
      if (!rendered || rendered.length > LOCAL_BUDGET) {
        throw new Error('Review the character fields and keep the total sheet within the local limit.');
      }
      next.studio = validated;
      if (patch.personality === undefined) next.personality = rendered;
    }
    if (patch.name !== undefined) {
      next.name = cleanSingleLine(patch.name, LIMITS.name, 'Name', true);
    }
    if (patch.tagline !== undefined) {
      next.tagline = cleanSingleLine(patch.tagline, MAX_TAGLINE_CHARS, 'Tagline', false);
    }
    if (patch.personality !== undefined) {
      const personality = cleanMultiline(patch.personality, LOCAL_BUDGET, 'Personality');
      if (!personality) throw new Error('Personality is required.');
      next.personality = personality;
    }
    if (patch.backstory !== undefined) {
      next.backstory = cleanMultiline(patch.backstory, LOCAL_BUDGET, 'Backstory');
    }
    if (patch.speakingStyle !== undefined) {
      next.speakingStyle = cleanMultiline(patch.speakingStyle, MAX_SPEAKING_STYLE_CHARS, 'Speaking style');
    }
    if (patch.avatar !== undefined) {
      const slug = cleanAvatarSlug(patch.avatar);
      avatarChanged = slug !== next.avatar;
      next.avatar = slug;
    }
    if (patch.voice !== undefined) {
      next.voice = cleanSingleLine(patch.voice, MAX_VOICE_CHARS, 'Voice', false) || 'noelle';
    }
    if (patch.traits !== undefined) {
      next.traits = cleanTraits(patch.traits);
    }

    next.updatedAt = this.nowIso();
    const index = this.characters.findIndex((c) => c.id === id);
    this.characters[index] = next;
    this.saveCharacters();

    if (id === this.activeId) {
      if (avatarChanged) this.resolveActiveModel(true);
      this.push();
    }
    return structuredClone(next);
  }

  archiveCharacter(id: string, archived = true): void {
    this.assertOpen();
    const record = this.characters.find((c) => c.id === id);
    if (!record) throw new Error('Character not found.');

    if (archived) {
      const remaining = this.characters.filter((c) => !c.archived && c.id !== id);
      if (remaining.length === 0) throw new Error('Keep at least one active character.');
      record.archived = true;
      record.updatedAt = this.nowIso();
      if (this.activeId === id) {
        const fallback = remaining.find((c) => c.id === DEFAULT_LOCAL_CHARACTER_ID) ?? remaining[0]!;
        this.generation += 1;
        this.hush();
        this.replying = false;
        this.error = '';
        this.activeId = fallback.id;
        this.resolveActiveModel(true);
        this.saveCharacters();
        this.deps.onCharacterChanged?.(structuredClone(fallback));
        this.push();
        return;
      }
    } else {
      record.archived = false;
      record.updatedAt = this.nowIso();
    }

    this.saveCharacters();
    this.push();
  }

  // --- local models --------------------------------------------------------------------------

  listModels(): LocalModelRecord[] {
    return this.models.map((m) => structuredClone(m));
  }

  async importModel(filePath: string): Promise<LocalModelRecord> {
    this.assertOpen();
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) {
      throw new LocalModelProblem('Choose a valid model file.');
    }
    const resolved = path.resolve(filePath);
    const linkInfo = await lstat(resolved).catch(() => null);
    if (!linkInfo || (!linkInfo.isFile() && !linkInfo.isDirectory())) {
      throw new LocalModelProblem('Choose a valid local model file.');
    }

    // Unpacked Pro2D folder (selected directory or `model.json` inside it)
    if (linkInfo.isDirectory() || /^model\.json$/i.test(path.basename(resolved))) {
      const srcDir = linkInfo.isDirectory() ? resolved : path.dirname(resolved);
      const manifestPath = path.join(srcDir, 'model.json');
      const manifestInfo = await lstat(manifestPath).catch(() => null);
      if (!manifestInfo?.isFile() || manifestInfo.size < 2 || manifestInfo.size > AVATAR_LIMITS.bytes) {
        throw new LocalModelProblem('Choose a Pro2D folder containing a valid model.json.');
      }
      const manifestBytes = await readFile(manifestPath);
      let parsed: unknown;
      try {
        parsed = JSON.parse(manifestBytes.toString('utf8'));
      } catch {
        throw new LocalModelProblem('model.json is not valid JSON.');
      }
      const textures = collectModelTextures(parsed);
      if (!textures.length) {
        throw new LocalModelProblem('This model.json has no valid 2D image layers.');
      }

      const slug = `u_${randomUUID().replace(/-/g, '')}`;
      const destDir = path.resolve(this.modelsDir, slug);
      if (!isInside(this.modelsDir, destDir)) throw new LocalModelProblem('Invalid model destination.');
      const staging = `${destDir}.next`;
      await mkdir(staging, { recursive: true, mode: 0o700 });

      const hash = createHash('sha256').update(manifestBytes);
      let totalSize = manifestBytes.byteLength;
      try {
        await writeFile(path.join(staging, 'model.json'), manifestBytes, { mode: 0o600 });
        for (const rel of textures) {
          const bare = rel.replace(/^layers\//, '');
          const candidateA = path.resolve(srcDir, ...rel.split('/'));
          const candidateB = path.resolve(srcDir, ...bare.split('/'));
          const srcFile = isInside(srcDir, candidateA) && existsSync(candidateA)
            ? candidateA
            : isInside(srcDir, candidateB) && existsSync(candidateB)
              ? candidateB
              : null;
          if (!srcFile) throw new LocalModelProblem(`Missing layer image: ${bare}`);
          const srcStat = await lstat(srcFile);
          if (!srcStat.isFile() || srcStat.size < 1 || totalSize + srcStat.size > AVATAR_LIMITS.expanded) {
            throw new LocalModelProblem('Model layers exceed the maximum allowed size.');
          }
          const bytes = await readFile(srcFile);
          totalSize += bytes.byteLength;
          hash.update(bytes);
          const outFile = path.resolve(staging, ...rel.split('/'));
          if (!isInside(staging, outFile)) throw new LocalModelProblem('Invalid layer path.');
          await mkdir(path.dirname(outFile), { recursive: true, mode: 0o700 });
          await writeFile(outFile, bytes, { mode: 0o600 });
        }
        await mkdir(this.modelsDir, { recursive: true, mode: 0o700 });
        await rename(staging, destDir);
      } catch (err) {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        throw err;
      }

      const folderLabel = path.basename(srcDir)
        .replace(SINGLE_LINE_CONTROL, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, AVATAR_LIMITS.name) || 'Pro2D Model';
      const record: LocalModelRecord = {
        slug,
        name: folderLabel,
        format: 'pro2d',
        storage: 'folder',
        filename: slug,
        size: totalSize,
        revision: hash.digest('hex').slice(0, 16),
        createdAt: this.nowIso(),
      };
      try {
        this.models.unshift(record);
        this.saveModels();
      } catch (failure) {
        this.models = this.models.filter((m) => m.slug !== slug);
        rmSync(destDir, { recursive: true, force: true });
        throw failure;
      }
      return structuredClone(record);
    }

    const baseName = path.basename(resolved);
    const handle = await open(resolved, 'r');
    let bytes: Buffer;
    let kind: 'vrm' | 'zip' | 'folder';
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new LocalModelProblem('Choose a valid local model file.');
      kind = checkLocalModelFile({ name: baseName, size: info.size });
      bytes = await handle.readFile();
      if (bytes.byteLength !== info.size || bytes.byteLength < 1 || bytes.byteLength > AVATAR_LIMITS.bytes) {
        throw new LocalModelProblem('Choose a nonempty file up to 32 MiB.');
      }
    } finally {
      await handle.close();
    }

    if (kind === 'zip' && (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b)) {
      throw new LocalModelProblem('Choose a valid .zip or .pro2d archive.');
    }

    this.assertOpen();
    const format: LocalModelRecord['format'] = kind === 'vrm' ? 'vrm' : 'pro2d';
    const slug = `u_${randomUUID().replace(/-/g, '')}`;
    const ext = kind === 'vrm' ? 'vrm' : 'zip';
    const filename = `${slug}.${ext}`;
    const dest = path.resolve(this.modelsDir, filename);
    if (!isInside(this.modelsDir, dest)) throw new LocalModelProblem('Invalid model destination.');

    const displayName = baseName
      .replace(/\.[^.]+$/, '')
      .replace(SINGLE_LINE_CONTROL, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, AVATAR_LIMITS.name) || 'Model';
    const revision = createHash('sha256').update(bytes).digest('hex').slice(0, 16);

    mkdirSync(this.modelsDir, { recursive: true, mode: 0o700 });
    const temp = `${dest}.next`;
    await writeFile(temp, bytes, { mode: 0o600 });
    await rename(temp, dest);

    const record: LocalModelRecord = {
      slug,
      name: displayName,
      format,
      filename,
      size: bytes.byteLength,
      revision,
      createdAt: this.nowIso(),
    };

    try {
      this.models.unshift(record);
      this.saveModels();
    } catch (failure) {
      this.models = this.models.filter((m) => m.slug !== slug);
      rmSync(dest, { force: true });
      throw failure;
    }

    return structuredClone(record);
  }

  renameModel(slug: string, name: string): LocalModelRecord {
    this.assertOpen();
    const model = this.models.find((m) => m.slug === slug);
    if (!model) throw new Error('Model not found.');
    const cleaned = typeof name === 'string'
      ? name.replace(SINGLE_LINE_CONTROL, ' ').replace(/\s+/g, ' ').trim()
      : '';
    if (!cleaned || cleaned.length > AVATAR_LIMITS.name) {
      throw new LocalModelProblem(`Choose a name of 1–${AVATAR_LIMITS.name} characters.`);
    }
    model.name = cleaned;
    this.saveModels();
    return structuredClone(model);
  }

  deleteModel(slug: string): boolean {
    this.assertOpen();
    const index = this.models.findIndex((m) => m.slug === slug);
    if (index < 0) return false;
    const removed = this.models[index]!;
    this.models.splice(index, 1);

    const filePath = path.resolve(this.modelsDir, removed.filename);
    if (isInside(this.modelsDir, filePath)) {
      rmSync(filePath, { recursive: true, force: true });
    }
    this.saveModels();

    const stamp = this.nowIso();
    let charactersChanged = false;
    let activeAffected = false;
    for (const character of this.characters) {
      if (character.avatar === slug) {
        character.avatar = DEFAULT_LOCAL_CHARACTER_ID;
        character.updatedAt = stamp;
        charactersChanged = true;
        if (character.id === this.activeId) activeAffected = true;
      }
    }
    if (charactersChanged) this.saveCharacters();
    if (activeAffected) {
      this.resolveActiveModel(true);
      this.push();
    }
    return true;
  }

  // --- overlay view & history ----------------------------------------------------------------

  view(): OverlayView {
    const active = this.activeRecord();
    return {
      signedIn: true,
      character: active.name,
      characterId: active.id,
      model: this.modelUrl,
      ...(this.modelAsset ? { asset: this.modelAsset } : {}),
      switching: false,
      busy: this.replying,
      sessions: [],
      ask: null,
      sends: [],
      noticed: '',
      error: this.error,
    };
  }

  push(): void {
    if (!this.closed) this.deps.onView?.(this.view());
  }

  history(before?: string, limit = LOCAL_HISTORY_PAGE): HistoryLine[] {
    const pageLimit = Math.max(1, Math.min(MAX_LOCAL_HISTORY, Math.floor(limit) || LOCAL_HISTORY_PAGE));
    const records = this.readHistoryRecords(this.characterId);
    let slice: LocalChatRecord[];
    if (before) {
      const idx = records.findIndex((r) => r.id === before);
      if (idx <= 0) return [];
      slice = records.slice(Math.max(0, idx - pageLimit), idx);
    } else {
      slice = records.slice(-pageLimit);
    }
    return slice.map(({ id, who, text, at, call }) => ({ id, who, text, at, call }));
  }

  // --- conversation & voice ------------------------------------------------------------------

  private buildMessages(character: LocalCharacterRecord, userText: string): LocalChatMessage[] {
    const history = this.readHistoryRecords(character.id);
    const recent: LocalChatRecord[] = [];
    let chars = 0;
    for (let i = history.length - 1; i >= 0 && recent.length < MAX_PROMPT_HISTORY_MESSAGES; i -= 1) {
      const item = history[i];
      if (!item) continue;
      if (chars + item.text.length > MAX_PROMPT_HISTORY_CHARS) break;
      chars += item.text.length;
      recent.push(item);
    }
    recent.reverse();
    while (recent.length > 0 && recent[0]?.who === 'her') recent.shift();

    return [
      { role: 'system', content: buildSystemPrompt(character) },
      ...recent.map((line): LocalChatMessage => ({
        role: line.who === 'you' ? 'user' : 'assistant',
        content: line.text,
      })),
      { role: 'user', content: userText },
    ];
  }

  async say(text: string): Promise<void> {
    const clean = text.trim();
    if (!clean || this.closed) return;
    if (this.replying) {
      // One answer at a time, unless they stopped this one: then the next waits for it to let go.
      if (!this.hushed) return;
      await this.turn;
      if (this.closed || this.replying) return;
    }
    let settle = (): void => undefined;
    this.turn = new Promise((resolve) => { settle = resolve; });

    const character = this.activeCharacter;
    const generation = this.generation;
    const controller = new AbortController();
    this.turnAbort = controller;
    const signal = AbortSignal.any([this.sessionAbort.signal, controller.signal]);

    this.replying = true;
    this.hushed = false;
    this.error = '';
    this.push();

    const herRecordId = `msg-${randomUUID().slice(0, 12)}`;
    const filter = new EmotionTagFilter();
    let receivedDelta = false;
    let visible = '';

    const streamTts = Boolean(
      this.deps.onSaidChunk && this.deps.speak && (this.deps.voiceOn ? this.deps.voiceOn() : true),
    );
    const pieces = new SpeechPieces();
    let ttsTail: Promise<void> = Promise.resolve();
    let chunkSeq = 0;
    let emittedChunks = 0;

    const queueSentence = (sentence: string): void => {
      const spoken = sentence.trim();
      if (!streamTts || !spoken || !this.deps.speak || !this.deps.onSaidChunk) return;
      const speakFn = this.deps.speak;
      const emitChunk = this.deps.onSaidChunk;
      const seq = chunkSeq;
      chunkSeq += 1;
      ttsTail = ttsTail.then(async () => {
        if (signal.aborted || this.hushed || generation !== this.generation || this.closed) return;
        if (this.deps.voiceOn && !this.deps.voiceOn()) return;
        let audio = '';
        try {
          audio = (await speakFn(spoken, character.voice, signal)) || '';
        } catch {
          audio = '';
        }
        if (!audio || signal.aborted || this.hushed || generation !== this.generation || this.closed) return;
        if (this.deps.voiceOn && !this.deps.voiceOn()) return;
        const first = emittedChunks === 0;
        emittedChunks += 1;
        emitChunk({
          id: `${herRecordId}:${seq}`,
          turnId: herRecordId,
          seq,
          text: spoken,
          emotion: filter.emotion ?? DEFAULT_EMOTION,
          audio,
          first,
        });
      });
    };

    try {
      const messages = this.buildMessages(character, clean);
      const returned = await this.deps.replyStream(
        messages,
        (delta) => {
          if (signal.aborted || this.hushed || generation !== this.generation || !delta) return;
          receivedDelta = true;
          const chunk = filter.feed(delta);
          if (chunk) {
            visible += chunk;
            if (emittedChunks === 0) this.deps.onWriting?.(visible);
            if (streamTts) {
              for (const piece of pieces.feed(chunk)) queueSentence(piece);
            }
          }
        },
        signal,
      );

      if (signal.aborted || this.hushed || generation !== this.generation) {
        if (generation === this.generation && !this.closed) this.deps.onWriting?.('');
        return;
      }

      if (receivedDelta) {
        const tail = filter.flush();
        if (tail) {
          visible += tail;
          if (streamTts) for (const piece of pieces.feed(tail)) queueSentence(piece);
          const preview = visible.trim();
          if (preview && emittedChunks === 0) this.deps.onWriting?.(preview);
        }
      } else if (typeof returned === 'string' && returned) {
        visible = filter.feed(returned) + filter.flush();
        if (streamTts) for (const piece of pieces.feed(visible)) queueSentence(piece);
        const preview = visible.trim();
        if (preview && emittedChunks === 0) this.deps.onWriting?.(preview);
      }

      const replyText = visible.trim();
      const emotion: Emotion = filter.emotion ?? DEFAULT_EMOTION;
      if (!replyText) {
        controller.abort();
        this.deps.onWriting?.('');
        this.error = 'No reply came back. Try again.';
        return;
      }

      const userAt = this.nextTimestampIso();
      const herAt = this.nextTimestampIso();
      const userRecord: LocalChatRecord = {
        id: `msg-${randomUUID().slice(0, 12)}`,
        characterId: character.id,
        who: 'you',
        text: clean,
        at: userAt,
        call: false,
      };
      const herRecord: LocalChatRecord = {
        id: herRecordId,
        characterId: character.id,
        who: 'her',
        text: replyText,
        at: herAt,
        call: false,
      };
      const existing = this.readHistoryRecords(character.id);
      this.writeHistoryRecords(character.id, [...existing, userRecord, herRecord]);

      if (streamTts) {
        for (const piece of pieces.flush()) queueSentence(piece);
        await ttsTail;

        if (signal.aborted || this.hushed || generation !== this.generation) {
          if (generation === this.generation && !this.closed) this.deps.onWriting?.('');
          return;
        }
        if (emittedChunks === 0) {
          this.deps.onSaid?.({ id: herRecord.id, text: replyText, emotion, audio: '' });
        }
      } else {
        let audio = '';
        const wantVoice = this.deps.voiceOn ? this.deps.voiceOn() : true;
        if (wantVoice && this.deps.speak) {
          try {
            audio = (await this.deps.speak(replyText, character.voice, signal)) || '';
          } catch {
            audio = '';
          }
        }

        if (signal.aborted || this.hushed || generation !== this.generation) {
          if (generation === this.generation && !this.closed) this.deps.onWriting?.('');
          return;
        }
        if (this.deps.voiceOn && !this.deps.voiceOn()) audio = '';

        this.deps.onSaid?.({ id: herRecord.id, text: replyText, emotion, audio });
      }
    } catch (failure) {
      // Read before this turn's own abort: that one only stops the voice, and the failure still has to be shown.
      const stopped = signal.aborted;
      controller.abort();
      if (stopped || this.hushed || generation !== this.generation) {
        if (generation === this.generation && !this.closed) this.deps.onWriting?.('');
      } else {
        this.deps.onWriting?.('');
        this.error = failure instanceof Error && failure.message ? failure.message : 'Something went wrong. Try again.';
      }
    } finally {
      if (this.turnAbort === controller) this.turnAbort = null;
      if (generation === this.generation && !this.closed) {
        this.replying = false;
        this.push();
      }
      settle();
    }
  }

  /** Display and optionally speak a Focus Mode reply or module callout on the floating overlay. */
  async speakFocusReply(
    text: string,
    emotion?: string,
    opts?: { aloud?: boolean; skipIfSpeaking?: boolean },
  ): Promise<boolean> {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!clean || this.closed) return false;
    if (opts?.skipIfSpeaking && (this.busy || this.deps.speaking?.())) return false;

    const generation = this.generation;
    const voice = this.characterVoice;
    const controller = new AbortController();
    this.focusAbort?.abort();
    this.focusAbort = controller;
    const signal = AbortSignal.any([this.sessionAbort.signal, controller.signal]);

    const wantAudio = (opts?.aloud ?? true) && (this.deps.voiceOn ? this.deps.voiceOn() : true);
    const emotionTag = normalizeEmotion(emotion);
    const turnId = `focus-${randomUUID().slice(0, 8)}`;
    try {
      if (wantAudio && this.deps.speak && this.deps.onSaidChunk) {
        const sentences = speechPieces(clean);
        if (sentences.length > 1) {
          let emitted = 0;
          for (let seq = 0; seq < sentences.length; seq += 1) {
            if (signal.aborted || generation !== this.generation || this.closed) return emitted > 0;
            if (this.deps.voiceOn && !this.deps.voiceOn()) break;
            const sentence = sentences[seq]!;
            let chunkAudio = '';
            try {
              chunkAudio = (await this.deps.speak(sentence, voice, signal)) || '';
            } catch {
              chunkAudio = '';
            }
            if (signal.aborted || generation !== this.generation || this.closed) return emitted > 0;
            if (emitted === 0 && opts?.skipIfSpeaking && (this.busy || this.deps.speaking?.())) return false;
            if (this.deps.voiceOn && !this.deps.voiceOn()) break;
            if (!chunkAudio) continue;
            const first = emitted === 0;
            emitted += 1;
            this.deps.onSaidChunk({
              id: `${turnId}:${seq}`,
              turnId,
              seq,
              text: sentence,
              emotion: emotionTag,
              audio: chunkAudio,
              first,
            });
          }
          if (emitted > 0) return true;
          if (signal.aborted || generation !== this.generation || this.closed) return false;
          if (opts?.skipIfSpeaking && (this.busy || this.deps.speaking?.())) return false;
          this.deps.onSaid?.({ id: turnId, text: clean, emotion: emotionTag, audio: '' });
          return true;
        }
      }

      let audio = '';
      if (wantAudio && this.deps.speak) {
        try {
          audio = (await this.deps.speak(clean, voice, signal)) || '';
        } catch {
          audio = '';
        }
      }
      if (signal.aborted || generation !== this.generation || this.closed) return false;
      if (opts?.skipIfSpeaking && (this.busy || this.deps.speaking?.())) return false;
      if (this.deps.voiceOn && !this.deps.voiceOn()) audio = '';

      this.deps.onSaid?.({
        id: turnId,
        text: clean,
        emotion: emotionTag,
        audio,
      });
      return true;
    } finally {
      if (this.focusAbort === controller) this.focusAbort = null;
    }
  }

  /** Stop an in-flight reply or Focus Mode speech synthesis. */
  hush(): void {
    this.hushed = true;
    this.turnAbort?.abort();
    this.turnAbort = null;
    this.focusAbort?.abort();
    this.focusAbort = null;
  }

  close(): void {
    this.closed = true;
    this.generation += 1;
    this.hush();
    this.sessionAbort.abort();
    this.avatars.clear();
  }
}
