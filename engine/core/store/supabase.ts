/**
 * The store kept in Supabase (supabase/migrations), through the person's own
 * signed-in client. Row level security limits every query to their rows; the
 * filters on user_id here only say the same thing again, and let the
 * database use its indexes.
 *
 * The client is passed in (supabase-js's `SupabaseClient`, or a stand-in in
 * tests). Its builder chains are typed loosely here so any supabase-js 2.x
 * client fits.
 */
import { LINES_PER_READING, MAX_ERASURE_MEMORIES, MAX_UNSAID_CHARS } from '../limits.ts';
import type {
  Call,
  CallEnd,
  Character,
  CharacterDraft,
  ClaimedReading,
  DueConversation,
  Episode,
  Forgetting,
  HeldConversation,
  MatchingLine,
  Memory,
  MemoryCategory,
  MemoryDraft,
  MemorySource,
  Message,
  NewMessage,
  Profile,
  ProfileChanges,
  ReadingEnd,
  ReadingReview,
  ReadingWritten,
  RewordedMemory,
  WhichMemories,
} from '../types.ts';
import {
  type ErasureScope,
  type MemoryChanges,
  type PendingEmbedding,
  type ReplacedMemory,
  type Store,
  StoreError,
  type StoreRefusal,
} from './store.ts';

interface DbError {
  message: string;
  code?: string;
}
interface DbResult {
  data: unknown;
  error: DbError | null;
}
/** The part of supabase-js's query builder used here. */
interface Query extends PromiseLike<DbResult> {
  select(columns?: string): Query;
  insert(values: object | object[]): Query;
  update(values: object): Query;
  upsert(values: object, options?: { onConflict?: string; ignoreDuplicates?: boolean }): Query;
  delete(): Query;
  eq(column: string, value: unknown): Query;
  is(column: string, value: null): Query;
  not(column: string, operator: string, value: unknown): Query;
  lt(column: string, value: unknown): Query;
  order(column: string, options?: { ascending?: boolean }): Query;
  limit(count: number): Query;
  maybeSingle(): Query;
}

/** What the store needs of a supabase-js client. */
export interface SupabaseLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rpc(fn: string, args?: Record<string, unknown>): any;
}

type Row = Record<string, unknown>;

const PROFILE = 'user_id,display_name,about,timezone,active_character_id,chat_model,onboarded_at,created_at';
const CHARACTER =
  'id,user_id,preset,name,tagline,personality,backstory,speaking_style,traits,sheet,voice,avatar,archived_at,created_at,updated_at';
const MESSAGE = 'id,seq,character_id,role,content,emotion,channel,created_at,cut_short,heard_chars,unsaid';
const CALL = 'id,character_id,started_at,ended_at,ended_by,mid_sentence';
const MEMORY =
  'id,character_id,content,category,importance,source,event_date,superseded_at,superseded_by,created_at,updated_at,content_revision';
const EPISODE = 'id,character_id,summary,started_at,ended_at';

const REFUSALS: readonly StoreRefusal[] = ['too_many_characters', 'archive_full', 'memory_full', 'memory_is_history'];

function failure(error: DbError): StoreError {
  const refusal = REFUSALS.find((kind) => error.message.includes(kind));
  // The database's message for a refusal is just its name; anything else is
  // reported by code only, never with what was being written.
  return new StoreError(refusal ?? 'failed', refusal ?? `the store refused (${error.code ?? 'unknown'})`);
}

async function run(query: PromiseLike<DbResult>): Promise<unknown> {
  const { data, error } = await query;
  if (error) throw failure(error);
  return data;
}

async function rows(query: PromiseLike<DbResult>): Promise<Row[]> {
  const data = await run(query);
  return Array.isArray(data) ? (data as Row[]) : [];
}

async function oneRow(query: PromiseLike<DbResult>): Promise<Row | null> {
  const data = await run(query);
  if (Array.isArray(data)) return (data[0] as Row | undefined) ?? null;
  return (data as Row | null) ?? null;
}

const idsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const date = (value: unknown): Date => new Date(String(value));
const maybeDate = (value: unknown): Date | null => (value ? new Date(String(value)) : null);
const vector = (values: number[]): string => `[${values.join(',')}]`;
/**
 * What a search is to leave out, as its argument. Sent only when there is
 * something: a search with nothing to leave out is asked the same of a
 * database from before 20261210180000_one_owner.sql, and one that has
 * something fails there rather than give the same matches again.
 */
