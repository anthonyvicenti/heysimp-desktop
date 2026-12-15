/**
 * Reading conversations that have gone quiet for what to remember, and giving
 * memories their embeddings. Run by the app: there is no server worker.
 *
 * When: a conversation is read once it has 16 unread lines, or as soon as it
 * has been quiet for 90 seconds. The app asks (`readDueConversations`) after a
 * reply, when a call ends, and when it comes to the front.
 *
 * One reading has one owner and one ending:
 *
 *   - It takes the conversation under a lease (`store.claimReading`), so one
 *     device reads it at a time. A device that stops part of the way is taken
 *     over from once its lease has lapsed (LEASE_SECONDS).
 *   - It shows the model the oldest unread lines, as many as fit and ending
 *     after a line of hers (`readableLines`), and asks what they change.
 *   - It ends (`store.endReading`) by writing what it learned, the summary of
 *     the stretch, the lines as read and the conversation as free again, in
 *     one write. That write is refused whole when the lease is no longer this
 *     reading's. So a line is marked read only together with what was learned
 *     from it, and what was learned is written once, by one device, or not at
 *     all. Only private proposal screening can pause before that write.
 *     Its evidence and cursor are checked again on resumption.
 *   - The same write is refused when a line the reading was shown, or the
 *     summary it carried on from, has been erased since it took them: what
 *     it learned from that is not written back, and the conversation is read
 *     again as it now is.
 *   - The same write is refused when the conversation's memories have
 *     changed since the reading took it: the person put one right, added or
 *     deleted one on the Memories screen. What it learned, it learned with
 *     the old ones in front of the model; it is read again with the new.
 *   - When they asked in the stretch for something to be forgotten, what
 *     holds it is gone through as the reading goes (forget.ts, which only
 *     reads) and erased in that last write: memories, summaries and lines,
 *     in this stretch or long before it, the request among them. Until that
 *     write nothing is gone. A reading that fails, is stopped or is taken
 *     over before its end has erased nothing, and still has the request to
 *     read again.
 *   - What could not be gone through within the pass's allowance is not
 *     dropped: it is written, in the same write, as still waiting
 *     (`Forgetting`), with where it got to, and the next pass goes on from
 *     there (`forgettingDue`, `claimForgetting`), before it reads anything
 *     new. A stretch read while something is waiting to be forgotten is not
 *     summed up: the summary could tell what is being forgotten.
 *   - Something forgotten from the Memories screen takes the conversation
 *     (`forget`): a reading that was out while that ran is no longer its
 *     holder, and its last write is refused like any other that lost it.
 *
 * What a conversation's readings find out is kept with the conversation, for
 * every device and every later pass (`ReadingState`):
 *
 *   - An answer that cannot be read (not the JSON asked for, or cut off) says
 *     nothing about the lines: the reading is tried again on about half of
 *     them, and the size that works is where the next reading starts, not
 *     found again each time. After CLEAN_READINGS_TO_GROW readings in a row
 *     at that size, twice as many are tried.
 *   - A reading that fails waits before it is tried again (FAILED_WAIT_SECONDS).
 *   - When the smallest part, one line of theirs, cannot be read after every
 *     try (UNREADABLE_WAITS_SECONDS between them), that line is set aside:
 *     left out of later readings, and never marked read. One line the model
 *     will not answer about does not stop everything after it from being
 *     remembered, and nothing is recorded as read that was not.
 *
 * And one pass has one allowance, for every conversation it reads and
 * everything it forgets together (allowance.ts): REQUESTS_PER_PASS requests
 * to the model and PASS_MS of time. No request is started once it is used
 * up, whatever the request is for: the pass stops where it is, keeping what
 * it found out and where its forgetting got to, and the next pass goes on
 * from there. A pass never asks more than its allowance, and so never holds
 * a conversation longer than its lease.
 */
import { LISTENED_CALL_LABEL } from './briefing.ts';
import { LINES_PER_READING } from '../limits.ts';
import type { Store } from '../store/store.ts';
import { clockOf } from '../time.ts';
import type { ClaimedReading, Episode, Memory, Message, ReadingEnd, ReadingReview, ReadingState } from '../types.ts';
import type { Chat } from '../worker/ask.ts';
import { abortError, isAbort } from '../worker/errors.ts';
import { type Allowance, allowanceFrom, counted, usedUp } from './allowance.ts';
import { type Embed, embedAllWithin } from './embeddings.ts';
import { type Changes, extract, fewerLines, readableLines } from './extract.ts';
import { askToForget, forgetRun, type ForgetRun, goThrough, screenProposals } from './forget.ts';

