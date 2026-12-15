/**
 * What the core keeps, and the questions it asks of it: one person's
 * profile, characters, conversations and memories. `SupabaseStore` keeps them
 * in Supabase (supabase/migrations), `MemoryStore` (core/testing) in memory
 * for tests. Every method acts for the one signed-in person the store was made
 * for; row level security holds the Supabase one to that as well.
 */
import type {
  Call,
  Character,
  CharacterDraft,
  ClaimedReading,
  DueConversation,
  Episode,
  HeldConversation,
  MatchingLine,
  Memory,
  MemoryCategory,
  MemoryDraft,
  Message,
  NewMessage,
  Profile,
  ProfileChanges,
  ReadingEnd,
  ReadingWritten,
  WhichMemories,
} from '../types.ts';

/** A refusal from the store's own bounds. */
export type StoreRefusal = 'too_many_characters' | 'archive_full' | 'memory_full' | 'memory_is_history';

export class StoreError extends Error {
  /** One of the database's own refusals, or 'failed' for anything else. */
  readonly kind: StoreRefusal | 'failed';

  constructor(kind: StoreRefusal | 'failed', message: string) {
    super(message);
    this.name = 'StoreError';
    this.kind = kind;
  }
}

export interface MemoryChanges {
  content?: string;
  category?: MemoryCategory;
  importance?: number;
  /** YYYY-MM-DD. Null leaves it as it is (as v3 did). */
  eventDate?: string | null;
}

export interface ReplacedMemory {
  content: string;
  importance?: number | null;
  eventDate?: string | null;
  category?: MemoryCategory | null;
}

export interface PendingEmbedding {
  id: string;
  embedding: number[];
  /** Opaque per-memory revision guard: only save if content_revision still matches and embedding is null. */
  contentRevision?: number;
}

/** The held conversation whose unindexed notes need review, including history. */
export interface ErasureScope {
  erasureFor: string;
}

export interface AvatarGuard {
  avatar: string;
  updatedAt: string;
  includeArchived?: boolean;
}

export interface Store {
  readonly userId: string;

  // --- the person ---
  /** Their profile, made if it is not there yet. */
  getProfile(): Promise<Profile>;
  updateProfile(changes: ProfileChanges): Promise<Profile>;
  /**
   * Erase everything kept about them: every character (their conversations,
   * calls, summaries and memories go with them) and what the profile says.
   * Their login stays, and the profile starts again as new.
   */
  eraseEverything(): Promise<void>;

  // --- characters ---
  /** On their list (oldest first), or their archive (most recently archived first). */
  listCharacters(options?: { archived?: boolean }): Promise<Character[]>;
  getCharacter(id: string, options?: { includeArchived?: boolean }): Promise<Character | null>;
  /** Throws StoreError 'too_many_characters'. */
  createCharacter(draft: CharacterDraft, options?: { preset?: string }): Promise<Character>;
  /** Null when it is not one of theirs on their list. A changed sheet is no longer a preset's. */
  updateCharacter(id: string, draft: CharacterDraft): Promise<Character | null>;
  /** Their face only (checked by the caller). A preset stays one. Null when it is not on their list. */
  setCharacterAvatar(id: string, avatar: string, expected?: AvatarGuard): Promise<Character | null>;
  /**
   * The ids of her avatar's extra expressions she may not use (checked by the
   * caller). Every other one is hers to use, so a new one is on. [] when the
   * character is not theirs, or when nothing is kept yet.
   */
  expressionsOff(id: string): Promise<string[]>;
  /** Keep that list. Null when it is not one of theirs on their list. */
  setExpressionsOff(id: string, off: readonly string[]): Promise<string[] | null>;
  /** Throws StoreError 'archive_full'. False when it was not on their list. */
  archiveCharacter(id: string): Promise<boolean>;
  /** Throws StoreError 'too_many_characters'. Null when it was not in their archive. */
  restoreCharacter(id: string): Promise<Character | null>;

  // --- the conversation ---
  /** The latest `limit` lines, oldest first; before the line `before` when given. */
  recentMessages(characterId: string, limit: number, before?: string): Promise<Message[]>;
  addMessage(characterId: string, message: NewMessage): Promise<Message>;
  /** Her typed reply's voice was stopped: how much of it they heard. */
  setHeard(messageId: string, heardChars: number): Promise<Message | null>;
  /** Also takes the summary of the conversation it was part of. */
  deleteMessage(messageId: string): Promise<boolean>;
  /** The whole conversation with one character, its calls and summaries. */
  clearMessages(characterId: string): Promise<number>;
  /**
   * Every line that shares a word with `text`, newest first, from before
   * the line at `before` (null: from the newest), each with `around` lines
   * either side. The order does not change when lines are erased, so the
   * place of the last one is all it takes to go on from it. A line longer
   * than `whole` characters comes with the parts of it that hold the words.
   * A line in `exclude` can still be beside a match. Each group identifies
   * every unread line in it so automatic cleanup can wait for extraction.
   */
  matchingLines(
    characterId: string,
    text: string,
    options: { before: number | null; limit: number; around: number; whole: number; exclude?: readonly string[] },
  ): Promise<MatchingLine[]>;