const leftOut = (exclude: readonly string[]): { p_exclude?: string[] } =>
  exclude.length ? { p_exclude: [...exclude] } : {};

function profileOf(row: Row): Profile {
  return {
    userId: str(row.user_id),
    displayName: str(row.display_name),
    about: str(row.about),
    timezone: str(row.timezone),
    activeCharacterId: (row.active_character_id as string | null) ?? null,
    chatModel: str(row.chat_model),
    onboardedAt: maybeDate(row.onboarded_at),
    createdAt: date(row.created_at),
  };
}

function characterOf(row: Row): Character {
  return {
    id: str(row.id),
    userId: str(row.user_id),
    preset: (row.preset as string | null) ?? null,
    name: str(row.name),
    tagline: str(row.tagline),
    personality: str(row.personality),
    backstory: str(row.backstory),
    speakingStyle: str(row.speaking_style),
    voice: str(row.voice),
    avatar: str(row.avatar) || 'ayaka',
    traits: Array.isArray(row.traits) ? (row.traits as unknown[]).filter((t): t is string => typeof t === 'string') : [],
    sheet: str(row.sheet),
    archivedAt: maybeDate(row.archived_at),
    createdAt: date(row.created_at),
    updatedAtRaw: str(row.updated_at),
    updatedAt: date(row.updated_at),
  };
}

function messageOf(row: Row): Message {
  return {
    id: str(row.id),
    characterId: str(row.character_id),
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: str(row.content),
    emotion: (row.emotion as string | null) ?? null,
    channel: row.channel === 'call' ? 'call' : 'chat',
    createdAt: date(row.created_at),
    cutShort: row.cut_short === true,
    heardChars: typeof row.heard_chars === 'number' ? row.heard_chars : null,
    unsaid: str(row.unsaid),
  };
}

function callOf(row: Row): Call {
  return {
    id: str(row.id),
    characterId: str(row.character_id),
    startedAt: date(row.started_at),
    endedAt: date(row.ended_at),
    endedBy: str(row.ended_by) as CallEnd,
    midSentence: row.mid_sentence === true,
  };
}

function memoryOf(row: Row): Memory {
  return {
    id: str(row.id),
    characterId: str(row.character_id),
    content: str(row.content),
    category: (str(row.category) || 'fact') as MemoryCategory,
    importance: Number(row.importance ?? 3),
    source: (str(row.source) || 'conversation') as MemorySource,
    eventDate: row.event_date ? String(row.event_date).slice(0, 10) : null,
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    supersededAt: maybeDate(row.superseded_at),
    supersededBy: (row.superseded_by as string | null) ?? null,
    contentRevision: typeof row.content_revision === 'number' ? row.content_revision : Number(row.content_revision ?? 0),
  };
}

function episodeOf(row: Row): Episode {
  return {
    id: str(row.id),
    characterId: str(row.character_id),
    summary: str(row.summary),
    startedAt: date(row.started_at),
    endedAt: date(row.ended_at),
  };
}

function characterRow(draft: CharacterDraft): Row {
  return {
    name: draft.name,
    personality: draft.personality,
    voice: draft.voice,
    tagline: draft.tagline ?? '',
    backstory: draft.backstory ?? '',
    speaking_style: draft.speakingStyle ?? '',
    ...(draft.avatar === undefined ? {} : { avatar: draft.avatar }),
    traits: draft.traits ?? [],
    sheet: draft.sheet ?? '',
  };
}

export class SupabaseStore implements Store {
  readonly userId: string;
  private readonly db: SupabaseLike;

  /** `userId` is the signed-in person's (session.user.id). */
  constructor(client: SupabaseLike, userId: string) {
    this.db = client;
    this.userId = userId;
  }

  private table(name: string): Query {
    return this.db.from(name) as Query;
  }

  private rpc(fn: string, args: Record<string, unknown>): PromiseLike<DbResult> {
    return this.db.rpc(fn, args) as PromiseLike<DbResult>;
  }

  // --- the person ---

