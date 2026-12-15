/**
 * Forgetting something for real: the memories of it, the summaries that tell
 * it, and the lines where it was said. Port of v3/app/memory/forget.py.
 *
 * A request to forget is gone through a page at a time, and kept with the
 * conversation until all of it has been (`Forgetting`, in
 * memory_readings.forgetting):
 *
 *   - A page is what could hold the thing and has not been looked at:
 *     notes still waiting for a vector, memories and summaries that share
 *     a word with it, the twenty memories nearest it in meaning,
 *     and the lines that share a word with it,
 *     newest first, each with the lines said either side. The model picks
 *     which of it actually gives the thing away. Only what it picks from
 *     what it was shown can be chosen, so a wrong answer reaches nothing
 *     else.
 *   - Where it has got to is three things: the memories and the summaries
 *     looked at and left (not shown again), how many of the nearest
 *     memories are still to show, and the place of the oldest line looked
 *     at. Lines are gone through in the order they were said, which erasing
 *     some of them does not change, so that one place is enough.
 *   - It ends when a page has nothing on it: everything that matches has
 *     been looked at. There is no number of pages after which it is called
 *     done. What bounds one go at it is the pass's allowance (allowance.ts):
 *     when that is used up the request stays waiting, with where it got to,
 *     and the next pass, on any device, goes on from there (read.ts).
 *   - A long line is shown by the parts of it that hold the words (the
 *     store finds them: `matchingLines`), not by its first characters.
 *
 * Going through only reads. Erasing is one write (`store.endReading`), by
 * whoever holds the conversation: everything picked goes together, with
 * what is still waiting, or none of it does and the request is where it
 * was. That write is refused when the conversation was taken by someone
 * else, and when its memories have changed since it was taken (the person
 * put one right, or deleted one): what was picked was picked with the old
 * ones in front of the model.
 *
 * A reading goes through what is waiting as part of its own write (read.ts).
 * `forget`, for the Memories screen, takes the conversation first
 * (`store.holdReading`), goes through as much as one pass may, erases what
 * that found, and leaves the rest waiting for the passes after it. A
 * conversation that loses a line loses its summary too.
 *
 * What it does not do: past MAX_KEPT memories, or summaries, looked at and
 * left for one request, no more of that kind are looked at for it. This
 * covers every current and historical memory a character can hold.
 */
import { MAX_ERASURE_MEMORIES } from '../limits.ts';
import type { Store } from '../store/store.ts';
import type { Episode, Forgetting, MatchingLine, Memory, Message, ReadingReview } from '../types.ts';
import { ask, type Chat } from '../worker/ask.ts';
import { allowanceFrom, counted, usedUp } from './allowance.ts';
import type { Embed } from './embeddings.ts';
import { firstJsonObject } from './extract.ts';

export const FORGET_TIMEOUT_MS = 45_000;
/** What one page shows the model. */
export const MEMORIES_PER_PAGE = 15;
export const MATCHING_LINES_PER_PAGE = 15;
export const EPISODES_PER_PAGE = 8;
export const LINES_EITHER_SIDE = 1;
/**
 * How many memories the one search by meaning is asked for. The search
 * ranks what shares words and its twenty nearest in meaning together, so the
 * best forty of that hold all twenty, however many share a word.
 */
export const NEAREST_REACH = 40;
/** The most memories, and the most summaries, one request looks at and leaves. */
export const MAX_KEPT = 600;
export const MAX_WHAT_CHARS = 400;
/** A line up to this long is shown whole. */
export const MAX_LINE_CHARS = 400;
/** The most that is shown of the parts of a longer one. */
const MAX_PASSAGE_CHARS = 1200;

const instructions = (name: string): string => `\
A person asked ${name}, an AI companion, to forget something. You are given what to forget, \
then notes ${name} keeps about them, summaries of their past conversations, and lines from \
those conversations, each with a label. A long line is given as the parts of it that could \
matter, with … where the rest was left out.

Pick every note, summary and line that says the thing to forget, repeats it, or would give it \
away to someone reading it. That includes the request to forget it, when the request itself \
names it, and a reply that repeats it back. Pick nothing else: everything else they have \
shared stays.

Answer with JSON only, in this shape: {"erase": ["m1", "s2", "l4"]}
An empty list is the right answer when nothing here gives it away.`;

