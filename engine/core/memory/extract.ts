/**
 * Read a stretch of conversation for things worth remembering. Port of
 * v3/app/memory/extract.py.
 *
 * The model is shown what is already remembered and the new lines, and
 * answers with what to add, sharpen, replace or drop. Replacing matters as
 * much as adding: "moved to Denver" should take the place of "lives in
 * Austin", not sit beside it. The old memory is then kept as what used to be
 * true. The same answer carries a few sentences on what the conversation was
 * about, for her to pick it up from next time (an episode).
 *
 * Everything the model returns is checked here before it is stored: its
 * answer is a suggestion, not a command.
 */
import { DEFAULT_IMPORTANCE, MAX_EPISODE_CHARS, MAX_MEMORY_CHARS, MEMORY_CATEGORIES } from '../limits.ts';
import { longDay, type LocalTime, pyRound } from '../time.ts';
import type { Memory, MemoryCategory, MemoryDraft, Message, RewordedMemory } from '../types.ts';
import { ask, type Chat } from '../worker/ask.ts';

export const EXTRACT_TIMEOUT_MS = 60_000;
/** One reading may add this many memories. More is a model listing everything. */
export const MAX_ADDED_PER_READING = 8;
/** How much conversation one reading is shown. Longer stretches keep their end. */
export const MAX_TRANSCRIPT_CHARS = 12_000;
/**
 * How many things one reading may ask to have forgotten, and how long each
 * may be. An answer that names more is not cut down to this many (the rest
 * would be marked read and never forgotten): it is no answer, and the lines
 * are read again in smaller parts, which name fewer each.
 */
export const MAX_FORGOTTEN_PER_READING = 6;
export const MAX_FORGET_CHARS = 200;

const instructions = (name: string, date: string): string => `\
You keep the long-term memory of ${name}, an AI companion, about one person. You are given what \
${name} already remembers and a new stretch of their conversation. Decide what is worth \
remembering for conversations weeks from now.

Worth keeping: lasting facts about the person (their name, work, where they live, the people \
and pets in their life), what they like and dislike, plans and coming events, things that \
happened to them that a friend would ask about later (a loss, an accident, a falling-out, good \
news), what they are going through, routines, running jokes, and anything they asked ${name} to \
remember.
Not worth keeping: small talk, things that only mattered in the moment, what ${name} said about \
itself, your own guesses, and anything already remembered.

Go by what the person said, not by how ${name} took it: ${name} can misunderstand them. When they \
say something happened but not clearly how it turned out, still keep it, saying what they said \
and what is not known (for example: They said their car was broken into on 3 March 2026, and \
did not say what was taken.). Do not leave it out, and do not keep only the plain fact behind \
it (that they have a car).

Write each memory as one short sentence that makes sense on its own, about "they" (for example: \
Their sister June lives in Ohio.). The conversation took place on ${date}. Give dates in full: \
write the date itself, never "today", "tomorrow", "on Saturday" or "this morning".

Answer with JSON only, in this shape:
{"add": [{"content": "...", "category": "fact", "importance": 3, "date": "2026-03-09"}], \
"update": [{"id": "m2", "content": "..."}], \
"replace": [{"id": "m3", "content": "...", "date": "2026-03-09"}], \
"delete": ["m5"], "forget": [], "summary": "..."}

category is one of: ${MEMORY_CATEGORIES.join(', ')}.
importance runs from 1 (nice to know) to 5 (it would hurt to forget).
"date" is only for a memory about one particular day, past or coming (an appointment, a trip, \
a deadline, the day something happened): that day, as YYYY-MM-DD. It can go on an "update" or \
a "replace" as well. Leave it out for everything else, and for birthdays and other days that \
come round every year.
Use "replace" when what was true has changed (they moved, changed jobs, a plan moved to \
another day, something ended, someone died): write the memory as things are now, in one \
sentence that says what happened and when, and do not add it a second time as a new memory. \
The old one is kept as what used to be true.
Use "update" to sharpen a memory that is still true (a name learned, a detail added).
Use "delete" when a memory was wrong all along, or they asked for it to be forgotten.
When they ask for something to be forgotten, also name it under "forget" in a few words, with \
any name they used (for example: "their crush on Callum at work"). The conversations it came \
up in are then cleaned of it as well. Never add a memory of something they asked to have \
forgotten, or of the fact that they asked.
Most conversations add little or nothing. Empty lists are a good answer.

"summary" is two or three short sentences for ${name} to pick the conversation up from next \
time: what they talked about, how the person seemed, and anything left open or about to \
happen. Write it about "they", with dates in full. When you are given a summary of the \
conversation so far, give one summary of all of it, old and new. Leave it empty when nothing \
was said worth picking up, and keep out of it anything they asked to have forgotten.`;