  async getProfile(): Promise<Profile> {
    const found = await oneRow(this.table('profiles').select(PROFILE).eq('user_id', this.userId).maybeSingle());
    if (found) return profileOf(found);
    // Normally made at sign-up (the auth.users trigger); this covers older logins.
    await run(this.table('profiles').upsert({ user_id: this.userId }, { onConflict: 'user_id', ignoreDuplicates: true }));
    const made = await oneRow(this.table('profiles').select(PROFILE).eq('user_id', this.userId).maybeSingle());
    if (!made) throw new StoreError('failed', 'the profile could not be made');
    return profileOf(made);
  }

  async updateProfile(changes: ProfileChanges): Promise<Profile> {
    const values: Row = {};
    if (changes.displayName !== undefined) values.display_name = changes.displayName;
    if (changes.about !== undefined) values.about = changes.about;
    if (changes.timezone !== undefined) values.timezone = changes.timezone;
    if (changes.activeCharacterId !== undefined) values.active_character_id = changes.activeCharacterId;
    if (changes.chatModel !== undefined) values.chat_model = changes.chatModel;
    const hasValues = Object.keys(values).length > 0;
    if (!changes.onboarded) {
      if (!hasValues) return this.getProfile();
      // Common path: single UPDATE ... RETURNING round trip when the profile row already exists.
      const updated = await oneRow(this.table('profiles').update(values).eq('user_id', this.userId).select(PROFILE).maybeSingle());
      if (updated) return profileOf(updated);
      await this.getProfile();
      const after = await oneRow(this.table('profiles').update(values).eq('user_id', this.userId).select(PROFILE).maybeSingle());
      return after ? profileOf(after) : this.getProfile();
    }
    await this.getProfile();
    if (hasValues) {
      await run(this.table('profiles').update(values).eq('user_id', this.userId));
    }
    // Once: the first time is kept.
    const stamped = await oneRow(
      this.table('profiles')
        .update({ onboarded_at: new Date().toISOString() })
        .eq('user_id', this.userId)
        .is('onboarded_at', null)
        .select(PROFILE)
        .maybeSingle(),
    );
    return stamped ? profileOf(stamped) : this.getProfile();
  }

  async eraseEverything(): Promise<void> {
    // Characters take their messages, calls, episodes and memories with them (ON DELETE CASCADE).
    await run(this.table('characters').delete().eq('user_id', this.userId));
    await run(
      this.table('profiles')
        .update({ display_name: '', about: '', active_character_id: null, chat_model: '', onboarded_at: null })
        .eq('user_id', this.userId),
    );
  }

  // --- characters ---

  async listCharacters(options: { archived?: boolean } = {}): Promise<Character[]> {
    const query = this.table('characters').select(CHARACTER).eq('user_id', this.userId);
    const found = options.archived
      ? await rows(query.not('archived_at', 'is', null).order('archived_at', { ascending: false }).order('id'))
      : await rows(query.is('archived_at', null).order('created_at').order('id'));
    return found.map(characterOf);
  }

  async getCharacter(id: string, options: { includeArchived?: boolean } = {}): Promise<Character | null> {
    let query = this.table('characters').select(CHARACTER).eq('user_id', this.userId).eq('id', id);
    if (!options.includeArchived) query = query.is('archived_at', null);
    const found = await oneRow(query.maybeSingle());
    return found ? characterOf(found) : null;
  }

  async createCharacter(draft: CharacterDraft, options: { preset?: string } = {}): Promise<Character> {
    await this.getProfile();
    const made = await oneRow(
      this.table('characters')
        .insert({ ...characterRow(draft), avatar: draft.avatar ?? 'ayaka', user_id: this.userId, preset: options.preset ?? null })
        .select(CHARACTER),
    );
    if (!made) throw new StoreError('failed', 'the character was not made');
    return characterOf(made);
  }

  async updateCharacter(id: string, draft: CharacterDraft): Promise<Character | null> {
    const changed = await oneRow(
      this.table('characters')
        // Changed by its maker, a preset is one of their own from now on.
        .update({ ...characterRow(draft), preset: null })
        .eq('user_id', this.userId)
        .eq('id', id)
        .is('archived_at', null)
        .select(CHARACTER),
    );
    return changed ? characterOf(changed) : null;
  }