export { PASS_MS, REQUESTS_PER_PASS } from './allowance.ts';

export const READ_AFTER_LINES = 16;
export const READ_AFTER_QUIET_SECONDS = 90;
/** How long a reading holds its conversation. Longer than a pass can take, so a lease only lapses on a device that stopped. */
export const LEASE_SECONDS = 300;
export { LINES_PER_READING } from '../limits.ts';
/** Lines within this long of a conversation already read are more of it. */
export const SAME_CONVERSATION_MS = 30 * 60_000;
/** Readings in a row at the size a conversation has settled on, before twice as many lines are tried again. */
export const CLEAN_READINGS_TO_GROW = 4;
/** The wait before a reading that failed is tried again. */
export const FAILED_WAIT_SECONDS = 300;
/**
 * The waits between tries of a smallest part whose answer cannot be read.
 * After the last of them it is tried once more and then set aside: three
 * tries, over more than half an hour, so a model having a bad few minutes
 * costs no line.
 */
export const UNREADABLE_WAITS_SECONDS: readonly number[] = [300, 1800];
// What the model is shown of what is already remembered: the most important,
// and whatever bears on the conversation (so it can be reworded, not repeated).
const STANDING_SHOWN = 25;
const RELATED_SHOWN = 20;
// Nobody is waiting on a reading, so the embedding can take its time.
const EMBEDDING_MS = 15_000;
const EMBEDDINGS_PER_PASS = 32;

export interface ReadDeps {
  store: Store;
  chat: Chat;
  embed: Embed | null;
  /** Who reads: the writer model (chatModels.ts). */
  model: string;
  /** The time now. Left out: this device's clock. */
  now?: () => Date;
}

export interface Reading {
  characterId: string;
  /** The lines this reading showed the model and marked read. */
  lines: number;
  /** Whether unread lines, a paused review or a pending erasure remain after this reading. */
  more: boolean;
  added: number;
  reworded: number;
  replaced: number;
  dropped: number;
  /** Requests to forget gone through to their end, and erased. */
  forgotten: number;
  /** Requests to forget still waiting after this, with where they got to: gone on with by the next pass. */
  forgetting: number;
  /** Lines set aside: the model gave no readable answer about them after every try. They are not marked read. */
  setAside: number;
  /**
   * False when the reading wrote nothing: it failed, the pass's allowance
   * ran out part of the way, or another device took the conversation over.
   */
  ok: boolean;
}

async function alreadyRemembered(deps: ReadDeps, characterId: string, lines: readonly Message[]): Promise<Memory[]> {
  const standing = await deps.store.topMemories(characterId, STANDING_SHOWN + 1);
  if (standing.length <= STANDING_SHOWN) return standing;
  const said = lines
    .filter((line) => line.role === 'user')
    .map((line) => line.content)
    .join('\n');
  const [embedding] = await embedAllWithin(deps.embed, [said], EMBEDDING_MS);
  const related = await deps.store.searchMemories(characterId, said, { embedding, limit: RELATED_SHOWN });
  const seen = new Set(related.map((memory) => memory.id));
  return [...related, ...standing.slice(0, STANDING_SHOWN).filter((memory) => !seen.has(memory.id))];
}

/** The conversation these lines carry on, if they followed closely on one already read. */
async function carriedOn(store: Store, characterId: string, lines: readonly Message[]): Promise<Episode | null> {
  const [latest] = await store.recentEpisodes(characterId, 1);
  // A call she listened in on is its own memory: a chat after it starts a new one.
  if (!latest || latest.summary.startsWith(LISTENED_CALL_LABEL)) return null;
  const gap = lines[0]!.createdAt.getTime() - latest.endedAt.getTime();
  return gap <= SAME_CONVERSATION_MS ? latest : null;
}

/** What the next reading starts from, after one that went well. */
function afterClean(state: ReadingState): ReadingState {
  if (state.linesAtOnce === null) return { linesAtOnce: null, cleanReadings: 0, failures: 0 };
  const clean = state.cleanReadings + 1;
  if (clean < CLEAN_READINGS_TO_GROW) return { linesAtOnce: state.linesAtOnce, cleanReadings: clean, failures: 0 };
  // It has held: try twice as many, and past what a reading is handed, as many as fit.
  const twice = state.linesAtOnce * 2;
  return { linesAtOnce: twice < LINES_PER_READING ? twice : null, cleanReadings: 0, failures: 0 };
}

