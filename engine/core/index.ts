/**
 * HeySimp's core, system 1: chat, calls' turns, memory and characters, in
 * plain TypeScript. The app passes in its Supabase client and a fetch; the
 * core talks to the Worker (models, voices, spending) and to Supabase (the
 * person's own rows), and nothing else. See README.md.
 */
import { DEFAULT_WRITER_MODEL } from './chatModels.ts';
import * as characters from './characters/service.ts';
import { type Drafted, writeCharacter } from './characters/draft.ts';
import { reply, type Replying, type ReplyOptions } from './chat/reply.ts';
import type { Embed } from './memory/embeddings.ts';
import { forget, type ForgetAlso, type Forgotten } from './memory/forget.ts';
import { embedPending, type Reading, readDueConversations } from './memory/read.ts';
import type { Store } from './store/store.ts';
import { type SupabaseLike, SupabaseStore } from './store/supabase.ts';
import type { CharacterDraft } from './types.ts';
import { type Fetch, WorkerClient, type WorkerClientOptions } from './worker/client.ts';

export interface CoreOptions {
  /** The signed-in supabase-js client. */
  supabase: SupabaseLike;
  /** session.user.id */
  userId: string;
  /** The Worker's address (WORKER_URL). */
  workerUrl: string;
  /** A fetch whose responses stream: `expo/fetch` on the phone. */
  fetch: Fetch;
  /** The current access token (session.access_token), or null when signed out. */
  getToken: () => Promise<string | null>;
  /** Their IANA time zone, sent to the Worker for counting the day. */
  timezone?: () => string;
  /** The model that reads conversations and drafts characters. */
  writerModel?: string;
  /** A desktop can supply its own chat and voice transports for this account. */
  createWorker?: (settings: WorkerClientOptions) => WorkerClient;
  /** Stand-ins for tests: a store other than Supabase. */
  store?: Store;
}

export interface Core {
  store: Store;
  worker: WorkerClient;
  /** Answer a message, typed or on a call (chat/reply.ts). */
  reply(options: ReplyOptions): Replying;
  /**
   * Read conversations that have gone quiet for what to remember. Counts
   * only. One pass at a time: asked for while one is running, it is that one,
   * and what it leaves is read by the next.
   */
  readDue(signal?: AbortSignal): Promise<Reading[]>;
  /** Give memories without one an embedding. */
  embedPending(): Promise<number>;
  /** Forget something for real: memories, summaries and the lines that said it. */
  forget(characterId: string, what: string, signal?: AbortSignal, also?: ForgetAlso): Promise<Forgotten>;
  /** A character written from a few words, or one so far improved (nothing saved). */
  draftCharacter(options: { idea?: string; soFar?: CharacterDraft | null; signal?: AbortSignal }): Promise<Drafted>;
}

/** The core for one signed-in person. */
export function createCore(options: CoreOptions): Core {
  const store = options.store ?? new SupabaseStore(options.supabase, options.userId);
  const settings: WorkerClientOptions = {
    baseUrl: options.workerUrl,
    fetch: options.fetch,
    getToken: options.getToken,
    timezone: options.timezone,
  };
  const worker = options.createWorker?.(settings) ?? new WorkerClient(settings);
  const embed: Embed = (texts, signal) => worker.embed(texts, signal);
  const model = options.writerModel ?? DEFAULT_WRITER_MODEL;
  let reading: Promise<Reading[]> | null = null;
  const readOnce = async (signal?: AbortSignal): Promise<Reading[]> => {
    try {
      return await readDueConversations({ store, chat: worker, embed, model }, { signal });
    } finally {
      reading = null;
    }
  };
  return {
    store,
    worker,
    reply: (turn) => reply({ store, chat: worker, embed }, turn),
    readDue: (signal) => (reading ??= readOnce(signal)),
    embedPending: () => embedPending({ store, embed }),
    forget: async (characterId, what, signal, also) => {
      const character = await store.getCharacter(characterId, { includeArchived: true });
      if (!character) return { memories: 0, lines: 0, summaries: 0, more: false };
      return forget(store, worker, { model, characterId, characterName: character.name, what, embed, signal, ...also });
    },
    draftCharacter: (draft) => writeCharacter(worker, { model, ...draft }),
  };
}

export { characters };
export * from './types.ts';
export * from './limits.ts';
export { CHAT_MODELS, DEFAULT_CHAT_MODEL, DEFAULT_WRITER_MODEL, modelFor } from './chatModels.ts';
export { MAX_IDEA_CHARS, DraftFailed, type Drafted } from './characters/draft.ts';
export { PRESETS, presetById, DEFAULT_PRESET_ID, type Preset } from './characters/presets.ts';
export { GROUPS as TRAIT_GROUPS, problemWith as traitProblem } from './characters/traits.ts';
export { STOCK_VOICES, DEFAULT_VOICE, isOwnVoice, ownVoice, type Voice } from './characters/voices.ts';
export { sheetFrom } from './characters/persona.ts';
export { ReplyFailed, type Replied, type Replying, type ReplyOptions, type Sentence } from './chat/reply.ts';
export { type ContextSection, keepEnd, keepStart, RANK } from './context/plan.ts';
export { ForgetFailed, type ForgetAlso, type Forgotten } from './memory/forget.ts';
export { LISTENED_CALL_LABEL } from './memory/briefing.ts';
export type { Reading } from './memory/read.ts';
export { StoreError, type Store } from './store/store.ts';
export { SupabaseStore, type SupabaseLike } from './store/supabase.ts';
export {
  createHybridRuntime,
  type AiRuntime,
  type AuthMode,
  type HybridRuntimeOptions,
  type LocalAiTransport,
} from './hybrid.ts';
export { WorkerClient, type Clip, type ClonedVoice, type ClonedVoiceStatus, type Spending, type VoiceSample } from './worker/client.ts';
export { WorkerError, type WorkerErrorKind } from './worker/errors.ts';
export { EMOTIONS, type Emotion } from './voice/emotion.ts';
export {
  allowedExpressions,
  cleanExpressionsOff,
  type ExtraExpression,
  MAX_EXPRESSIONS_OFF,
  usableExpressions,
} from './voice/expressions.ts';
