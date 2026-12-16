/**
 * The store kept in memory, for tests: the same questions as SupabaseStore,
 * answered the way the database does (supabase/migrations), with the ranking
 * of v3/app/store/ranking.py standing in for Postgres's word search.
 */
import {
  LINES_PER_READING,
  MAX_ARCHIVED_CHARACTERS_PER_USER,
  MAX_CHARACTERS_PER_USER,
  MAX_ERASURE_MEMORIES,
  MAX_MEMORIES_PER_CHARACTER,
  MAX_MEMORY_CHARS,
  MAX_MESSAGE_CONTENT_CHARS,
  MAX_PAST_MEMORIES_PER_CHARACTER,
  MAX_UNSAID_CHARS,
} from '../limits.ts';
import { type ErasureScope, type MemoryChanges, type PendingEmbedding, type ReplacedMemory, type Store, StoreError } from '../store/store.ts';
import type {
  Call,
  Character,
  CharacterDraft,
  ClaimedReading,
  DueConversation,
  Episode,
  Forgetting,
  HeldConversation,
  MatchingLine,
  Memory,
  MemoryDraft,
  Message,
  NewMessage,
  Profile,
  ProfileChanges,
  ReadingEnd,
  ReadingReview,
  ReadingState,
  ReadingWritten,
  WhichMemories,
} from '../types.ts';

const RRF_K = 60;
const MIN_SIMILARITY = 0.15;
const MEANING_CANDIDATES = 20;
const STOPWORDS = new Set(
  `a about after again all also am an and any are as at be because been before being but by can
could did do does doing down for from had has have having he her here hers him his how i if
in into is it its just me more most my no nor not now of off on once only or other our out
over own same she so some such than that the their them then there these they this those
through to too under until up very was we were what when where which while who whom why will
with would you your yours`.split(/\s+/),
);

export function keywords(text: string): Set<string> {
  const found = new Set<string>();
  for (let word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (STOPWORDS.has(word)) continue;
    for (const suffix of ['ing', 'ed', 'es', 's']) {
      if (word.length > suffix.length + 2 && word.endsWith(suffix)) {
        word = word.slice(0, -suffix.length);
        break;
      }
    }
    found.add(word);
  }
  return found;
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  const norm = Math.sqrt(na) * Math.sqrt(nb);
  return norm ? dot / norm : 0;
}

function fuse<T>(...rankings: T[][]): T[] {
  const scores = new Map<T, number>();
  for (const ranking of rankings) {
    ranking.forEach((item, index) => scores.set(item, (scores.get(item) ?? 0) + 1 / (RRF_K + index + 1)));
  }
  return [...scores.keys()].sort((a, b) => scores.get(b)! - scores.get(a)!);
}

interface Kept<T> {
  row: T;
  seq: number;
}

/** One conversation's reading, as memory_readings keeps it. */
interface Held extends ReadingState {
  kind: 'read' | 'manual' | 'forget' | 'review';
  pending?: { review: ReadingReview; revision: number; expires: number };
  lease: string | null;
  leasedAt: Date | null;
  retryAt: Date | null;
  /** The revision of the conversation's memories the lease was taken at. */
  leasedRevision: number;
  /** What is still waiting to be forgotten. */
  forgetting: Forgetting[];
}

const NOBODY: Held = {
  kind: 'read',
  lease: null,
  leasedAt: null,
  retryAt: null,
  linesAtOnce: null,
  cleanReadings: 0,
  failures: 0,
  leasedRevision: 0,
  forgetting: [],
};

function continuesReview(previous: ReadingReview, next: ReadingReview): boolean {
  const { next: cursor, rejected, ...initial } = previous;
  const { next: position, rejected: declined, ...resumed } = next;
  return position >= cursor && rejected.every((i) => declined.includes(i))
    && JSON.stringify(initial) === JSON.stringify(resumed);
}

/** A copy nothing else holds: what the database hands out is never the row itself. */
const copied = (waiting: readonly Forgetting[]): Forgetting[] =>
  waiting.map((item) => ({
    ...item,
    kept: { memories: [...item.kept.memories], summaries: [...item.kept.summaries] },
  }));

/**
 * The part of a long line that holds one of the words: standing in for the
 * database's own (ts_headline, in matching_lines), which gives up to six
 * such parts. Here it is the first, with what was said around it.
 */
function passageOf(content: string, wanted: ReadonlySet<string>): string {
  const words = [...content.matchAll(/\S+/gu)];
  const at = words.findIndex((word) => [...keywords(word[0])].some((key) => wanted.has(key)));
  if (at < 0) return words.slice(0, 24).map((word) => word[0]).join(' ');
  return words
    .slice(Math.max(0, at - 12), at + 12)
    .map((word) => word[0])
    .join(' ');
}

