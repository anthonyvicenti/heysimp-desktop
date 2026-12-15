/**
 * Captions: what is being said, one phrase at a time, under the character.
 *
 * The main screen shows her, not the conversation. What she says is shown the
 * way a film is subtitled: a phrase of a line or two, in step with her voice,
 * replaced by the next and gone when she has finished. A long reply is many
 * short captions, never a block of text. The whole conversation is one tap
 * away (the chat on app/index.tsx).
 *
 * Everything here is arithmetic, so it can be tested without a phone:
 * components/Caption.tsx draws what these decide.
 */
import type { ConversationLine } from './conversation.ts';

/** The most letters in one caption: about two lines on a phone. */
export const CUE_CHARS = 72;
/** A last piece shorter than this is evened out with the one before it. */
const SHORT_TAIL_CHARS = 16;
/** A break at a comma is taken only if the piece before it is at least this share of a full one. */
const CLAUSE_SHARE = 0.4;

/** How long the last caption stays once her voice has stopped. */
const HEARD_MS = 2_500;
/** How long a caption of a call stays once its words stop arriving. */
const LIVE_MS = 3_000;
/** A written line waits this long for her voice, then is shown without it. */
export const VOICE_WAIT_MS = 4_000;
/** A caption comes up this much ahead of her voice: read, then heard. */
const LEAD_MS = 150;
// Words that are not said aloud have to be read: allow for an unhurried reader.
const READ_BASE_MS = 1_000;
const READ_MS_PER_CHAR = 50;
const READ_MIN_MS = 1_600;
/** The last of them stays a little longer than it takes to read. */
const READ_TAIL_MS = 1_500;
/** A pause between phrases, counted as this many letters when sharing out a clip's time. */
const PAUSE_CHARS = 4;
/** How far back a line is looked for, to tell one that has come back from the server from a new one. */
const RECENT_LINES = 6;
/**
 * The share of her drawing area, from its top, that her hair and face take
 * up: she is framed from the head to the waist (avatar/pro2d.ts).
 */
const FACE_SHARE = 0.64;
/** She is never drawn smaller than this share of the screen. */
const SMALLEST_SHARE = 0.4;

type Words = Pick<ConversationLine, 'speaker' | 'text'>;