/** A page could not be asked about, or what was picked could not be erased. Try again. */
export class ForgetFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForgetFailed';
  }
}

/** What forgetting erased, in counts. */
export interface Forgotten {
  memories: number;
  lines: number;
  /** Summaries picked for what they said (not those that went with a line). */
  summaries: number;
  /**
   * Not all of it has been gone through yet. What was found so far is
   * erased; the request is waiting with the conversation, and is gone on
   * with whenever conversations are read.
   */
  more: boolean;
}

/** A line as the model is shown it. */
export interface ShownLine {
  line: Message;
  /** The parts of a long line that hold the words. */
  passage: string | null;
}

/** One page: what the model is shown to pick from. */
export interface Page {
  memories: Pick<Memory, 'id' | 'content'>[];
  episodes: Episode[];
  lines: ShownLine[];
}

const oneLine = (text: string): string => text.split(/\s+/u).filter(Boolean).join(' ');
const sameThing = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The labels the model picked, of those it was shown. Null when it gave no usable answer. */
export function parseErase(answer: string, labels: ReadonlySet<string>): Set<string> | null {
  const data = firstJsonObject(answer);
  if (!data || !Array.isArray(data.erase)) return null;
  return new Set(data.erase.filter((label): label is string => typeof label === 'string' && labels.has(label)));
}

/** A line as it is shown: whole when it is short, and by the parts that hold the words when it is not. */
function said({ line, passage }: ShownLine): string {
  const whole = oneLine(line.content);
  if (whole.length <= MAX_LINE_CHARS) return whole;
  // A long line beside a match, with no words of its own found in it: how it starts.
  if (!passage) return `${whole.slice(0, MAX_LINE_CHARS)} …`;
  return `… ${oneLine(passage).slice(0, MAX_PASSAGE_CHARS)} …`;
}

/** What the model is shown to pick from, and the labels it may answer with. */
export function forgetRequest(characterName: string, what: string, page: Page) {
  const notes = new Map(page.memories.map((memory, i) => [`m${i + 1}`, memory]));
  const talks = new Map(page.episodes.map((episode, i) => [`s${i + 1}`, episode]));
  const lines = new Map(page.lines.map((line, i) => [`l${i + 1}`, line]));
  const listed = <T>(map: Map<string, T>, show: (label: string, item: T) => string): string[] =>
    map.size ? [...map].map(([label, item]) => show(label, item)) : ['(none)'];
  const shown = [
    `To forget: ${what}`,
    '',
    'Notes:',
    ...listed(notes, (label, memory) => `${label}: ${memory.content}`),
    '',
    'Summaries:',
    ...listed(talks, (label, episode) => `${label}: ${episode.summary}`),
    '',
    'Lines:',
    ...listed(lines, (label, line) => `${label} ${line.line.role === 'user' ? 'Them' : characterName}: ${said(line)}`),
  ];
  return {
    notes,
    talks,
    lines,
    messages: [
      { role: 'system' as const, content: instructions(characterName) },
      { role: 'user' as const, content: `${shown.join('\n')}\n\nAnswer with the JSON only.` },
    ],
  };
}

/** The ids the model picked from one page. */
async function pick(
  chat: Chat,
  model: string,
  characterName: string,
  what: string,
  page: Page,
  signal?: AbortSignal,
): Promise<Set<string>> {
  const request = forgetRequest(characterName, what, page);
  let text: string;
  try {
    ({ text } = await ask(
      chat,
      { model, messages: request.messages, feature: 'memory', maxTokens: 400 },
      FORGET_TIMEOUT_MS,
      signal,
    ));
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new ForgetFailed('the model request failed');
  }
  const labels = parseErase(text, new Set([...request.notes.keys(), ...request.talks.keys(), ...request.lines.keys()]));
  if (!labels) throw new ForgetFailed("the model's answer could not be read");
  const picked = new Set<string>();
  for (const [label, memory] of request.notes) if (labels.has(label)) picked.add(memory.id);
  for (const [label, episode] of request.talks) if (labels.has(label)) picked.add(episode.id);
  for (const [label, shown] of request.lines) if (labels.has(label)) picked.add(shown.line.id);
  return picked;
}