const NOTHING_CHANGED: ReadingEnd['changes'] = { delete: [], replace: [], update: [], add: [] };

/** What a run of forgetting erases, and what is still waiting after it, for the write that ends it. */
const forgettingEnd = (run: ForgetRun): Pick<ReadingEnd, 'erase' | 'eraseSummaries' | 'forgetting'> => ({
  erase: [...run.chosen.lines],
  eraseSummaries: [...run.chosen.summaries],
  forgetting: run.waiting,
});

const emptyReading = (characterId: string): Reading => ({
  characterId,
  lines: 0,
  more: false,
  added: 0,
  reworded: 0,
  replaced: 0,
  dropped: 0,
  forgotten: 0,
  forgetting: 0,
  setAside: 0,
  ok: false,
});

/**
 * Take a conversation and go on with what is waiting to be forgotten in it,
 * reading nothing new, as far as the allowance goes. Null when it could not
 * be taken (nothing waiting, another device has it, or it is waiting after
 * a failure).
 */
async function forgetWaiting(
  deps: ReadDeps,
  allowance: Allowance,
  characterId: string,
  signal?: AbortSignal,
): Promise<Reading | null> {
  const { store } = deps;
  const now = () => deps.now?.() ?? new Date();
  const claim = await store.claimForgetting(characterId, LEASE_SECONDS);
  if (!claim) return null;
  return endWith(deps, claim, characterId, signal, async (end, character, state) => {
    if (claim.review) {
      return finishStretch({ deps, allowance, claim, character, state, end, signal }, claim.review, '', emptyReading(characterId));
    }
    const run = forgetRun(claim.forgetting);
    await goThrough(
      store,
      counted(deps.chat, allowance),
      { model: deps.model, characterId, characterName: character.name, embed: deps.embed, signal },
      run,
      () => !usedUp(allowance, now),
    );
    const written = await end({ changes: { ...NOTHING_CHANGED, delete: [...run.chosen.memories] }, ...forgettingEnd(run) });
    if (!written) return emptyReading(characterId);
    return {
      ...emptyReading(characterId),
      dropped: written.dropped,
      forgotten: run.finished,
      forgetting: run.waiting.length,
      ok: true,
    };
  });
}

/**
 * The one way a conversation taken under `claim` ends, whatever comes of
 * `work`: `work` ends it itself, with what it came to; when it fails, or is
 * stopped, it is ended here with nothing written. `end` writes what the
 * conversation's readings have found out unless told otherwise, and leaves
 * what is waiting to be forgotten as it was unless given `forgetting`.
 */
async function endWith(
  deps: ReadDeps,
  claim: ClaimedReading,
  characterId: string,
  signal: AbortSignal | undefined,
  work: (
    end: (how?: Partial<ReadingEnd>) => ReturnType<ReadDeps['store']['endReading']>,
    character: { name: string },
    state: ReadingState,
  ) => Promise<Reading>,
): Promise<Reading | null> {
  const { store } = deps;
  const state: ReadingState = { linesAtOnce: claim.linesAtOnce, cleanReadings: claim.cleanReadings, failures: claim.failures };
  const end = (how: Partial<ReadingEnd> = {}) =>
    store.endReading(characterId, claim.lease, {
      sourceIds: [],
      carriedEpisodeId: null,
      read: [],
      setAside: [],
      changes: NOTHING_CHANGED,
      episode: null,
      retrySeconds: 0,
      erase: [],
      eraseSummaries: [],
      ...state,
      ...how,
    });
  try {
    const character = await store.getCharacter(characterId, { includeArchived: true });
    if (!character) {
      await end();
      return null;
    }
    return await work(end, character, state);
  } catch (error) {
    if (isAbort(error) || signal?.aborted) {
      await end().catch(() => null);
      throw abortError();
    }
    // Nothing of it was written or erased, and what was waiting still is, where it was.
    await end({ retrySeconds: FAILED_WAIT_SECONDS }).catch(() => null);
    return emptyReading(characterId);
  }
}

/**
 * Read one stretch of a conversation: take it, ask the model, end it. Null
 * when it could not be taken (nothing unread, another device has it, or it
 * is waiting after a reading that failed).
 */
