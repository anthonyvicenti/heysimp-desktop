/**
 * Her reply cut into sentences as it is written, so each can be voiced as soon
 * as it is whole. Port of v3/app/voice/sentences.py.
 *
 * A sentence ends at `.`, `!`, `?` or an ellipsis followed by a space, or at a
 * line break. Not every full stop is one:
 *
 * - after an abbreviation ("Dr. Patel", "e.g. this") or an initial ("J. R. R.");
 * - inside a number or a name ("3.5", "U.S.A.") where no space follows;
 * - a full stop or an ellipsis followed by a lower-case word ("Well... maybe")
 *   is a pause, not an end.
 *
 * To be sure of the last two, a sentence is handed on only once the first
 * letter after it has arrived, or the reply has ended.
 *
 * A sentence of under MIN_SENTENCE_CHARS ("Oh!", "Yes.") is joined to the one
 * after it (the last one of a reply is said as it is): HeyGen says a very
 * short line twice now and then, and each line is a request. A piece with no
 * letter or digit (an emoji after "!") goes with the sentence before it. A
 * sentence longer than MAX_SENTENCE_CHARS is cut at a clause, or failing that
 * at a space, so a reply that never stops for breath still starts being said.
 */

/** Shorter than this is joined to the next sentence (when there is one). */
export const MIN_SENTENCE_CHARS = 20;
/** Longer than this is cut at a clause. About 15 seconds of speech. */
export const MAX_SENTENCE_CHARS = 240;

import { leadLength, marksOf, withoutMarks } from './marks.ts';

const ENDS = '.!?…';
const CLOSERS = '"\'”’)]»';
// Where a long sentence may be cut: after one of these and a space.
const CLAUSE_MARKS = [', ', '; ', ': ', ' — ', ' – ', ' - '];
// Words a full stop follows without ending the sentence, lower-cased.
const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'vs', 'etc', 'e.g', 'i.e', 'a.m',
  'p.m', 'approx', 'dept', 'inc', 'ltd', 'co', 'fig', 'ave', 'u.s', 'u.k',
]);

const ALNUM = /[\p{L}\p{N}]/u;
const SPACE = /\s/u;
const LOWER = /^\p{Ll}/u;
const UPPER = /^\p{Lu}$/u;
const LETTER = /^\p{L}$/u;
const DIGIT = /^\p{Nd}/u;

/** Whether there is anything in `text` to say: a letter or a digit. */
function speakable(text: string): boolean {
  return ALNUM.test(text);
}

function isSpace(char: string | undefined): boolean {
  return char !== undefined && SPACE.test(char);
}

export function tidy(text: string): string {
  return text.split(/\s+/u).filter(Boolean).join(' ');
}

function stripLeading(word: string, chars: string): string {
  let at = 0;
  while (at < word.length && chars.includes(word[at]!)) at += 1;
  return word.slice(at);
}

/** Whether the `mark` that follows `before`, then a space and `after`, ends nothing. */
function notAnEnd(before: string, mark: string, after: string): boolean {
  if (mark.includes('!') || mark.includes('?')) return false;
  const words = before.split(/\s+/u).filter(Boolean);
  const last = words.length ? words[words.length - 1]! : '';
  const word = last ? stripLeading(last, '"\'“‘([').toLowerCase() : '';
  if (mark === '.') {
    if (ABBREVIATIONS.has(word)) return true;
    if (word === 'no' && DIGIT.test(after)) return true;
    // An initial: "J. R. R. Tolkien".
    const lastChar = last.slice(-1);
    if (word.length === 1 && LETTER.test(word) && UPPER.test(lastChar)) return true;
  }
  // A full stop or an ellipsis before a lower-case word is a pause.
  return LOWER.test(after);
}

/** Where to cut a sentence that is too long: just after a clause, else a space. */
function clauseCut(text: string): number {
  const window = text.slice(0, MAX_SENTENCE_CHARS);
  let best = -1;
  for (const mark of CLAUSE_MARKS) {
    const at = window.lastIndexOf(mark);
    if (at >= MIN_SENTENCE_CHARS) best = Math.max(best, at + mark.trimEnd().length);
  }
  if (best > 0) return best;
  const space = window.lastIndexOf(' ');
  return space >= MIN_SENTENCE_CHARS ? space : MAX_SENTENCE_CHARS;
}