/** What one reading of a conversation does to her memory. */
export interface Changes {
  add: MemoryDraft[];
  /** Still true, said better. */
  update: RewordedMemory[];
  /** No longer true: what is true now, to take its place. */
  replace: RewordedMemory[];
  delete: string[];
  /** Things the person asked to have forgotten, each named in a few words. */
  forget: string[];
  /** What the conversation was about. '' for one with nothing to pick up. */
  summary: string;
}

export const NO_CHANGES: Changes = Object.freeze({
  add: [],
  update: [],
  replace: [],
  delete: [],
  forget: [],
  summary: '',
}) as Changes;

export function changesSomething(changes: Changes): boolean {
  return Boolean(
    changes.add.length ||
      changes.update.length ||
      changes.replace.length ||
      changes.delete.length ||
      changes.forget.length ||
      changes.summary,
  );
}

const oneLine = (text: string): string => text.split(/\s+/u).filter(Boolean).join(' ');

/** One line as the model reads it; '' for a line with nothing in it. */
function rendered(line: Message, characterName: string): string {
  const said = line.content.trim();
  return said ? `${line.role === 'user' ? 'Them' : characterName}: ${said}` : '';
}

/**
 * How many of these lines, from the first, one reading can show the model:
 * as many as fit, and no more than `atMost` (what the conversation's readings
 * have settled on: read.ts). The reader takes that many and leaves the rest
 * for the next reading, so no line is ever marked read without having been
 * shown. Never none: a line too long for a reading by itself is taken alone,
 * and shown cut (`transcript`).
 */
export function readableLines(lines: readonly Message[], characterName: string, atMost = Infinity): number {
  let budget = MAX_TRANSCRIPT_CHARS;
  let count = 0;
  for (const line of lines) {
    if (count >= atMost) break;
    budget -= rendered(line, characterName).length;
    if (budget < 0) break;
    count += 1;
  }
  return partEnd(lines, Math.max(count, Math.min(1, lines.length)));
}

/**
 * Where a part of at most `count` lines ends when more is left for the next
 * reading. It stops between a line of hers and a line of theirs where it
 * can, so something they said is read with all she said back (her answer,
 * and anything she went on to tell them, such as news from their computer),
 * and the next reading begins with a line of theirs: one that held only
 * lines of hers would have nothing of theirs to remember, and be passed over
 * without the model seeing them.
 */
function partEnd(lines: readonly Message[], count: number): number {
  if (count >= lines.length) return count;
  for (let end = count; end > 0; end -= 1) {
    if (lines[end - 1]!.role !== 'assistant' || lines[end]!.role !== 'user') continue;
    // Cut there only if something of theirs comes before it: a part of her lines alone has nothing to remember.
    return lines.slice(0, end).some((line) => line.role === 'user') ? end : count;
  }
  return count;
}

/**
 * A shorter part than `count` lines, about half of it, for a reading whose
 * answer could not be read (`extract`): a shorter stretch has a shorter
 * answer. The same count when there is none shorter.
 */
export function fewerLines(lines: readonly Message[], count: number): number {
  return count > 1 ? partEnd(lines, Math.ceil(count / 2)) : count;
}

/**
 * The conversation as the model reads it. Given more than fits it keeps the
 * end (the reader never gives it more: see `readableLines`), and a last line
 * too long by itself is cut to its beginning.
 */