let counter = 0;
const newId = (): string => {
  counter += 1;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
};

export class MemoryStore implements Store {
  readonly userId: string;
  /** The clock rows are stamped with. Tests move it. */
  now: () => Date;
  profile: Profile;
  characters: Character[] = [];
  messages: Kept<Message>[] = [];
  /** Lines read for memories, and lines set aside as ones the model gives no answer about. */
  done = new Set<string>();
  setAside = new Set<string>();
  /** Each conversation's reading: who holds it, and what its readings have found out. */
  readings = new Map<string, Held>();
  /**
   * How many times each conversation's memories have changed: moved by every
   * change to them, whoever makes it (the triggers on `memories`).
   */
  revisions = new Map<string, number>();
  calls: Call[] = [];
  memories: Memory[] = [];
  embeddings = new Map<string, number[]>();
  episodes: Episode[] = [];
  private seq = 0;
  /** Every call made, by name, for tests that check what was asked. */
  readonly asked: string[] = [];

  constructor(userId = 'user-1', now: () => Date = () => new Date()) {
    this.userId = userId;
    this.now = now;
    this.profile = {
      userId,
      displayName: '',
      about: '',
      timezone: '',
      activeCharacterId: null,
      chatModel: '',
      onboardedAt: null,
      createdAt: now(),
    };
  }

  async getProfile(): Promise<Profile> {
    return { ...this.profile };
  }

  async updateProfile(changes: ProfileChanges): Promise<Profile> {
    const { onboarded, ...rest } = changes;
    for (const [key, value] of Object.entries(rest)) {
      if (value !== undefined) (this.profile as unknown as Record<string, unknown>)[key] = value;
    }
    if (onboarded && !this.profile.onboardedAt) this.profile.onboardedAt = this.now();
    return { ...this.profile };
  }

  async eraseEverything(): Promise<void> {
    this.asked.push('eraseEverything');
    this.characters = [];
    this.messages = [];
    this.done.clear();
    this.setAside.clear();
    this.readings.clear();
    this.revisions.clear();
    this.off.clear();
    this.calls = [];
    this.memories = [];
    this.embeddings.clear();
    this.episodes = [];
    this.profile = {
      ...this.profile,
      displayName: '',
      about: '',
      activeCharacterId: null,
      chatModel: '',
      onboardedAt: null,
    };
  }

  // --- characters ---

  async listCharacters(options: { archived?: boolean } = {}): Promise<Character[]> {
    if (options.archived) {
      return this.characters
        .filter((c) => c.archivedAt)
        .sort((a, b) => b.archivedAt!.getTime() - a.archivedAt!.getTime());
    }
    return this.characters.filter((c) => !c.archivedAt);
  }

  async getCharacter(id: string, options: { includeArchived?: boolean } = {}): Promise<Character | null> {
    const found = this.characters.find((c) => c.id === id);
    if (!found || (found.archivedAt && !options.includeArchived)) return null;
    return found;
  }

  async createCharacter(draft: CharacterDraft, options: { preset?: string } = {}): Promise<Character> {
    if (this.characters.filter((c) => !c.archivedAt).length >= MAX_CHARACTERS_PER_USER) {
      throw new StoreError('too_many_characters', 'too_many_characters');
    }
    const at = this.now();
    const character: Character = {
      id: newId(),
      userId: this.userId,
      preset: options.preset ?? null,
      name: draft.name,
      tagline: draft.tagline ?? '',
      personality: draft.personality,
      backstory: draft.backstory ?? '',
      speakingStyle: draft.speakingStyle ?? '',
      voice: draft.voice,
      avatar: draft.avatar ?? 'ayaka',
      traits: [...(draft.traits ?? [])],
      sheet: draft.sheet ?? '',
      archivedAt: null,
      createdAt: at,
      updatedAt: at,
    };
    this.characters.push(character);
    return character;
  }

  async updateCharacter(id: string, draft: CharacterDraft): Promise<Character | null> {
    const index = this.characters.findIndex((c) => c.id === id && !c.archivedAt);
    if (index === -1) return null;
    const old = this.characters[index]!;
    const changed: Character = {
      ...old,
      preset: null,
      name: draft.name,
      tagline: draft.tagline ?? '',
      personality: draft.personality,
      backstory: draft.backstory ?? '',
      speakingStyle: draft.speakingStyle ?? '',
      voice: draft.voice,
      avatar: draft.avatar ?? old.avatar,
      traits: [...(draft.traits ?? [])],
      sheet: draft.sheet ?? '',
      updatedAt: this.now(),
    };
    this.characters[index] = changed;
    return changed;
  }