  async setCharacterAvatar(id: string, avatar: string, expected?: import('./store.ts').AvatarGuard): Promise<Character | null> {
    let query = this.table('characters').update({ avatar }).eq('user_id', this.userId).eq('id', id);
    if (!expected?.includeArchived) query = query.is('archived_at', null);
    if (expected) query = query.eq('avatar', expected.avatar).eq('updated_at', expected.updatedAt);
    const changed = await oneRow(query.select(CHARACTER));
    return changed ? characterOf(changed) : null;
  }

  async expressionsOff(id: string): Promise<string[]> {
    const found = await oneRow(
      this.table('characters')
        .select('expressions_off')
        .eq('user_id', this.userId)
        .eq('id', id)
        .maybeSingle(),
    );
    return idsOf(found?.expressions_off);
  }

  async setExpressionsOff(id: string, off: readonly string[]): Promise<string[] | null> {
    const changed = await oneRow(
      this.table('characters')
        .update({ expressions_off: [...off] })
        .eq('user_id', this.userId)
        .eq('id', id)
        .is('archived_at', null)
        .select('expressions_off'),
    );
    return changed ? idsOf(changed.expressions_off) : null;
  }

  async archiveCharacter(id: string): Promise<boolean> {
    const done = await rows(
      this.table('characters')
        .update({ archived_at: new Date().toISOString() })
        .eq('user_id', this.userId)
        .eq('id', id)
        .is('archived_at', null)
        .select('id'),
    );
    return done.length > 0;
  }

  async restoreCharacter(id: string): Promise<Character | null> {
    const back = await oneRow(
      this.table('characters')
        .update({ archived_at: null })
        .eq('user_id', this.userId)
        .eq('id', id)
        .not('archived_at', 'is', null)
        .select(CHARACTER),
    );
    return back ? characterOf(back) : null;
  }

  // --- the conversation ---

  async recentMessages(characterId: string, limit: number, before?: string): Promise<Message[]> {
    if (limit <= 0) return [];
    let query = this.table('messages').select(MESSAGE).eq('user_id', this.userId).eq('character_id', characterId);
    if (before) {
      const from = await oneRow(
        this.table('messages').select('seq').eq('user_id', this.userId).eq('character_id', characterId).eq('id', before).maybeSingle(),
      );
      if (!from) return [];
      query = query.lt('seq', from.seq);
    }
    const found = await rows(query.order('seq', { ascending: false }).limit(limit));
    return found.reverse().map(messageOf);
  }

  async addMessage(characterId: string, message: NewMessage): Promise<Message> {
    const made = await oneRow(
      this.table('messages')
        .insert({
          user_id: this.userId,
          character_id: characterId,
          role: message.role,
          content: message.content,
          emotion: message.emotion ?? null,
          channel: message.channel ?? 'chat',
          cut_short: message.cutShort ?? false,
          unsaid: (message.unsaid ?? '').slice(0, MAX_UNSAID_CHARS),
        })
        .select(MESSAGE),
    );
    if (!made) throw new StoreError('failed', 'the line was not kept');
    return messageOf(made);
  }

  async setHeard(messageId: string, heardChars: number): Promise<Message | null> {
    const line = await oneRow(
      this.table('messages').select(MESSAGE).eq('user_id', this.userId).eq('id', messageId).eq('role', 'assistant').maybeSingle(),
    );
    // A line of a call already holds only what was said: it is left as it is.
    if (!line || line.channel === 'call') return line ? messageOf(line) : null;
    const length = str(line.content).length;
    const cut = heardChars < length;
    const changed = await oneRow(
      this.table('messages')
        .update({ cut_short: cut, heard_chars: cut ? Math.max(heardChars, 0) : null })
        .eq('user_id', this.userId)
        .eq('id', messageId)
        .select(MESSAGE),
    );
    return changed ? messageOf(changed) : null;
  }

  async deleteMessage(messageId: string): Promise<boolean> {
    const gone = await rows(this.table('messages').delete().eq('user_id', this.userId).eq('id', messageId).select('id'));
    return gone.length > 0;
  }