const SENTENCE_END = /[.!?…]+["'”’)\]]*$/;
const CLAUSE_END = /[,;:—–]["'”’)\]]*$/;

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function lengthOf(words: readonly string[], from: number, to: number): number {
  let length = 0;
  for (let i = from; i < to; i += 1) length += words[i]!.length + (i > from ? 1 : 0);
  return length;
}

/** One sentence too long for a caption, cut where a speaker would breathe. */
function pieces(sentence: readonly string[], max: number): string[] {
  const out: string[][] = [];
  let start = 0;
  while (start < sentence.length) {
    // As many words as fit. A single word longer than a caption goes alone.
    let end = start + 1;
    while (end < sentence.length && lengthOf(sentence, start, end + 1) <= max) end += 1;
    if (end < sentence.length) {
      // Better to stop at a comma than mid-phrase, unless that leaves a scrap.
      for (let cut = end; cut > start + 1; cut -= 1) {
        if (CLAUSE_END.test(sentence[cut - 1]!) && lengthOf(sentence, start, cut) >= max * CLAUSE_SHARE) {
          end = cut;
          break;
        }
      }
    }
    out.push(sentence.slice(start, end));
    start = end;
  }
  // A word or two left over on its own reads badly: share with the piece before.
  const last = out[out.length - 1]!;
  if (out.length >= 2 && lengthOf(last, 0, last.length) < SHORT_TAIL_CHARS) {
    const both = [...out[out.length - 2]!, ...last];
    const half = lengthOf(both, 0, both.length) / 2;
    let cut = 1;
    while (cut < both.length - 1 && lengthOf(both, 0, cut + 1) <= half) cut += 1;
    out.splice(out.length - 2, 2, both.slice(0, cut), both.slice(cut));
  }
  return out.map((words) => words.join(' '));
}

/**
 * A line as captions: each at most `max` letters, in the order they are said.
 * Sentences are kept whole where they fit and short ones share a caption; a
 * long one is cut at its commas. No words are dropped or changed.
 */
export function cues(text: string, max: number = CUE_CHARS): string[] {
  const words = text.split(/\s+/).filter((word) => word !== '');
  const limit = Math.max(1, Math.floor(max));
  const sentences: string[][] = [];
  let sentence: string[] = [];
  for (const word of words) {
    sentence.push(word);
    if (SENTENCE_END.test(word)) {
      sentences.push(sentence);
      sentence = [];
    }
  }
  if (sentence.length > 0) sentences.push(sentence);

  const out: string[] = [];
  let caption = '';
  for (const next of sentences) {
    const said = next.join(' ');
    if (caption !== '' && caption.length + 1 + said.length <= limit) {
      caption = `${caption} ${said}`;
      continue;
    }
    if (caption !== '') out.push(caption);
    if (said.length <= limit) {
      caption = said;
      continue;
    }
    const cut = pieces(next, limit);
    caption = cut.pop() ?? '';
    out.push(...cut);
  }
  if (caption !== '') out.push(caption);
  return out;
}

/**
 * Which caption her voice has reached, `position` (0 to 1) of the way through
 * a clip of them all. Time is shared out by length: a longer phrase takes
 * longer to say. -1 when there are none.
 */
export function cueIndexAt(parts: readonly string[], position: number): number {
  if (parts.length === 0) return -1;
  let total = 0;
  for (const part of parts) total += part.length + PAUSE_CHARS;
  const reached = clamp01(position) * total;
  let passed = 0;
  for (let i = 0; i < parts.length; i += 1) {
    passed += parts[i]!.length + PAUSE_CHARS;
    if (reached < passed) return i;
  }
  return parts.length - 1;
}

/** How long a caption that is not said aloud stays, to be read. */
export function readMs(caption: string): number {
  return Math.max(READ_MIN_MS, READ_BASE_MS + caption.length * READ_MS_PER_CHAR);
}

/** How a line is reaching the person, which decides when each caption of it shows. */
export type CaptionTiming =
  /** A line of a call: its words arrive as they are spoken. */
  | { kind: 'live'; changedAt: number; speaking: boolean }
  /** Written, and her voice is about to say it: nothing shows until it does. */
  | { kind: 'waiting'; since: number }
  /** Her voice is saying it. `durationMs` is 0 when the clip's length is not known. */
  | { kind: 'voiced'; startedAt: number; durationMs: number }
  /** Her voice has said it, to the end. */
  | { kind: 'heard'; endedAt: number }
  /** Only written: it is never said aloud. */
  | { kind: 'written'; since: number };

/** The caption of written words `elapsed` ms after they came up, read at an easy pace. */
function readAt(parts: readonly string[], elapsed: number): string | null {
  if (elapsed < 0) return null;
  let left = elapsed;
  for (const part of parts) {
    const time = readMs(part);
    if (left < time) return part;
    left -= time;
  }
  return left < READ_TAIL_MS ? parts[parts.length - 1]! : null;
}

function readingTime(parts: readonly string[]): number {
  let total = READ_TAIL_MS;
  for (const part of parts) total += readMs(part);
  return total;
}

/** The caption on screen at `now`, or null when there is none. */
export function captionAt(line: Words, timing: CaptionTiming, now: number): string | null {
  const parts = cues(line.text);
  if (parts.length === 0) return null;
  const last = parts[parts.length - 1]!;
  switch (timing.kind) {
    case 'live':
      // The newest words are the ones being spoken.
      return timing.speaking || now - timing.changedAt < LIVE_MS ? last : null;
    case 'waiting':
      return readAt(parts, now - timing.since - VOICE_WAIT_MS);
    case 'voiced': {
      const elapsed = now - timing.startedAt;
      if (!(timing.durationMs > 0)) return readAt(parts, elapsed) ?? last;
      return parts[cueIndexAt(parts, (elapsed + LEAD_MS) / timing.durationMs)]!;
    }
    case 'heard':
      return now - timing.endedAt < HEARD_MS ? last : null;
    case 'written':
      return readAt(parts, now - timing.since);
  }
}

/**
 * When the last caption of a line goes, after which nothing more shows until
 * the timing changes. Infinity while that depends on her voice.
 */
export function captionsEndAt(line: Words, timing: CaptionTiming): number {
  const parts = cues(line.text);
  if (parts.length === 0) return 0;
  switch (timing.kind) {
    case 'live':
      return timing.speaking ? Number.POSITIVE_INFINITY : timing.changedAt + LIVE_MS;
    case 'waiting':
      return timing.since + VOICE_WAIT_MS + readingTime(parts);
    case 'voiced':
      return Number.POSITIVE_INFINITY;
    case 'heard':
      return timing.endedAt + HEARD_MS;
    case 'written':
      return timing.since + readingTime(parts);
  }
}

/**
 * When the caption shown for `line` will next change (next phrase or fade-out),
 * or null when it stays as it is until `timing` changes. Lets Caption schedule
 * one exact timeout per transition instead of polling continuously.
 */
export function nextCaptionChangeAt(line: Words, timing: CaptionTiming, now: number): number | null {
  const parts = cues(line.text);
  if (parts.length === 0) return null;
  const nextReadBoundary = (start: number, includeEnd: boolean): number | null => {
    if (now < start) return start;
    let cursor = start;
    for (let i = 0; i < parts.length - 1; i += 1) {
      cursor += readMs(parts[i]!);
      if (now < cursor) return cursor;
    }
    if (!includeEnd) return null;
    const end = cursor + readMs(parts[parts.length - 1]!) + READ_TAIL_MS;
    return now < end ? end : null;
  };
  switch (timing.kind) {
    case 'live':
      if (timing.speaking) return null;
      return now < timing.changedAt + LIVE_MS ? timing.changedAt + LIVE_MS : null;
    case 'heard':
      return now < timing.endedAt + HEARD_MS ? timing.endedAt + HEARD_MS : null;
    case 'waiting':
      return nextReadBoundary(timing.since + VOICE_WAIT_MS, true);
    case 'written':
      return nextReadBoundary(timing.since, true);
    case 'voiced': {
      if (!(timing.durationMs > 0)) return nextReadBoundary(timing.startedAt, false);
      if (parts.length <= 1) return null;
      let total = 0;
      for (const part of parts) total += part.length + PAUSE_CHARS;
      let passed = 0;
      for (let i = 0; i < parts.length - 1; i += 1) {
        passed += parts[i]!.length + PAUSE_CHARS;
        const at = Math.ceil(timing.startedAt + (passed / total) * timing.durationMs - LEAD_MS);
        if (now < at) return at;
      }
      return null;
    }
  }
}

/**
 * Whether a clip that stopped at `now` had been heard to its end, or was cut
 * short (they answered, or left). One of unknown length counts as cut short.
 */
export function heardWhole(startedAt: number, durationMs: number, now: number): boolean {
  return durationMs > 0 && now - startedAt >= durationMs * 0.9;
}

/** The last sounds before a stop are not taken in, so this much is not counted as heard. */
const HEARD_LAG_MS = 250;

/**
 * How many characters of `text` her voice had said when it was stopped at
 * `now`, taking her to speak at an even pace. The server is told this, so she
 * knows what reached them (POST /v1/chat, POST /v1/chat/heard). It rounds to
 * a whole word there. A clip of unknown length counts as nothing heard.
 */
export function heardChars(
  text: string,
  startedAt: number,
  durationMs: number,
  now: number,
): number {
  if (!(durationMs > 0)) return 0;
  const share = (now - startedAt - HEARD_LAG_MS) / durationMs;
  return Math.round(text.length * Math.min(1, Math.max(0, share)));
}

/**
 * What the server is told about a line her voice left at `now`: how far it
 * had got. Null when there is nothing to tell: it was heard to its end, it
 * never started (its words are then on screen to be read), or the clip's
 * length is not known, so how far it got cannot be said.
 */
export function cutShortAt(
  line: { id: string; text: string },
  clock: { startedAt: number; durationMs: number } | null,
  now: number,
): { id: string; chars: number } | null {
  if (!clock || !(clock.durationMs > 0)) return null;
  if (heardWhole(clock.startedAt, clock.durationMs, now)) return null;
  return { id: line.id, chars: heardChars(line.text, clock.startedAt, clock.durationMs, now) };
}

/** Add `id` to a set that keeps only its latest `limit` entries. */
export function rememberLatest(ids: Set<string>, id: string, limit: number): void {
  ids.delete(id);
  ids.add(id);
  for (const oldest of ids) {
    if (ids.size <= limit) break;
    ids.delete(oldest);
  }
}

/**
 * How tall to draw her on a screen `screen` tall when only its top `clear`
 * is free of the keyboard, the chat and the controls. Her body may run
 * behind those; her face may not. With nothing in the way she fills the screen.
 */
export function stageHeight(screen: number, clear: number): number {
  if (!(screen > 0)) return 0;
  const fits = Math.max(0, Math.min(clear, screen)) / FACE_SHARE;
  return Math.round(Math.min(screen, Math.max(fits, screen * SMALLEST_SHARE)));
}

function sameWords(one: Words, other: Words): boolean {
  if (one.speaker !== other.speaker) return false;
  const a = one.text.replace(/\s+/g, ' ').trim();
  const b = other.text.replace(/\s+/g, ' ').trim();
  if (a === '' || b === '') return a === b;
  // A line cut short in a call is stored whole, or the other way round.
  return a.startsWith(b) || b.startsWith(a);
}

/**
 * The line that has arrived from elsewhere (something she said on another
 * device), given the conversation on screen and the one the server just
 * sent. Null when the server's last line is the person's own, or one already
 * on screen: a call's lines come back under new ids, and the same words are
 * not news.
 */
export function arrived(
  shown: readonly ConversationLine[],
  server: readonly ConversationLine[],
): ConversationLine | null {
  const last = server[server.length - 1];
  if (!last || last.speaker !== 'agent') return null;
  const known = shown
    .slice(-RECENT_LINES)
    .some((line) => line.id === last.id || sameWords(line, last));
  return known ? null : last;
}