export interface ForgetOptions {
  model: string;
  characterId: string;
  characterName: string;
  embed?: Embed | null;
  signal?: AbortSignal;
}

/**
 * One go at what a conversation has waiting to be forgotten: the requests,
 * each with where it has got to, and what has been picked to erase so far.
 * Changed as pages are gone through, so that whoever holds it has all of
 * that to write however the going-through ended.
 */
export interface ForgetRun {
  waiting: Forgetting[];
  chosen: { memories: Set<string>; summaries: Set<string>; lines: Set<string> };
  /** Requests gone through to their end. */
  finished: number;
}

export const forgetRun = (waiting: readonly Forgetting[] = []): ForgetRun => ({
  waiting: waiting.map((item) => ({
    ...item,
    kept: { memories: [...item.kept.memories], summaries: [...item.kept.summaries] },
  })),
  chosen: { memories: new Set(), summaries: new Set(), lines: new Set() },
  finished: 0,
});

/** New instructions search current data. Keep the original queue position
 * so rebuilding a staged review visits the same topics in the same order.
 * Automatic continuation uses forgetRun alone and keeps all its cursors. */
export function askToForget(run: ForgetRun, things: readonly string[]): void {
  const seen = new Set<string>();
  for (const thing of things) {
    const what = oneLine(thing).slice(0, MAX_WHAT_CHARS);
    const key = what.toLowerCase();
    if (!what || seen.has(key)) continue;
    seen.add(key);
    const fresh: Forgetting = { what, kept: { memories: [], summaries: [] }, nearest: null, before: null };
    const index = run.waiting.findIndex((item) => sameThing(item.what, what));
    if (index < 0) run.waiting.push(fresh);
    else run.waiting[index] = fresh;
  }
}

/** The lines of a page: each match with the lines either side, every line once, in the order they were said. */
function shownLines(matches: readonly MatchingLine[]): ShownLine[] {
  const passages = new Map(matches.map((match) => [match.line.id, match.passage]));
  const lines = new Map<string, ShownLine>();
  // Oldest match first: each brings the lines around it, which follow on from the ones before.
  for (const match of [...matches].sort((a, b) => a.place - b.place)) {
    for (const line of match.around) {
      if (!lines.has(line.id)) lines.set(line.id, { line, passage: passages.get(line.id) ?? null });
    }
  }
  return [...lines.values()];
}

/**
 * Screen a stable page of proposals at a time, before searching history.
 * Only indices cross the pause boundary. These labels never enter a query
 * for stored UUIDs, even when a proposal rewords an existing memory.
 */
export async function screenProposals(
  chat: Chat,
  options: ForgetOptions,
  review: ReadingReview,
  topics: readonly Forgetting[],
  mayAsk: () => boolean,
): Promise<boolean> {
  const { add, replace, update } = review.changes;
  const proposals = [...add, ...replace, ...update];
  const pages = Math.ceil(proposals.length / MEMORIES_PER_PAGE);
  if (review.next > 0 && review.next >= topics.length * pages) {
    throw new ForgetFailed('invalid proposal review position');
  }
  const rejected = new Set(review.rejected);
  while (review.next < topics.length * pages) {
    const topic = topics[Math.floor(review.next / pages)]!;
    const start = (review.next % pages) * MEMORIES_PER_PAGE;
    const memories: Page['memories'] = [];
    for (let i = start; i < Math.min(start + MEMORIES_PER_PAGE, proposals.length); i++) {
      if (rejected.has(i)) continue;
      memories.push({ id: String(i), content: proposals[i]!.content });
    }
    if (memories.length) {
      if (!mayAsk()) return false;
      const page = { memories, episodes: [], lines: [] };
      const picked = await pick(chat, options.model, options.characterName, topic.what, page, options.signal);
      for (const id of picked) rejected.add(Number(id));
      review.rejected = [...rejected];
    }
    review.next++;
  }
  return true;
}