  async clearMessages(characterId: string): Promise<number> {
    // Run sequentially so messages_delete_summaries / review_source_deleted triggers
    // never collide with a concurrent DELETE FROM episodes.
    const gone = await rows(
      this.table('messages').delete().eq('user_id', this.userId).eq('character_id', characterId).select('id'),
    );
    await run(this.table('calls').delete().eq('user_id', this.userId).eq('character_id', characterId));
    await run(this.table('episodes').delete().eq('user_id', this.userId).eq('character_id', characterId));
    return gone.length;
  }

  async matchingLines(
    characterId: string,
    text: string,
    options: { before: number | null; limit: number; around: number; whole: number; exclude?: readonly string[] },
  ): Promise<MatchingLine[]> {
    if (options.limit <= 0) return [];
    const found = await rows(
      this.rpc('matching_lines_v2', {
        p_character_id: characterId,
        p_text: text,
        p_before: options.before,
        p_limit: options.limit,
        p_around: options.around,
        p_whole: options.whole,
        ...leftOut(options.exclude ?? []),
      }),
    );
    // One row for each line shown, under the match it is shown for.
    const hits = new Map<number, { seq: number; line: Message; matched: boolean; unread: boolean; passage: string | null }[]>();
    for (const row of found) {
      const hit = Number(row.hit);
      if (!hits.has(hit)) hits.set(hit, []);
      hits.get(hit)!.push({
        seq: Number(row.seq),
        line: messageOf(row),
        matched: row.matched === true,
        unread: row.unread !== false,
        passage: typeof row.passage === 'string' && row.passage ? row.passage : null,
      });
    }
    const matches: MatchingLine[] = [];
    for (const [place, shown] of [...hits].sort((a, b) => b[0] - a[0])) {
      const match = shown.find((item) => item.matched);
      if (!match) continue;
      matches.push({
        place,
        line: match.line,
        passage: match.passage,
        around: shown.sort((a, b) => a.seq - b.seq).map((item) => item.line),
        unreadIds: shown.filter((item) => item.unread).map((item) => item.line.id),
      });
    }
    return matches;
  }

  async addCall(characterId: string, call: Omit<Call, 'id' | 'characterId'>): Promise<Call> {
    const made = await oneRow(
      this.table('calls')
        .insert({
          user_id: this.userId,
          character_id: characterId,
          started_at: call.startedAt.toISOString(),
          ended_at: call.endedAt.toISOString(),
          ended_by: call.endedBy,
          mid_sentence: call.midSentence,
        })
        .select(CALL),
    );
    if (!made) throw new StoreError('failed', 'the call was not kept');
    return callOf(made);
  }

  async recentCalls(characterId: string, limit: number): Promise<Call[]> {
    if (limit <= 0) return [];
    const found = await rows(
      this.table('calls')
        .select(CALL)
        .eq('user_id', this.userId)
        .eq('character_id', characterId)
        .order('ended_at', { ascending: false })
        .order('id')
        .limit(limit),
    );
    return found.map(callOf);
  }

  // --- episodes ---

  async recentEpisodes(characterId: string, limit: number): Promise<Episode[]> {
    if (limit <= 0) return [];
    const found = await rows(
      this.table('episodes')
        .select(EPISODE)
        .eq('user_id', this.userId)
        .eq('character_id', characterId)
        .order('ended_at', { ascending: false })
        .order('id')
        .limit(limit),
    );
    return found.map(episodeOf);
  }

  async addEpisode(characterId: string, episode: Omit<Episode, 'id' | 'characterId'>): Promise<Episode> {
    const made = await oneRow(
      this.table('episodes')
        .insert({
          user_id: this.userId,
          character_id: characterId,
          summary: episode.summary,
          started_at: episode.startedAt.toISOString(),
          ended_at: episode.endedAt.toISOString(),
        })
        .select(EPISODE),
    );
    if (!made) throw new StoreError('failed', 'the summary was not kept');
    return episodeOf(made);
  }

  async deleteEpisode(episodeId: string): Promise<boolean> {
    const gone = await rows(this.table('episodes').delete().eq('user_id', this.userId).eq('id', episodeId).select('id'));
    return gone.length > 0;
  }

