/**
 * Which memories she has in mind for one reply. Port of v3/app/memory/recall.py.
 *
 * Always the most important ones, plus any about a day that is close, plus any
 * that bear on what was just said. With only a handful of memories they all
 * fit, and nothing is searched.
 */
import type { Store } from '../store/store.ts';
import type { Memory } from '../types.ts';
import { type Embed, embedAllWithin } from './embeddings.ts';

/** Always in mind, whatever the conversation is about. */
export const ALWAYS_IN_MIND = 14;
/** Extra ones found for the message being answered. */
export const FOUND_FOR_MESSAGE = 6;
/** And for the lines just before it: "What does she do again?" names nobody. */
export const FOUND_FOR_WHAT_CAME_BEFORE = 3;
/** Ones about a day that is near, whatever was said. */
export const AROUND_NOW = 4;
export const DAYS_JUST_GONE = 3;
export const DAYS_COMING_UP = 7;
/** "The lines just before": their last line and her answer to it. */
export const LINES_BEFORE_FOR_RECALL = 2;
export const CHARS_BEFORE_FOR_RECALL = 600;

/**
 * The memories that bear on `message`, then a few that bear on the lines
 * before it: by the words they share, and by meaning as well when embeddings
 * arrive within `embeddingMs`.
 */
export async function foundFor(
  store: Store,
  characterId: string,
  options: { message: string; cameBefore?: string; embed?: Embed | null; embeddingMs?: number },
): Promise<Memory[]> {
  const cameBefore = options.cameBefore ?? '';
  // One request for both embeddings, so the second costs no extra wait.
  const [forMessage, forBefore] = await embedAllWithin(
    options.embed ?? null,
    [options.message, cameBefore],
    options.embeddingMs ?? 0,
  );
  const searches = [
    store.searchMemories(characterId, options.message, { embedding: forMessage, limit: FOUND_FOR_MESSAGE }),
  ];
  if (cameBefore.trim()) {
    searches.push(
      store.searchMemories(characterId, cameBefore, {
        embedding: forBefore,
        // Enough that some are left once the ones already found are set aside.
        limit: FOUND_FOR_MESSAGE + FOUND_FOR_WHAT_CAME_BEFORE,
      }),
    );
  }
  const [found, around] = await Promise.all(searches);
  const out = [...found!];
  const seen = new Set(out.map((memory) => memory.id));
  let room = FOUND_FOR_WHAT_CAME_BEFORE;
  for (const memory of around ?? []) {
    if (room === 0) break;
    if (!seen.has(memory.id)) {
      out.push(memory);
      seen.add(memory.id);
      room -= 1;
    }
  }
  return out;
}

export interface RecallOptions {
  /** What the person just said, if anything (a call just connected has none). */
  message?: string | null;
  /** The line or two before it. */
  cameBefore?: string;
  embed?: Embed | null;
  /** How long to wait for embeddings. 0 matches by words alone. */
  embeddingMs?: number;
  /** Today on the person's own calendar, YYYY-MM-DD. */
  today: string;
  /**
   * The standing memories, already asked for (`standingMemories`): a reply
   * asks while it reads the conversation, so this costs it no trip of its own.
   */
  standing?: Promise<Memory[]>;
}

/**
 * The standing memories, as `recall` wants them: one more than fits, to learn
 * whether there is anything left to look for.
 */
export function standingMemories(store: Store, characterId: string): Promise<Memory[]> {
  return store.topMemories(characterId, ALWAYS_IN_MIND + 1);
}

/**
 * Memories for the next reply: those found for the message first, then those
 * for what was said just before it, then those about a day near today, then
 * the standing ones.
 */
export async function recall(store: Store, characterId: string, options: RecallOptions): Promise<Memory[]> {
  const standing = await (options.standing ?? standingMemories(store, characterId));
  if (standing.length <= ALWAYS_IN_MIND) return standing;
  const near = store.memoriesAround(characterId, options.today, DAYS_JUST_GONE, DAYS_COMING_UP, AROUND_NOW);
  const message = options.message ?? '';
  const [found, aroundNow] = message.trim()
    ? await Promise.all([
        foundFor(store, characterId, {
          message,
          cameBefore: options.cameBefore,
          embed: options.embed,
          embeddingMs: options.embeddingMs,
        }),
        near,
      ])
    : [[], await near];
  const inMind = new Map<string, Memory>();
  for (const memory of [...found, ...aroundNow, ...standing.slice(0, ALWAYS_IN_MIND)]) {
    if (!inMind.has(memory.id)) inMind.set(memory.id, memory);
  }
  return [...inMind.values()];
}