/** One topic's stored history, newest matching lines first. */
async function goThroughOne(
  store: Store,
  chat: Chat,
  options: ForgetOptions,
  request: Forgetting,
  chosen: ForgetRun['chosen'],
  mayAsk: () => boolean,
  accepted: ReadonlySet<string> | null,
  unindexed: () => Promise<Memory[]>,
): Promise<boolean> {
  const { characterId } = options;
  const { what, kept } = request;
  // Read missing vectors before ranking. Indexing can finish without a
  // revision change, so the opposite order could miss a note in both reads.
  let rank = request.nearest !== 0 && kept.memories.length < MAX_KEPT ? options.embed : null;
  let candidates: Memory[] = [];
  if (rank) {
    const skip = new Set([...kept.memories, ...chosen.memories]);
    candidates = (await unindexed()).filter((note) => !skip.has(note.id)).slice(0, MAX_KEPT - kept.memories.length);
  }
  let semanticPending = false;
  for (;;) {
    if (rank && !candidates.length) {
      let embedding: number[] | undefined;
      try {
        [embedding] = await rank([what]);
      } catch {
        // Continue by keyword and leave the semantic search open for a healthy pass.
      }
      rank = null;
      if (!embedding) semanticPending = true;
      else {
        candidates = await store.searchMemories(characterId, what, {
          embedding,
          limit: NEAREST_REACH,
          which: 'all',
          exclude: [...kept.memories, ...chosen.memories],
        });
        request.nearest = candidates.length;
      }
    }
    // What used to be true as well: history gives a thing away just as well.
    const [memories, episodes, matches] = await Promise.all([
      candidates.length
        ? Promise.resolve(candidates.slice(0, MEMORIES_PER_PAGE))
        : kept.memories.length < MAX_KEPT
          ? store.searchMemories(characterId, what, {
              limit: MEMORIES_PER_PAGE,
              which: 'all',
              exclude: [...kept.memories, ...chosen.memories],
            })
          : Promise.resolve([]),
      kept.summaries.length < MAX_KEPT
        ? store.searchEpisodes(characterId, what, EPISODES_PER_PAGE, [...kept.summaries, ...chosen.summaries])
        : Promise.resolve([]),
      // A line already picked is not a match again. It may be shown again
      // beside one, so the model reads each match with what was said around it.
      request.before === 0
        ? Promise.resolve([])
        : store.matchingLines(characterId, what, {
            before: request.before,
            limit: MATCHING_LINES_PER_PAGE,
            around: LINES_EITHER_SIDE,
            whole: MAX_LINE_CHARS,
            exclude: [...chosen.lines],
          }),
    ]);
    // Never offer an unprocessed instruction as a deletable match or as
    // context for one. Keep the page cursor until extraction has caught up.
    // Notes and summaries can still make progress independently of the page.
    const blocked = accepted !== null && matches.some((match) => match.unreadIds.some((id) => !accepted.has(id)));
    if (!memories.length && !episodes.length && (blocked || !matches.length)) return !blocked && !semanticPending;
    if (!mayAsk()) return false;
    const page: Page = { memories, episodes, lines: blocked ? [] : shownLines(matches) };
    const picked = await pick(chat, options.model, options.characterName, what, page, options.signal);
    for (const memory of memories) {
      if (picked.has(memory.id)) chosen.memories.add(memory.id);
      else kept.memories.push(memory.id);
    }
    if (candidates.length) {
      candidates = candidates.slice(memories.length);
      // The first pages hold unindexed notes. Only ranked pages advance
      // nearest, so indexing between passes cannot close the search early.
      if (!rank) request.nearest = candidates.length;
    }
    for (const episode of episodes) {
      if (picked.has(episode.id)) chosen.summaries.add(episode.id);
      else kept.summaries.push(episode.id);
    }
    for (const { line } of page.lines) if (picked.has(line.id)) chosen.lines.add(line.id);
    // The lines go on from the oldest match shown. With none, there are no more.
    if (!blocked) request.before = matches.length ? Math.min(...matches.map((match) => match.place)) : 0;
  }
}