async function readStretch(
  deps: ReadDeps,
  allowance: Allowance,
  characterId: string,
  signal?: AbortSignal,
): Promise<Reading | null> {
  const { store } = deps;
  const now = () => deps.now?.() ?? new Date();
  const claim = await store.claimReading(characterId, LEASE_SECONDS, LINES_PER_READING);
  if (!claim) return null;
  const claimed = claim.lines;
  return endWith(deps, claim, characterId, signal, async (end, character, state) => {
    const reading: Reading = emptyReading(characterId);
    const [ongoing, profile] = await Promise.all([carriedOn(store, characterId, claimed), store.getProfile()]);
    const chat = counted(deps.chat, allowance);
    const limit = Math.min(state.linesAtOnce ?? LINES_PER_READING, LINES_PER_READING);
    let count = readableLines(claimed, character.name, limit);
    // Gather existing memories once for the full slice (a superset of any halved retry prefix).
    const remembered = await alreadyRemembered(deps, characterId, claimed.slice(0, count));
    let changes: Changes | null = null;
    for (;;) {
      if (usedUp(allowance, now)) {
        // Stopped part of the way down: the size found so far is kept, and the next pass goes on from it.
        await end();
        return reading;
      }
      const lines = claimed.slice(0, count);
      changes = await extract(chat, {
        model: deps.model,
        characterName: character.name,
        remembered,
        lines,
        // The model turns "tomorrow" into a date from this, and late in the
        // evening the date in UTC is already the next day.
        when: clockOf(lines[lines.length - 1]!.createdAt, profile.timezone),
        soFar: ongoing?.summary ?? '',
        signal,
      });
      // An answer that cannot be read says nothing about these lines. Fewer
      // of them make a shorter answer, and show which of them it is that the
      // model does not answer about.
      const fewer = fewerLines(claimed, count);
      if (changes || fewer === count) break;
      count = fewer;
      state.linesAtOnce = fewer;
      state.cleanReadings = 0;
    }
    const lines = claimed.slice(0, count);
    const ids = lines.map((line) => line.id);
    const evidence = { sourceIds: ids, carriedEpisodeId: ongoing?.id ?? null };
    reading.more = claimed.length > count;
    if (!changes) {
      // Not even the smallest part could be read.
      const wait = UNREADABLE_WAITS_SECONDS[state.failures];
      if (wait !== undefined) {
        await end({ ...evidence, failures: state.failures + 1, retrySeconds: wait });
        return reading;
      }
      // Every try is used: set it aside, and go on after it. That it could
      // not be read says nothing about how many of the others can be.
      const aside = await end({ ...evidence, setAside: ids, linesAtOnce: null, cleanReadings: 0, failures: 0 });
      return aside ? { ...reading, setAside: ids.length, ok: true } : reading;
    }
    const { summary, forget: topics, ...candidates } = changes;
    const review: ReadingReview = {
      ...evidence,
      startedAt: lines[0]!.createdAt.toISOString(),
      endedAt: lines[lines.length - 1]!.createdAt.toISOString(),
      changes: candidates,
      topics,
      next: 0,
      rejected: [],
    };
    return finishStretch({ deps, allowance, claim, character, state, end, signal }, review, summary, reading);
  });
}

interface ReadingAttempt {
  deps: ReadDeps;
  allowance: Allowance;
  claim: ClaimedReading;
  character: { name: string };
  state: ReadingState;
  end: (how: Partial<ReadingEnd>) => ReturnType<Store['endReading']>;
  signal?: AbortSignal;
}