  async searchEpisodes(characterId: string, text: string, limit: number, exclude: readonly string[] = []): Promise<Episode[]> {
    if (limit <= 0) return [];
    const found = await rows(
      this.rpc('search_episodes', { p_character_id: characterId, p_text: text, p_limit: limit, ...leftOut(exclude) }),
    );
    return found.map(episodeOf);
  }

  // --- reading for memories ---

  async readingsDue(minLines: number, quietSeconds: number, leaseSeconds: number): Promise<DueConversation[]> {
    const found = await rows(
      this.rpc('readings_due', {
        p_min_lines: minLines,
        p_quiet_seconds: quietSeconds,
        p_lease_seconds: leaseSeconds,
      }),
    );
    return found.map((row) => ({
      characterId: str(row.character_id),
      unread: Number(row.unread),
      lastAt: date(row.last_at),
    }));
  }

  async claimReading(characterId: string, leaseSeconds: number, maxLines: number): Promise<ClaimedReading | null> {
    const found = await rows(
      this.rpc('claim_reading', { p_character_id: characterId, p_lease_seconds: leaseSeconds, p_max_lines: maxLines }),
    );
    // Every row carries the lease and what the conversation's readings have
    // found out; one of them, what is still waiting to be forgotten.
    const first = found[0];
    if (!first) return null;
    return {
      lease: str(first.lease),
      linesAtOnce: typeof first.lines_at_once === 'number' ? first.lines_at_once : null,
      cleanReadings: Number(first.clean_readings) || 0,
      failures: Number(first.failures) || 0,
      lines: found
        .map((row) => ({ seq: Number(row.seq), line: messageOf({ ...row, character_id: characterId }) }))
        .sort((a, b) => a.seq - b.seq)
        .map((item) => item.line),
      forgetting: forgettingOf(found.find((row) => Array.isArray(row.forgetting))?.forgetting),
    };
  }

  async forgettingDue(leaseSeconds: number): Promise<string[]> {
    const found = await rows(this.rpc('forgetting_due_v2', { p_lease_seconds: leaseSeconds }));
    return found.map((row) => str(row.character_id));
  }

  async claimForgetting(characterId: string, leaseSeconds: number): Promise<ClaimedReading | null> {
    const [taken] = await rows(
      this.rpc('claim_forgetting_v2', { p_character_id: characterId, p_lease_seconds: leaseSeconds }),
    );
    if (!taken) return null;
    return {
      lease: str(taken.lease),
      linesAtOnce: typeof taken.lines_at_once === 'number' ? taken.lines_at_once : null,
      cleanReadings: Number(taken.clean_readings) || 0,
      failures: Number(taken.failures) || 0,
      lines: [],
      forgetting: forgettingOf(taken.forgetting),
      ...(taken.review != null ? { review: reviewOf(taken.review) } : {}),
    };
  }

  async holdReading(characterId: string): Promise<HeldConversation | null> {
    const [held] = await rows(this.rpc('hold_reading', { p_character_id: characterId }));
    if (!held) return null;
    return {
      lease: str(held.lease),
      linesAtOnce: typeof held.lines_at_once === 'number' ? held.lines_at_once : null,
      cleanReadings: Number(held.clean_readings) || 0,
      failures: Number(held.failures) || 0,
      retrySeconds: Number(held.retry_seconds) || 0,
      forgetting: forgettingOf(held.forgetting),
    };
  }