/** `piece` as parts no longer than MAX_SENTENCE_CHARS, cut at clauses. */
function shorten(piece: string): string[] {
  const parts: string[] = [];
  while (piece.length > MAX_SENTENCE_CHARS) {
    const at = clauseCut(piece);
    parts.push(piece.slice(0, at).trim());
    piece = piece.slice(at).trim();
  }
  if (piece) parts.push(piece);
  return parts;
}

/**
 * The whole sentences at the start of `text`, and what is left to wait for
 * more words. With `final` (the reply has ended) nothing is left: the rest is
 * the last sentence. Each sentence comes back tidied.
 */
export function cut(text: string, final: boolean): [string[], string] {
  const out: string[] = [];
  let start = 0;
  let index = 0;
  const length = text.length;

  const emit = (end: number): boolean => {
    const piece = tidy(text.slice(start, end));
    if (!piece) {
      start = end;
      return true;
    }
    if (!speakable(piece)) {
      if (out.length) {
        out[out.length - 1] = `${out[out.length - 1]} ${piece}`;
        start = end;
        return true;
      }
      return false; // Nothing to say yet: it goes in front of the next sentence.
    }
    // Joining a tagged sentence to the previous one would play its face
    // before those words, and lose a repeated cue. Keep that clip boundary.
    if (piece.length < MIN_SENTENCE_CHARS) {
      const rest = text.slice(end);
      if (!marksOf(rest.slice(0, leadLength(rest)))) return false;
    }
    out.push(...shorten(piece));
    start = end;
    return true;
  };

  while (index < length) {
    const char = text[index]!;
    if (char === '\n') {
      emit(index);
      index += 1;
      continue;
    }
    if (!ENDS.includes(char)) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < length && ENDS.includes(text[end]!)) end += 1;
    const mark = text.slice(index, end);
    while (end < length && CLOSERS.includes(text[end]!)) end += 1;
    if (end < length && !isSpace(text[end])) {
      // "3.5", "U.S.A": no space, no end.
      index = end;
      continue;
    }
    let after = end;
    while (after < length && isSpace(text[after])) after += 1;
    // An emoji after the end ("Yay! 🎉") goes with the sentence it follows.
    // Skip any expression marks when checking what real character follows so
    // "Well... {think} maybe" is still recognised as a pause before lowercase.
    let nextReal = after + leadLength(text.slice(after));
    let tokenEnd = nextReal;
    while (tokenEnd < length && !isSpace(text[tokenEnd])) tokenEnd += 1;
    if (tokenEnd > nextReal && !speakable(withoutMarks(text.slice(nextReal, tokenEnd)))) {
      if (tokenEnd >= length && !final) break;
      end = after = tokenEnd;
      while (after < length && isSpace(text[after])) after += 1;
      nextReal = after + leadLength(text.slice(after));
    }
    if (nextReal >= length && !final) break; // Whether this ends it depends on what comes next.
    if (!notAnEnd(withoutMarks(text.slice(start, index)), mark, text.slice(nextReal, nextReal + 1))) emit(end);
    index = end;
  }

  let rest = text.slice(start);
  if (final) {
    const last = tidy(rest);
    if (last && out.length && !speakable(last)) {
      // Nothing to say: with the one before. A short last sentence is said on
      // its own, since the one before may already have been handed on.
      out[out.length - 1] = `${out[out.length - 1]} ${last}`;
    } else if (last && speakable(last)) {
      out.push(...shorten(last));
    }
    return [out, ''];
  }
  // A sentence that has run on too long is cut, and the rest keeps waiting.
  while (rest.trim().length > MAX_SENTENCE_CHARS) {
    const stripped = rest.trim();
    const at = clauseCut(stripped);
    out.push(tidy(stripped.slice(0, at)));
    rest = stripped.slice(at);
  }
  return [out, rest];
}

/** Words in as they are written; whole sentences out. Holds at most one long sentence. */
export class SentenceSplitter {
  private text = '';

  /** Add the next words. Returns the sentences they completed, oldest first. */
  push(words: string): string[] {
    const [sentences, rest] = cut(this.text + words, false);
    this.text = rest;
    return sentences;
  }

  /** The reply has ended: whatever is held, as sentences. */
  flush(): string[] {
    const [sentences, rest] = cut(this.text, true);
    this.text = rest;
    return sentences;
  }

  /** What has been written and is not a sentence yet. */
  get pending(): string {
    return tidy(this.text);
  }
}