export function transcript(lines: readonly Message[], characterName: string): string {
  const all = lines.map((line) => rendered(line, characterName)).filter(Boolean);
  const kept: string[] = [];
  let budget = MAX_TRANSCRIPT_CHARS;
  for (let i = all.length - 1; i >= 0; i -= 1) {
    budget -= all[i]!.length;
    if (budget < 0) break;
    kept.push(all[i]!);
  }
  if (!kept.length && all.length) return all[all.length - 1]!.slice(0, MAX_TRANSCRIPT_CHARS);
  return kept.reverse().join('\n');
}

function importanceOf(value: unknown): number | null {
  // A boolean is not an importance.
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(5, Math.max(1, pyRound(value)));
}

function sentence(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = oneLine(value);
  return text ? text.slice(0, MAX_MEMORY_CHARS) : null;
}

/** A day given as YYYY-MM-DD, if it is one a memory could be about. */
export function dayOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  // A year far from now is a model's slip, not a plan.
  return year >= 1900 && year <= 2200 ? text : null;
}

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * What the answer says to forget, each thing once. Left out (or null, or an
 * empty list), nothing. One thing given bare (`"forget": "Callum"`) is that
 * one thing. Null when it cannot be carried out as it stands: it is neither
 * of those, an item of it is not text or names nothing, or it names more
 * than MAX_FORGOTTEN_PER_READING.
 */
function forgetList(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  const items: unknown = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(items)) return null;
  const named: string[] = [];
  for (const item of items) {
    const what = typeof item === 'string' ? oneLine(item).slice(0, MAX_FORGET_CHARS) : '';
    if (!what) return null;
    if (!named.includes(what)) named.push(what);
  }
  return named.length > MAX_FORGOTTEN_PER_READING ? null : named;
}
/** What an answer is made of (`instructions`). */
const ANSWER_KEYS: readonly string[] = ['add', 'update', 'replace', 'delete', 'forget', 'summary'];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The text as a JSON object, or null. */
function objectIn(text: string | null): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const data: unknown = JSON.parse(text);
    return isRecord(data) ? data : null;
  } catch {
    return null;
  }
}

/** From the first `{` to the `}` that closes it, or null when it is never closed. */
function firstObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let quoted = false;
  for (let at = start; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) {
      if (char === '\\') at += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, at + 1);
    }
  }
  return null;
}

/** First balanced JSON object in `text` (ignoring braces inside quotes or trailing prose), or null. */
export function firstJsonObject(text: string): Record<string, unknown> | null {
  return objectIn(firstObject(text));
}

/**
 * The model's answer as checked changes. `labels` maps "m1" to a real memory
 * id. Anything malformed in it is dropped rather than guessed at.
 *
 * Null when it is not an answer at all: no JSON object in it (it wrote
 * something else, or nothing), one that stops before its end (cut off at
 * the length it may write), or an object about something else, with none of
 * what was asked for in it (`{"error": "..."}`, a refusal as JSON). That is
 * not "nothing to remember": the lines it was shown have not been read. An
 * empty object is an answer: nothing to remember.
 *
 * What to forget is held to more than the rest, and is the one part that
 * makes an answer unreadable by its shape. A memory to add that makes no
 * sense is dropped and the others kept: the worst of that is something not
 * remembered. Something to forget that cannot be read (`"forget": 7`,
 * `"forget": ["Callum", {}]`, `"forget": [""]`), or more things to forget
 * than one reading carries out, cannot be dropped the same way: the lines
 * would be marked read, the request with them, and nothing forgotten. So
 * the answer is null, and the request is read again.
 */