  addCall(characterId: string, call: Omit<Call, 'id' | 'characterId'>): Promise<Call>;
  recentCalls(characterId: string, limit: number): Promise<Call[]>;

  // --- what each conversation was about ---
  recentEpisodes(characterId: string, limit: number): Promise<Episode[]>;
  addEpisode(characterId: string, episode: Omit<Episode, 'id' | 'characterId'>): Promise<Episode>;
  deleteEpisode(episodeId: string): Promise<boolean>;
  /** Summaries that share words with `text`, best first, leaving out those in `exclude`. */
  searchEpisodes(characterId: string, text: string, limit: number, exclude?: readonly string[]): Promise<Episode[]>;

  // --- reading conversations for memories (memory/read.ts) ---
  /**
   * The conversations due to be read: `minLines` unread lines, or quiet for
   * `quietSeconds`. Not one a device is reading (a lease younger than
   * `leaseSeconds`), nor one still waiting after a reading that failed.
   */
  readingsDue(minLines: number, quietSeconds: number, leaseSeconds: number): Promise<DueConversation[]>;
  /**
   * Take one conversation to read: its oldest unread lines, at most
   * `maxLines` (or as many as its readings have settled on) and the line
   * after them, under a new lease. Null when there is nothing to read, when
   * another device holds it, or while it waits after a reading that failed.
   */
  claimReading(characterId: string, leaseSeconds: number, maxLines: number): Promise<ClaimedReading | null>;
  /** Free conversations with a paused proposal review first, then those with remaining searches. */
  forgettingDue(leaseSeconds: number): Promise<string[]>;
  /**
   * Resume a validated proposal review or a historical search,
   * with nothing to read (`lines` is empty), under a new lease. Null when
   * nothing is waiting, when another device holds it, or while it waits
   * after a failure.
   */
  claimForgetting(characterId: string, leaseSeconds: number): Promise<ClaimedReading | null>;
  /**
   * Take one conversation without reading it, to erase from it: whoever was
   * reading it no longer holds it, and that reading will write nothing. Ended
   * with `endReading`, like a reading. Null when the character is not theirs.
   */
  holdReading(characterId: string): Promise<HeldConversation | null>;
  /**
   * End a reading, or a hold: write what it learned, sum the stretch up,
   * erase what was chosen to be forgotten (lines, summaries, memories), say
   * what is still waiting to be forgotten, mark the lines read and give the
   * conversation back, all together or not at all. This is the one write a
   * reading or a forgetting makes, and only whoever holds the conversation
   * can make it.
   *
   * Null, with nothing written and nothing erased, when:
   *   - `lease` is no longer the conversation's (someone else took it, or
   *     this was already ended);
   *   - the conversation's memories have changed since the lease was taken:
   *     the person put one right, added or deleted one (`addMemory`,
   *     `updateMemory`, `deleteMemory` below, which need no lease: the store
   *     counts every change, and that count is what is compared);
   *   - a source is missing, ineligible or outside the conversation, an
   *     output line was never shown, the carried summary has gone, or
   *     automatic cleanup would erase an unread line it isn't finishing.
   * A checkpoint validates the same inputs and saves only a private review.
   * Manual erasure and validated historical searches need no new lines.
   * In the last two, what it learned or picked came from what is no longer
   * there, and the conversation is given back to be read again as it now is.
   */
  endReading(characterId: string, lease: string, end: ReadingEnd): Promise<ReadingWritten | null>;

  // --- memories ---
  /** True now, most important first. */
  topMemories(characterId: string, limit: number): Promise<Memory[]>;
  /** What used to be true, most recently replaced first. */
  pastMemories(characterId: string, limit: number): Promise<Memory[]>;
  memoriesAround(characterId: string, day: string, daysBefore: number, daysAfter: number, limit: number): Promise<Memory[]>;
  /** The memories that bear on `text`, best first, leaving out those in `exclude`. */
  searchMemories(
    characterId: string,
    text: string,
    options: { embedding?: number[] | null; limit: number; which?: WhichMemories; exclude?: readonly string[] },
  ): Promise<Memory[]>;
  /** Throws StoreError 'memory_full' for one they wrote in past the limit. */
  addMemory(characterId: string, draft: MemoryDraft, embedding?: number[] | null): Promise<Memory>;
  /** The new memory's id, or null when it is not one of theirs that is true now. */
  replaceMemory(memoryId: string, replaced: ReplacedMemory): Promise<string | null>;
  updateMemory(memoryId: string, changes: MemoryChanges): Promise<Memory | null>;
  /** Batch-save embeddings in one POST RPC, skipping any memory whose revision changed in flight. Returns how many were saved. */
  setEmbeddings(items: readonly PendingEmbedding[]): Promise<number>;
  deleteMemory(memoryId: string): Promise<boolean>;
  /**
   * By default, current notes across the person's characters, oldest first.
   * For erasure, one character's current and superseded notes in ID order.
   * Both return only notes with no vector.
   */
  memoriesWithoutEmbedding(limit: number, scope?: ErasureScope): Promise<Memory[]>;
}