/** Both a fresh extraction and a paused one finish through this same transaction. */
async function finishStretch(
  { deps, allowance, claim, character, state, end, signal }: ReadingAttempt,
  review: ReadingReview,
  summary: string,
  reading: Reading,
): Promise<Reading> {
  const { characterId } = reading;
  const { sourceIds, carriedEpisodeId, changes } = review;
  const run = forgetRun(claim.forgetting);
  askToForget(run, review.topics);
  // A summary could reintroduce what was forgotten. Never even stage it.
  if (run.waiting.length) summary = '';
  const chat = counted(deps.chat, allowance);
  const options = { model: deps.model, characterId, characterName: character.name, embed: deps.embed, signal };
  const now = deps.now ?? (() => new Date());
  const mayAsk = () => !usedUp(allowance, now);
  if (!(await screenProposals(chat, options, review, run.waiting, mayAsk))) {
    // Preserve previously validated searches exactly as found. No new topic
    // can consume a source until its safe proposals are ready to commit.
    const saved = await end({ sourceIds, carriedEpisodeId, review });
    return { ...reading, ok: Boolean(saved), more: true };
  }
  await goThrough(deps.store, chat, options, run, mayAsk, sourceIds);
  const rejected = new Set(review.rejected);
  const replaceStart = changes.add.length;
  const updateStart = replaceStart + changes.replace.length;
  const update = changes.update.filter((_, i) => !rejected.has(updateStart + i));
  // The approved edit overwrites the old wording in place. A replacement
  // gets a new row, so the store can still erase its outdated predecessor.
  for (const item of update) run.chosen.memories.delete(item.memoryId);
  const written = await end({
    sourceIds, carriedEpisodeId, read: sourceIds,
    ...forgettingEnd(run),
    changes: {
      delete: [...new Set([...changes.delete, ...run.chosen.memories])],
      add: changes.add.filter((_, i) => !rejected.has(i)),
      replace: changes.replace.filter((_, i) => !rejected.has(replaceStart + i)),
      update,
    },
    episode: carriedEpisodeId || summary ? {
      extend: carriedEpisodeId, summary, startedAt: new Date(review.startedAt), endedAt: new Date(review.endedAt),
    } : null,
    ...afterClean(state),
  });
  if (!written) return reading;
  const { added, reworded, replaced, dropped } = written;
  return {
    ...reading, added, reworded, replaced, dropped, lines: sourceIds.length,
    forgotten: run.finished, forgetting: run.waiting.length, ok: true,
  };
}

/**
 * Read every conversation of theirs that is due, as far as one pass's
 * allowance goes. Returns what each reading did, in counts only: what was
 * said and kept is never in it.
 */
export async function readDueConversations(
  deps: ReadDeps,
  options: { minLines?: number; quietSeconds?: number; requests?: number; signal?: AbortSignal } = {},
): Promise<Reading[]> {
  const now = () => deps.now?.() ?? new Date();
  const allowance = allowanceFrom(now(), options.requests);
  const readings: Reading[] = [];
  // Resume private proposal reviews first, then previously validated searches.
  for (const characterId of await deps.store.forgettingDue(LEASE_SECONDS)) {
    if (options.signal?.aborted) throw abortError();
    if (usedUp(allowance, now)) break;
    const going = await forgetWaiting(deps, allowance, characterId, options.signal);
    if (going) readings.push(going);
  }
  const due = await deps.store.readingsDue(
    options.minLines ?? READ_AFTER_LINES,
    options.quietSeconds ?? READ_AFTER_QUIET_SECONDS,
    LEASE_SECONDS,
  );
  pass: for (const conversation of due) {
    // A conversation longer than one reading is read in parts, one after another.
    for (;;) {
      if (options.signal?.aborted) throw abortError();
      if (usedUp(allowance, now)) break pass;
      const reading = await readStretch(deps, allowance, conversation.characterId, options.signal);
      if (reading) readings.push(reading);
      if (!reading?.ok || !reading.more) break;
    }
  }
  // New memories are written without their embeddings: this is where they get them.
  if (readings.length) await embedPending(deps).catch(() => 0);
  // The loop above follows unread lines only. A pending search also means
  // more work for the caller, but must not start another extraction here.
  for (const reading of readings) reading.more ||= reading.forgetting > 0;
  return readings;
}

/** Give embeddings to memories of theirs that have none. Returns how many were saved. */
export async function embedPending(deps: Pick<ReadDeps, 'store' | 'embed'>): Promise<number> {
  if (!deps.embed) return 0;
  const memories = await deps.store.memoriesWithoutEmbedding(EMBEDDINGS_PER_PASS);
  if (!memories.length) return 0;
  // Snapshot id + opaque contentRevision before awaiting embed so in-flight edits cannot be overwritten.
  const pending = memories.map((memory) => ({
    id: memory.id,
    content: memory.content,
    contentRevision: memory.contentRevision ?? 0,
  }));
  const vectors = await deps.embed(pending.map((item) => item.content));
  const ready: { id: string; embedding: number[]; contentRevision: number }[] = [];
  for (const [index, item] of pending.entries()) {
    const vector = vectors[index];
    if (vector) ready.push({ id: item.id, embedding: vector, contentRevision: item.contentRevision });
  }
  return deps.store.setEmbeddings(ready);
}