  async endReading(characterId: string, lease: string, end: ReadingEnd): Promise<ReadingWritten | null> {
    const reworded = (memory: RewordedMemory) => ({
      id: memory.memoryId,
      content: memory.content,
      importance: memory.importance,
      event_date: memory.eventDate,
    });
    const written = await run(
      this.rpc('end_reading_v2', {
        p_source_ids: end.sourceIds,
        p_carried_episode_id: end.carriedEpisodeId,
        ...(end.review ? { p_review: end.review } : {}),
        p_character_id: characterId,
        p_lease: lease,
        p_read: end.read,
        p_set_aside: end.setAside,
        p_changes: {
          delete: end.changes.delete,
          replace: end.changes.replace.map(reworded),
          update: end.changes.update.map(reworded),
          add: end.changes.add.map((draft) => ({
            content: draft.content,
            category: draft.category ?? null,
            importance: draft.importance ?? null,
            event_date: draft.eventDate ?? null,
          })),
        },
        p_episode: end.episode && {
          extend: end.episode.extend,
          summary: end.episode.summary,
          started_at: end.episode.startedAt.toISOString(),
          ended_at: end.episode.endedAt.toISOString(),
        },
        p_lines_at_once: end.linesAtOnce,
        p_clean_readings: end.cleanReadings,
        p_failures: end.failures,
        p_retry_seconds: end.retrySeconds > 0 ? end.retrySeconds : null,
        ...(end.erase.length ? { p_erase: end.erase } : {}),
        ...(end.eraseSummaries.length ? { p_erase_summaries: end.eraseSummaries } : {}),
        // Left out, what is waiting to be forgotten stays as it was.
        ...(end.forgetting ? { p_forgetting: end.forgetting } : {}),
      }),
    );
    // Nothing: the lease was no longer this reading's, or what it read has been erased since. Nothing was written.
    if (typeof written !== 'object' || written === null) return null;
    const count = written as Row;
    return {
      added: Number(count.added) || 0,
      reworded: Number(count.reworded) || 0,
      replaced: Number(count.replaced) || 0,
      dropped: Number(count.dropped) || 0,
      erasedLines: Number(count.erased_lines) || 0,
      erasedSummaries: Number(count.erased_summaries) || 0,
    };
  }

  // --- memories ---

  async topMemories(characterId: string, limit: number): Promise<Memory[]> {
    if (limit <= 0) return [];
    const found = await rows(
      this.table('memories')
        .select(MEMORY)
        .eq('user_id', this.userId)
        .eq('character_id', characterId)
        .is('superseded_at', null)
        .order('importance', { ascending: false })
        .order('updated_at', { ascending: false })
        .order('id')
        .limit(limit),
    );
    return found.map(memoryOf);
  }

  async pastMemories(characterId: string, limit: number): Promise<Memory[]> {
    if (limit <= 0) return [];
    const found = await rows(
      this.table('memories')
        .select(MEMORY)
        .eq('user_id', this.userId)
        .eq('character_id', characterId)
        .not('superseded_at', 'is', null)
        .order('superseded_at', { ascending: false })
        .order('id')
        .limit(limit),
    );
    return found.map(memoryOf);
  }

  async memoriesAround(characterId: string, day: string, daysBefore: number, daysAfter: number, limit: number): Promise<Memory[]> {
    if (limit <= 0) return [];
    const found = await rows(
      this.rpc('memories_around', {
        p_character_id: characterId,
        p_day: day,
        p_days_before: daysBefore,
        p_days_after: daysAfter,
        p_limit: limit,
      }),
    );
    return found.map(memoryOf);
  }

  async searchMemories(
    characterId: string,
    text: string,
    options: { embedding?: number[] | null; limit: number; which?: WhichMemories; exclude?: readonly string[] },
  ): Promise<Memory[]> {
    if (options.limit <= 0) return [];
    const found = await rows(
      this.rpc('search_memories', {
        p_character_id: characterId,
        p_text: text,
        p_embedding: options.embedding ? vector(options.embedding) : null,
        p_limit: options.limit,
        p_which: options.which ?? 'current',
        ...leftOut(options.exclude ?? []),
      }),
    );
    return found.map(memoryOf);
  }

  async addMemory(characterId: string, draft: MemoryDraft, embedding?: number[] | null): Promise<Memory> {
    const made = await oneRow(
      this.table('memories')
        .insert({
          user_id: this.userId,
          character_id: characterId,
          content: draft.content,
          category: draft.category ?? 'fact',
          importance: draft.importance ?? 3,
          source: draft.source ?? 'conversation',
          event_date: draft.eventDate ?? null,
          embedding: embedding ? vector(embedding) : null,
        })
        .select(MEMORY),
    );
    if (!made) throw new StoreError('failed', 'the memory was not kept');
    return memoryOf(made);
  }

  async replaceMemory(memoryId: string, replaced: ReplacedMemory): Promise<string | null> {
    const data = await run(
      this.rpc('replace_memory', {
        p_memory_id: memoryId,
        p_content: replaced.content,
        p_importance: replaced.importance ?? null,
        p_event_date: replaced.eventDate ?? null,
        p_category: replaced.category ?? null,
      }),
    );
    return typeof data === 'string' ? data : null;
  }