  async setCharacterAvatar(id: string, avatar: string, expected?: import('../store/store.ts').AvatarGuard): Promise<Character | null> {
    const index = this.characters.findIndex((c) => c.id === id && (expected?.includeArchived || !c.archivedAt) &&
      (!expected || (c.avatar === expected.avatar && (c.updatedAtRaw ?? c.updatedAt.toISOString()) === expected.updatedAt)));
    if (index === -1) return null;
    const changed: Character = { ...this.characters[index]!, avatar, updatedAt: this.now() };
    this.characters[index] = changed;
    return changed;
  }

  /** Each character's switched-off extra expressions (the `expressions_off` column). */
  private readonly off = new Map<string, string[]>();

  async expressionsOff(id: string): Promise<string[]> {
    return [...(this.off.get(id) ?? [])];
  }

  async setExpressionsOff(id: string, off: readonly string[]): Promise<string[] | null> {
    if (!this.characters.some((c) => c.id === id && !c.archivedAt)) return null;
    this.off.set(id, [...off]);
    return [...off];
  }

  async archiveCharacter(id: string): Promise<boolean> {
    const found = this.characters.find((c) => c.id === id && !c.archivedAt);
    if (!found) return false;
    if (this.characters.filter((c) => c.archivedAt).length >= MAX_ARCHIVED_CHARACTERS_PER_USER) {
      throw new StoreError('archive_full', 'archive_full');
    }
    found.archivedAt = this.now();
    if (this.profile.activeCharacterId === id) this.profile.activeCharacterId = null;
    return true;
  }

  async restoreCharacter(id: string): Promise<Character | null> {
    const found = this.characters.find((c) => c.id === id && c.archivedAt);
    if (!found) return null;
    if (this.characters.filter((c) => !c.archivedAt).length >= MAX_CHARACTERS_PER_USER) {
      throw new StoreError('too_many_characters', 'too_many_characters');
    }
    found.archivedAt = null;
    return found;
  }

  // --- the conversation ---

  private thread(characterId: string): Kept<Message>[] {
    return this.messages.filter((m) => m.row.characterId === characterId);
  }

  async recentMessages(characterId: string, limit: number, before?: string): Promise<Message[]> {
    this.asked.push('recentMessages');
    if (limit <= 0) return [];
    let lines = this.thread(characterId);
    if (before) {
      const from = lines.find((m) => m.row.id === before);
      if (!from) return [];
      lines = lines.filter((m) => m.seq < from.seq);
    }
    return lines.slice(-limit).map((m) => m.row);
  }

  async addMessage(characterId: string, message: NewMessage): Promise<Message> {
    if (!this.characters.some((c) => c.id === characterId)) throw new StoreError('failed', 'no such character');
    if (!message.content || message.content.length > MAX_MESSAGE_CONTENT_CHARS) throw new StoreError('failed', 'content out of bounds');
    this.seq += 1;
    const row: Message = {
      id: newId(),
      characterId,
      role: message.role,
      content: message.content,
      emotion: message.emotion ?? null,
      channel: message.channel ?? 'chat',
      createdAt: this.now(),
      cutShort: message.cutShort ?? false,
      heardChars: null,
      unsaid: (message.unsaid ?? '').slice(0, MAX_UNSAID_CHARS),
    };
    this.messages.push({ row, seq: this.seq });
    return row;
  }

  async setHeard(messageId: string, heardChars: number): Promise<Message | null> {
    const found = this.messages.find((m) => m.row.id === messageId && m.row.role === 'assistant');
    if (!found) return null;
    if (found.row.channel === 'call') return found.row;
    const cut = heardChars < found.row.content.length;
    found.row = { ...found.row, cutShort: cut, heardChars: cut ? Math.max(heardChars, 0) : null };
    return found.row;
  }

  async deleteMessage(messageId: string): Promise<boolean> {
    const found = this.messages.find((m) => m.row.id === messageId);
    if (!found) return false;
    this.messages = this.messages.filter((m) => m !== found);
    const at = found.row.createdAt.getTime();
    this.episodes = this.episodes.filter(
      (e) => !(e.characterId === found.row.characterId && e.startedAt.getTime() <= at && at <= e.endedAt.getTime()),
    );
    this.discardStaleReview(found.row.characterId);
    return true;
  }

  async clearMessages(characterId: string): Promise<number> {
    const removed = this.messages.filter((m) => m.row.characterId === characterId);
    for (const item of removed) {
      this.done.delete(item.row.id);
      this.setAside.delete(item.row.id);
    }
    this.messages = this.messages.filter((m) => m.row.characterId !== characterId);
    this.calls = this.calls.filter((c) => c.characterId !== characterId);
    this.episodes = this.episodes.filter((e) => e.characterId !== characterId);
    this.discardStaleReview(characterId);
    return removed.length;
  }