/**
 * Go through what is waiting, the request asked for first before the next,
 * for as long as `mayAsk` allows. Reads only: nothing is erased here. `run`
 * is changed as it goes: what was picked, which requests are finished (they
 * leave `waiting`) and where the others have got to. Throws ForgetFailed
 * when a page cannot be asked about; `run` then holds everything up to that
 * page, and the request is still waiting, at it.
 */
export async function goThrough(
  store: Store,
  chat: Chat,
  options: ForgetOptions,
  run: ForgetRun,
  mayAsk: () => boolean,
  /** Only a direct erasure from the Memories screen takes precedence over unread lines. */
  sourceIds: readonly string[] | null = [],
): Promise<void> {
  const accepted = sourceIds === null ? null : new Set(sourceIds);
  // One bounded snapshot per lease. Each topic applies its own exclusions.
  let missing: Promise<Memory[]> | undefined;
  const unindexed = () => {
    missing ??= store.memoriesWithoutEmbedding(MAX_ERASURE_MEMORIES, { erasureFor: options.characterId });
    return missing;
  };
  while (run.waiting.length) {
    if (!(await goThroughOne(store, chat, options, run.waiting[0]!, run.chosen, mayAsk, accepted, unindexed))) return;
    run.waiting.shift();
    run.finished += 1;
  }
}

export interface ForgetAlso {
  /**
   * Memories to erase in the same write whatever is picked: the one whose
   * forgetting this is, on the Memories screen.
   */
  memories?: readonly string[];
}

/**
 * Remove what one character holds of `what`, from the Memories screen: take
 * the conversation, go through as much of it as one pass may, and erase
 * everything that picked in one write. When that was not all of it (`more`),
 * the request is left waiting with the conversation in the same write, and
 * the passes that read conversations go on with it.
 *
 * Throws ForgetFailed, with nothing removed and nothing left waiting, when
 * a page could not be asked about, when another device took the
 * conversation before the write, and when its memories were changed while
 * this was going through them.
 */
export async function forget(
  store: Store,
  chat: Chat,
  options: ForgetOptions & ForgetAlso & { what: string; now?: () => Date },
): Promise<Forgotten> {
  const nothing: Forgotten = { memories: 0, lines: 0, summaries: 0, more: false };
  const also = options.memories ?? [];
  const run = forgetRun();
  askToForget(run, [options.what]);
  const what = run.waiting[0]?.what;
  if (!what && !also.length) return nothing;
  const held = await store.holdReading(options.characterId);
  if (!held) return nothing;
  const { lease, forgetting, ...asFound } = held;
  // Work only on the selected topic. Replace its old place with whatever
  // remains of this search, leaving every unrelated cursor where it was.
  const remaining = () => {
    const index = what ? forgetting.findIndex((item) => sameThing(item.what, what)) : -1;
    const waiting = [...forgetting];
    if (index < 0) waiting.push(...run.waiting);
    else waiting.splice(index, 1, ...run.waiting);
    return waiting;
  };
  // The one write. Given back as it was found when nothing is to be erased.
  const end = (erase: boolean) =>
    store.endReading(options.characterId, lease, {
      sourceIds: [],
      carriedEpisodeId: null,
      read: [],
      setAside: [],
      changes: {
        delete: erase ? [...new Set([...also, ...run.chosen.memories])] : [],
        replace: [],
        update: [],
        add: [],
      },
      episode: null,
      erase: erase ? [...run.chosen.lines] : [],
      eraseSummaries: erase ? [...run.chosen.summaries] : [],
      ...asFound,
      ...(erase ? { forgetting: remaining() } : {}),
    });
  const now = options.now ?? (() => new Date());
  const allowance = allowanceFrom(now());
  try {
    await goThrough(store, counted(chat, allowance), options, run, () => !usedUp(allowance, now), null);
  } catch (error) {
    await end(false).catch(() => null);
    throw error;
  }
  const written = await end(true);
  if (!written) {
    throw new ForgetFailed(
      'the conversation was taken by another device, or its memories were changed, before anything was erased',
    );
  }
  return {
    memories: written.dropped,
    lines: written.erasedLines,
    summaries: written.erasedSummaries,
    more: run.waiting.length > 0,
  };
}