  async updateMemory(memoryId: string, changes: MemoryChanges): Promise<Memory | null> {
    const values: Row = {};
    if (changes.content !== undefined) values.content = changes.content;
    if (changes.category !== undefined) values.category = changes.category;
    if (changes.importance !== undefined) values.importance = changes.importance;
    if (changes.eventDate) values.event_date = changes.eventDate;
    if (!Object.keys(values).length) return null;
    const changed = await oneRow(
      this.table('memories')
        .update(values)
        .eq('user_id', this.userId)
        .eq('id', memoryId)
        // What has been replaced is history, and history is not reworded.
        .is('superseded_at', null)
        .select(MEMORY),
    );
    return changed ? memoryOf(changed) : null;
  }

  async setEmbeddings(items: readonly PendingEmbedding[]): Promise<number> {
    if (!items.length) return 0;
    const payload = items.map((item) => ({
      id: item.id,
      embedding: vector(item.embedding),
      ...(item.contentRevision !== undefined ? { content_revision: item.contentRevision } : {}),
    }));
    const { data, error } = await this.rpc('set_memory_embeddings', { p_items: payload });
    if (error) throw failure(error);
    return Number(data ?? 0);
  }

  async deleteMemory(memoryId: string): Promise<boolean> {
    const gone = await rows(this.table('memories').delete().eq('user_id', this.userId).eq('id', memoryId).select('id'));
    return gone.length > 0;
  }

  async memoriesWithoutEmbedding(limit: number, scope?: ErasureScope): Promise<Memory[]> {
    if (limit <= 0) return [];
    const own = this.table('memories').select(MEMORY).eq('user_id', this.userId);
    const query = scope ? own.eq('character_id', scope.erasureFor) : own.is('superseded_at', null);
    const count = scope ? Math.min(limit, MAX_ERASURE_MEMORIES) : limit;
    const found = await rows(query.is('embedding', null).order(scope ? 'id' : 'created_at').limit(count));
    return found.map(memoryOf);
  }
}

/** Never reinterpret a damaged checkpoint as a completed screen or a
 * normal history search. A failed claim can lapse without publishing it. */
function reviewOf(value: unknown): ReadingReview {
  const record = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
  const strings = (x: unknown): x is string[] =>
    Array.isArray(x) && x.every((s) => typeof s === 'string' && s.length > 0);
  const proposals = (x: unknown, reword = false) => Array.isArray(x) && x.every((m: unknown) =>
    record(m) && typeof m.content === 'string' && m.content.length > 0 && (!reword || typeof m.memoryId === 'string'));
  if (record(value) && strings(value.sourceIds) && value.sourceIds.length > 0 && value.sourceIds.length <= LINES_PER_READING
    && (value.carriedEpisodeId === null || typeof value.carriedEpisodeId === 'string')
    && Number.isFinite(Date.parse(str(value.startedAt))) && Number.isFinite(Date.parse(str(value.endedAt)))
    && strings(value.topics) && Number.isSafeInteger(value.next) && Number(value.next) >= 0
    && Array.isArray(value.rejected) && value.rejected.every((n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0)
    && record(value.changes) && proposals(value.changes.add) && proposals(value.changes.replace, true)
    && proposals(value.changes.update, true) && strings(value.changes.delete)) {
    return value as unknown as ReadingReview;
  }
  throw new StoreError('failed', 'invalid memory review');
}

/**
 * What is still waiting to be forgotten, as the conversation's row holds it
 * (memory_readings.forgetting). Anything in it that is not a request in the
 * shape this app writes is left out rather than guessed at.
 */
export function forgettingOf(value: unknown): Forgetting[] {
  if (!Array.isArray(value)) return [];
  const ids = (list: unknown): string[] =>
    Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string' && id !== '') : [];
  const count = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) ? n : null);
  const waiting: Forgetting[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { what, kept, nearest, before } = item as Row;
    if (typeof what !== 'string' || !what.trim()) continue;
    const left = (typeof kept === 'object' && kept !== null ? kept : {}) as Row;
    waiting.push({
      what,
      kept: { memories: ids(left.memories), summaries: ids(left.summaries) },
      nearest: count(nearest),
      before: count(before),
    });
  }
  return waiting;
}