  async matchingLines(
    characterId: string,
    text: string,
    options: { before: number | null; limit: number; around: number; whole: number; exclude?: readonly string[] },
  ): Promise<MatchingLine[]> {
    this.asked.push('matchingLines');
    const wanted = keywords(text);
    const thread = this.thread(characterId).sort((a, b) => a.seq - b.seq);
    const out = new Set(options.exclude ?? []);
    const shares = (content: string): boolean => [...keywords(content)].some((word) => wanted.has(word));
    return thread
      // One left out is not a match; it can still be shown beside one.
      .filter((m) => shares(m.row.content) && !out.has(m.row.id) && (options.before === null || m.seq < options.before))
      .sort((a, b) => b.seq - a.seq)
      .slice(0, options.limit)
      .map((hit) => {
        const at = thread.indexOf(hit);
        const around = thread.slice(Math.max(0, at - options.around), at + options.around + 1).map((m) => m.row);
        return {
          place: hit.seq,
          line: hit.row,
          passage: hit.row.content.length > options.whole ? passageOf(hit.row.content, wanted) : null,
          around,
          unreadIds: around.map((line) => line.id).filter((id) => !this.done.has(id) && !this.setAside.has(id)),
        };
      });
  }

  async addCall(characterId: string, call: Omit<Call, 'id' | 'characterId'>): Promise<Call> {
    const made: Call = { ...call, id: newId(), characterId };
    this.calls.push(made);
    return made;
  }