export function parseChanges(answer: string, labels: ReadonlyMap<string, string>): Changes | null {
  const data = objectIn(firstObject(answer));
  if (!data) return null;
  const said = Object.keys(data);
  if (said.length && !said.some((key) => ANSWER_KEYS.includes(key))) return null;
  const forget = forgetList(data.forget);
  if (!forget) return null;

  const add: MemoryDraft[] = [];
  for (const item of listOf(data.add)) {
    const content = isRecord(item) ? sentence(item.content) : null;
    if (!content || !isRecord(item)) continue;
    const category = item.category;
    add.push({
      content,
      category: MEMORY_CATEGORIES.includes(category as MemoryCategory) ? (category as MemoryCategory) : 'fact',
      importance: importanceOf(item.importance) ?? DEFAULT_IMPORTANCE,
      eventDate: dayOf(item.date),
    });
    if (add.length === MAX_ADDED_PER_READING) break;
  }

  const known = (label: unknown): label is string => typeof label === 'string' && labels.has(label);
  const deleted = new Set(listOf(data.delete).filter(known).map((label) => labels.get(label)!));
  // The model only sees the labels it was given, so it cannot touch a memory
  // it was not shown. Each memory is changed once: one it both changes and
  // deletes is deleted, and replacing wins over sharpening.
  const changed = new Set(deleted);
  const reworded = (key: string): RewordedMemory[] => {
    const items: RewordedMemory[] = [];
    for (const item of listOf(data[key as keyof typeof data])) {
      if (!isRecord(item) || !known(item.id)) continue;
      const memoryId = labels.get(item.id)!;
      const content = sentence(item.content);
      if (!content || changed.has(memoryId)) continue;
      changed.add(memoryId);
      items.push({ memoryId, content, importance: importanceOf(item.importance), eventDate: dayOf(item.date) });
    }
    return items;
  };
  const replace = reworded('replace');
  const update = reworded('update');

  const summary = typeof data.summary === 'string' ? oneLine(data.summary).slice(0, MAX_EPISODE_CHARS) : '';
  return { add, update, replace, delete: [...deleted].sort(), forget, summary };
}

export interface ExtractOptions {
  model: string;
  characterName: string;
  remembered: readonly Memory[];
  lines: readonly Message[];
  /** When the stretch ended, on the person's own calendar. */
  when: LocalTime;
  /** The summary of the conversation up to these lines, when they carry one on. */
  soFar?: string;
  signal?: AbortSignal;
}

/** The request one reading makes: what the model is shown. Null when there is nothing to read. */
export function extractionRequest(options: Omit<ExtractOptions, 'signal'>): {
  messages: { role: 'system' | 'user'; content: string }[];
  labels: Map<string, string>;
} | null {
  const spoken = transcript(options.lines, options.characterName);
  // Only she spoke: there is nothing here about the person.
  if (!options.lines.some((line) => line.role === 'user') || !spoken) return null;
  const labels = new Map(options.remembered.map((memory, index) => [`m${index + 1}`, memory.id]));
  const already = options.remembered
    .map(
      (memory, index) =>
        `m${index + 1}: ${memory.content}${memory.eventDate ? ` (date: ${memory.eventDate})` : ''}`,
    )
    .join('\n');
  return {
    labels,
    messages: [
      { role: 'system', content: instructions(options.characterName, longDay(options.when)) },
      {
        role: 'user',
        content:
          `Already remembered:\n${already || '(nothing yet)'}\n\n` +
          (options.soFar ? `Summary of the conversation so far:\n${options.soFar}\n\n` : '') +
          `New conversation:\n${spoken}\n\n` +
          'Answer with the JSON only.',
      },
    ],
  };
}

/**
 * Ask the model what this stretch of conversation changes about what is
 * remembered. Throws (a WorkerError) when the model cannot be asked: worth
 * trying again later. Null when it answered with something that cannot be
 * read (`parseChanges`): the stretch is still to be read.
 */
export async function extract(chat: Chat, options: ExtractOptions): Promise<Changes | null> {
  const request = extractionRequest(options);
  if (!request) return NO_CHANGES;
  const answer = await ask(
    chat,
    { model: options.model, messages: request.messages, feature: 'memory', maxTokens: 1000 },
    EXTRACT_TIMEOUT_MS,
    options.signal,
  );
  return parseChanges(answer.text, request.labels);
}