  async recentCalls(characterId: string, limit: number): Promise<Call[]> {
    return this.calls
      .filter((c) => c.characterId === characterId)
      .sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime())
      .slice(0, limit);
  }

  // --- episodes ---

  async recentEpisodes(characterId: string, limit: number): Promise<Episode[]> {
    return this.episodes
      .filter((e) => e.characterId === characterId)
      .sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime())
      .slice(0, limit);
  }

  async addEpisode(characterId: string, episode: Omit<Episode, 'id' | 'characterId'>): Promise<Episode> {
    const made: Episode = { ...episode, id: newId(), characterId };
    this.episodes.push(made);
    return made;
  }

  async deleteEpisode(episodeId: string): Promise<boolean> {
    const before = this.episodes.length;
    const removed = this.episodes.find((e) => e.id === episodeId);
    this.episodes = this.episodes.filter((e) => e.id !== episodeId);
    if (removed) this.discardStaleReview(removed.characterId);
    return this.episodes.length < before;
  }

  async searchEpisodes(characterId: string, text: string, limit: number, exclude: readonly string[] = []): Promise<Episode[]> {
    const wanted = keywords(text);
    const out = new Set(exclude);
    return this.episodes
      .filter(
        (e) => e.characterId === characterId && !out.has(e.id) && [...keywords(e.summary)].some((w) => wanted.has(w)),
      )
      .slice(0, limit);
  }

  // --- reading for memories ---

  private unread(characterId: string): Kept<Message>[] {
    return this.messages
      .filter((m) => m.row.characterId === characterId && !this.done.has(m.row.id) && !this.setAside.has(m.row.id))
      .sort((a, b) => a.seq - b.seq);
  }

  private eligible(characterId: string, ids: string[], summary: string | null): boolean {
    const unread = new Set(this.unread(characterId).map((m) => m.row.id));
    return ids.every((id) => unread.has(id))
      && (summary === null || this.episodes.some((e) => e.id === summary && e.characterId === characterId));
  }

  private discardStaleReview(characterId: string): void {
    const state = this.readings.get(characterId);
    const pending = state?.pending;
    if (!state || !pending) return;
    const { review, revision, expires } = pending;
    if (expires > this.now().getTime() && revision === (this.revisions.get(characterId) ?? 0)
      && this.eligible(characterId, review.sourceIds, review.carriedEpisodeId)) return;
    this.readings.set(characterId, { ...state, pending: undefined, lease: null, leasedAt: null, retryAt: null });
  }

  /** Whether a device may take the conversation now: nobody holds it, and no wait is running. */
  private free(characterId: string, leaseSeconds: number): boolean {
    this.discardStaleReview(characterId);
    const held = this.readings.get(characterId);
    if (!held) return true;
    const now = this.now().getTime();
    if (held.leasedAt && held.leasedAt.getTime() > now - leaseSeconds * 1000) return false;
    return !(held.retryAt && held.retryAt.getTime() > now);
  }

  async readingsDue(minLines: number, quietSeconds: number, leaseSeconds: number): Promise<DueConversation[]> {
    const now = this.now().getTime();
    const due: { first: number; conversation: DueConversation }[] = [];
    for (const character of this.characters) {
      if (this.readings.get(character.id)?.pending) continue;
      const lines = this.unread(character.id).map((m) => m.row);
      if (!lines.length || !this.free(character.id, leaseSeconds)) continue;
      const times = lines.map((line) => line.createdAt.getTime());
      const lastAt = new Date(Math.max(...times));
      if (lines.length >= minLines || lastAt.getTime() <= now - quietSeconds * 1000) {
        due.push({ first: Math.min(...times), conversation: { characterId: character.id, unread: lines.length, lastAt } });
      }
    }
    return due.sort((a, b) => a.first - b.first).map((item) => item.conversation);
  }

  /** The lease, taken: with the revision of the conversation's memories as it is now. */
  private lease(characterId: string, state: Held): string {
    const lease = newId();
    this.readings.set(characterId, {
      ...state,
      lease,
      leasedAt: this.now(),
      leasedRevision: this.revisions.get(characterId) ?? 0,
    });
    return lease;
  }

  /** A change to a conversation's memories, whoever made it. */
  private changed(characterId: string): void {
    this.revisions.set(characterId, (this.revisions.get(characterId) ?? 0) + 1);
    this.discardStaleReview(characterId);
  }

  async claimReading(characterId: string, leaseSeconds: number, maxLines: number): Promise<ClaimedReading | null> {
    this.asked.push('claimReading');
    if (!this.characters.some((c) => c.id === characterId) || !this.free(characterId, leaseSeconds)) return null;
    const state: Held = this.readings.get(characterId) ?? NOBODY;
    if (state.pending) return null;
    const limit = Math.min(Math.max(maxLines, 1), LINES_PER_READING, state.linesAtOnce ?? LINES_PER_READING);
    const lines = this.unread(characterId).slice(0, limit + 1);
    if (!lines.length) return null;
    const lease = this.lease(characterId, { ...state, kind: 'read', retryAt: null });
    return {
      lease,
      linesAtOnce: state.linesAtOnce,
      cleanReadings: state.cleanReadings,
      failures: state.failures,
      lines: lines.map((m) => m.row),
      forgetting: copied(state.forgetting),
    };
  }

  async forgettingDue(leaseSeconds: number): Promise<string[]> {
    for (const id of this.readings.keys()) this.discardStaleReview(id);
    return [...this.readings]
      .filter(([id, state]) => (state.pending || state.forgetting.length > 0) && this.free(id, leaseSeconds))
      .sort((a, b) => Number(!!b[1].pending) - Number(!!a[1].pending))
      .map(([characterId]) => characterId);
  }

  async claimForgetting(characterId: string, leaseSeconds: number): Promise<ClaimedReading | null> {
    this.asked.push('claimForgetting');
    if (!this.free(characterId, leaseSeconds)) return null;
    const state = this.readings.get(characterId);
    if (!state?.pending && !state?.forgetting.length) return null;
    const lease = this.lease(characterId, { ...state, kind: state.pending ? 'review' : 'forget', retryAt: null });
    return {
      ...(state.pending ? { review: structuredClone(state.pending.review) } : {}),
      lease,
      linesAtOnce: state.linesAtOnce,
      cleanReadings: state.cleanReadings,
      failures: state.failures,
      lines: [],
      forgetting: copied(state.forgetting),
    };
  }

  async holdReading(characterId: string): Promise<HeldConversation | null> {
    this.asked.push('holdReading');
    if (!this.characters.some((c) => c.id === characterId)) return null;
    const state: Held = this.readings.get(characterId) ?? NOBODY;
    // Whoever was reading it no longer is: its lease is not the conversation's any more.
    const lease = this.lease(characterId, { ...state, kind: 'manual', pending: undefined });
    return {
      lease,
      linesAtOnce: state.linesAtOnce,
      cleanReadings: state.cleanReadings,
      failures: state.failures,
      retrySeconds: state.retryAt ? Math.max((state.retryAt.getTime() - this.now().getTime()) / 1000, 0) : 0,
      forgetting: copied(state.forgetting),
    };
  }

  async endReading(characterId: string, lease: string, end: ReadingEnd): Promise<ReadingWritten | null> {
    this.asked.push('endReading');
    const held = this.readings.get(characterId);
    if (!held || held.lease !== lease) return null;
    const { sourceIds, carriedEpisodeId, review } = end;
    const pending = held.pending;
    const published = Boolean(end.episode || end.read.length || end.setAside.length || end.erase.length
      || end.eraseSummaries.length || end.forgetting || Object.values(end.changes).some((items) => items.length));
    const sameEvidence = (plan: ReadingReview) => plan.carriedEpisodeId === carriedEpisodeId
      && plan.sourceIds.length === sourceIds.length && plan.sourceIds.every((id, i) => id === sourceIds[i]);
    const stale = held.leasedRevision !== (this.revisions.get(characterId) ?? 0)
      || !this.eligible(characterId, sourceIds, carriedEpisodeId)
      || (end.episode?.extend && end.episode.extend !== carriedEpisodeId)
      || [...end.read, ...end.setAside].some((id) => !sourceIds.includes(id))
      || (held.kind !== 'manual' && end.erase.length > 0
        && this.unread(characterId).some(({ row }) => end.erase.includes(row.id) && !end.read.includes(row.id)))
      || (held.kind === 'read' && !sourceIds.length && published)
      || ((held.kind === 'manual' || held.kind === 'forget') && (sourceIds.length || review))
      || (review && (published || !sourceIds.length || sourceIds.length > LINES_PER_READING || !sameEvidence(review)))
      || (held.kind === 'review' && (!pending || pending.expires <= this.now().getTime()
        || pending.revision !== held.leasedRevision
        || ((published || review) && !sameEvidence(pending.review))
        || (review && !continuesReview(pending.review, review))));
    if (stale) {
      this.readings.set(characterId, { ...held, lease: null, leasedAt: null, pending: undefined });
      return null;
    }
    const there = new Set(this.messages.filter((m) => m.row.characterId === characterId).map((m) => m.row.id));
    // The database refuses the whole of it when part of it cannot be kept.
    for (const item of [...end.changes.add, ...end.changes.replace, ...end.changes.update]) {
      if (!item.content || item.content.length > MAX_MEMORY_CHARS) throw new StoreError('failed', 'the store refused (23514)');
    }
    const snapshot = {
      messages: this.messages.map((m) => ({ row: { ...m.row }, seq: m.seq })),
      episodes: this.episodes.map((e) => ({ ...e })),
      memories: this.memories.map((m) => ({ ...m })),
      embeddings: new Map(this.embeddings),
      done: new Set(this.done),
      setAside: new Set(this.setAside),
      readings: new Map(Array.from(this.readings.entries(), ([k, v]) => [k, { ...v }])),
      revisions: new Map(this.revisions),
    };
    const mine = (memoryId: string): Memory | undefined =>
      this.memories.find((m) => m.id === memoryId && m.characterId === characterId);
    const written: ReadingWritten = { added: 0, reworded: 0, replaced: 0, dropped: 0, erasedLines: 0, erasedSummaries: 0 };
    try {
      // Own deletes must not act like an outside edit of the pending review.
      if (pending && published) this.readings.set(characterId, { ...held, pending: undefined });
      // Erased before anything is written. Summaries first, so the ones named
      // are counted; a line then takes the summary of its conversation with it.
      for (const id of new Set(end.eraseSummaries)) {
        if (!this.episodes.some((e) => e.id === id && e.characterId === characterId)) continue;
        if (await this.deleteEpisode(id)) written.erasedSummaries += 1;
      }
      for (const id of new Set(end.erase)) {
        if (there.has(id) && (await this.deleteMessage(id))) written.erasedLines += 1;
      }
      // A screened replacement can outlive the old wording it supersedes.
      for (const changed of end.changes.replace) {
        if (!mine(changed.memoryId)) continue;
        const made = await this.replaceMemory(changed.memoryId, {
          content: changed.content,
          importance: changed.importance,
          eventDate: changed.eventDate,
        });
        if (made) written.replaced += 1;
      }
      for (const memoryId of end.changes.delete) {
        if (mine(memoryId) && (await this.deleteMemory(memoryId))) written.dropped += 1;
      }
      for (const changed of end.changes.update) {
        if (!mine(changed.memoryId)) continue;
        const kept = await this.updateMemory(changed.memoryId, {
          content: changed.content,
          importance: changed.importance ?? undefined,
          eventDate: changed.eventDate,
        });
        if (kept) written.reworded += 1;
      }
      for (const draft of end.changes.add) {
        await this.addMemory(characterId, { ...draft, source: 'conversation' });
        written.added += 1;
      }
      if (end.episode) {
        const { extend, summary, startedAt, endedAt } = end.episode;
        const ongoing = extend ? this.episodes.find((e) => e.id === extend && e.characterId === characterId) : undefined;
        if (ongoing) {
          if (endedAt > ongoing.endedAt) ongoing.endedAt = endedAt;
          if (summary) ongoing.summary = summary;
        } else if (summary) {
          this.episodes.push({ id: newId(), characterId, summary, startedAt, endedAt });
        }
      }
      const here = new Set(this.messages.filter((m) => m.row.characterId === characterId).map((m) => m.row.id));
      for (const id of end.read) if (here.has(id)) this.done.add(id);
      for (const id of end.setAside) if (here.has(id) && !this.done.has(id)) this.setAside.add(id);
      this.readings.set(characterId, {
        kind: held.kind,
        pending: review
          ? { review: structuredClone(review), revision: held.leasedRevision, expires: pending?.expires ?? this.now().getTime() + 3_600_000 }
          : published ? undefined : pending,
        lease: null,
        leasedAt: null,
        linesAtOnce: end.linesAtOnce !== null && end.linesAtOnce >= 1 ? end.linesAtOnce : null,
        cleanReadings: Math.max(end.cleanReadings, 0),
        failures: Math.max(end.failures, 0),
        retryAt: end.retrySeconds > 0 ? new Date(this.now().getTime() + end.retrySeconds * 1000) : null,
        leasedRevision: held.leasedRevision,
        forgetting: end.forgetting ? copied(end.forgetting) : held.forgetting,
      });
      return written;
    } catch (error) {
      this.messages = snapshot.messages;
      this.episodes = snapshot.episodes;
      this.memories = snapshot.memories;
      this.embeddings = snapshot.embeddings;
      this.done = snapshot.done;
      this.setAside = snapshot.setAside;
      this.readings = snapshot.readings;
      this.revisions = snapshot.revisions;
      throw error;
    }
  }

  // --- memories ---

  private current(characterId: string): Memory[] {
    return this.memories.filter((m) => m.characterId === characterId && !m.supersededAt);
  }

  private standing(list: Memory[]): Memory[] {
    return [...list].sort(
      (a, b) => b.importance - a.importance || b.updatedAt.getTime() - a.updatedAt.getTime() || (a.id < b.id ? -1 : 1),
    );
  }

  async topMemories(characterId: string, limit: number): Promise<Memory[]> {
    this.asked.push('topMemories');
    return this.standing(this.current(characterId)).slice(0, limit);
  }

  async pastMemories(characterId: string, limit: number): Promise<Memory[]> {
    return this.memories
      .filter((m) => m.characterId === characterId && m.supersededAt)
      .sort((a, b) => b.supersededAt!.getTime() - a.supersededAt!.getTime())
      .slice(0, limit);
  }

  async memoriesAround(characterId: string, day: string, daysBefore: number, daysAfter: number, limit: number): Promise<Memory[]> {
    this.asked.push('memoriesAround');
    const dayMs = Date.parse(`${day}T00:00:00Z`);
    const offset = (m: Memory) => Math.round((Date.parse(`${m.eventDate}T00:00:00Z`) - dayMs) / 86_400_000);
    return this.current(characterId)
      .filter((m) => m.eventDate && offset(m) >= -daysBefore && offset(m) <= daysAfter)
      .sort((a, b) => Math.abs(offset(a)) - Math.abs(offset(b)) || Number(offset(a) < 0) - Number(offset(b) < 0))
      .slice(0, limit);
  }

  async searchMemories(
    characterId: string,
    text: string,
    options: { embedding?: number[] | null; limit: number; which?: WhichMemories; exclude?: readonly string[] },
  ): Promise<Memory[]> {
    this.asked.push('searchMemories');
    const which = options.which ?? 'current';
    const out = new Set(options.exclude ?? []);
    const pool = this.memories.filter(
      (m) =>
        m.characterId === characterId &&
        !out.has(m.id) &&
        (which === 'all' || !m.supersededAt === (which === 'current')),
    );
    const wanted = keywords(text);
    const byWords = this.standing(pool)
      .map((m) => ({ m, shared: [...keywords(m.content)].filter((w) => wanted.has(w)).length }))
      .filter((hit) => hit.shared > 0)
      .sort((a, b) => b.shared - a.shared)
      .map((hit) => hit.m);
    let byMeaning: Memory[] = [];
    if (options.embedding) {
      const query = options.embedding;
      byMeaning = pool
        .filter((m) => this.embeddings.has(m.id))
        .map((m) => ({ m, similarity: cosine(this.embeddings.get(m.id)!, query) }))
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, MEANING_CANDIDATES)
        .filter((hit) => hit.similarity >= MIN_SIMILARITY)
        .map((hit) => hit.m);
    }
    return fuse(byWords, byMeaning).slice(0, options.limit);
  }

  async addMemory(characterId: string, draft: MemoryDraft, embedding?: number[] | null): Promise<Memory> {
    const source = draft.source ?? 'conversation';
    const current = this.current(characterId);
    if (source === 'user' && current.filter((m) => m.source === 'user').length >= MAX_MEMORIES_PER_CHARACTER) {
      throw new StoreError('memory_full', 'memory_full');
    }
    const at = this.now();
    const memory: Memory = {
      id: newId(),
      characterId,
      content: draft.content,
      category: draft.category ?? 'fact',
      importance: draft.importance ?? 3,
      source,
      eventDate: draft.eventDate ?? null,
      createdAt: at,
      updatedAt: at,
      supersededAt: null,
      supersededBy: null,
      contentRevision: 0,
    };
    this.memories.push(memory);
    this.changed(characterId);
    if (embedding) this.embeddings.set(memory.id, embedding);
    const written = current.filter((m) => m.source === 'user').length + (source === 'user' ? 1 : 0);
    const noticed = this.standing(this.current(characterId).filter((m) => m.source !== 'user'));
    for (const gone of noticed.slice(Math.max(MAX_MEMORIES_PER_CHARACTER - written, 0))) {
      await this.deleteMemory(gone.id);
    }
    return memory;
  }

  async replaceMemory(memoryId: string, replaced: ReplacedMemory): Promise<string | null> {
    const old = this.memories.find((m) => m.id === memoryId && !m.supersededAt);
    if (!old) return null;
    // As in replace_memory, free the old slot before enforcing the cap.
    old.supersededAt = this.now();
    const made = await this.addMemory(old.characterId, {
      content: replaced.content,
      category: replaced.category ?? old.category,
      importance: replaced.importance ?? old.importance,
      eventDate: replaced.eventDate ?? null,
    });
    old.supersededBy = made.id;
    this.changed(old.characterId);
    const past = await this.pastMemories(old.characterId, 10_000);
    for (const gone of past.slice(MAX_PAST_MEMORIES_PER_CHARACTER)) await this.deleteMemory(gone.id);
    return made.id;
  }

  async updateMemory(memoryId: string, changes: MemoryChanges): Promise<Memory | null> {
    if (
      changes.content === undefined &&
      changes.category === undefined &&
      changes.importance === undefined &&
      !changes.eventDate
    ) {
      return null;
    }
    const found = this.memories.find((m) => m.id === memoryId && !m.supersededAt);
    if (!found) return null;
    if (changes.content !== undefined && changes.content !== found.content) {
      found.content = changes.content;
      found.contentRevision = (found.contentRevision ?? 0) + 1;
      this.embeddings.delete(found.id);
    }
    if (changes.category !== undefined) found.category = changes.category;
    if (changes.importance !== undefined) found.importance = changes.importance;
    if (changes.eventDate) found.eventDate = changes.eventDate;
    found.updatedAt = this.now();
    this.changed(found.characterId);
    return found;
  }

  private async setEmbedding(memoryId: string, embedding: number[], expectedRevision?: number): Promise<boolean> {
    const found = this.memories.find((m) => m.id === memoryId && !m.supersededAt);
    if (!found) return false;
    if (
      expectedRevision !== undefined &&
      ((found.contentRevision ?? 0) !== expectedRevision || this.embeddings.has(memoryId))
    ) {
      return false;
    }
    this.embeddings.set(memoryId, embedding);
    return true;
  }

  async setEmbeddings(items: readonly PendingEmbedding[]): Promise<number> {
    let saved = 0;
    for (const item of items) {
      if (await this.setEmbedding(item.id, item.embedding, item.contentRevision)) saved += 1;
    }
    return saved;
  }

  async deleteMemory(memoryId: string): Promise<boolean> {
    const found = this.memories.find((m) => m.id === memoryId);
    if (!found) return false;
    this.memories = this.memories.filter((m) => m !== found);
    this.embeddings.delete(memoryId);
    this.changed(found.characterId);
    // What it replaced goes with it.
    for (const behind of this.memories.filter((m) => m.supersededBy === memoryId)) await this.deleteMemory(behind.id);
    return true;
  }

  async memoriesWithoutEmbedding(limit: number, scope?: ErasureScope): Promise<Memory[]> {
    if (limit <= 0) return [];
    if (scope) {
      this.asked.push('memoriesWithoutEmbedding');
      if (!this.characters.some((c) => c.id === scope.erasureFor && c.userId === this.userId)) return [];
    }
    const missing = this.memories.filter(
      (m) => (scope ? m.characterId === scope.erasureFor : !m.supersededAt) && !this.embeddings.has(m.id),
    );
    if (scope) missing.sort((a, b) => a.id.localeCompare(b.id));
    const count = scope ? Math.min(limit, MAX_ERASURE_MEMORIES) : limit;
    return missing.slice(0, count).map((m) => ({ ...m }));
  }
}
