/**
 * Talking over her: is what the recogniser heard while she was talking the
 * person cutting in, or her own voice coming back through the speaker?
 *
 * Her words are known (the sentence being said, and the rest of her turn so
 * far). What was heard is lined up against them in order, allowing for the
 * recogniser's mistakes (a letter or two out, a word heard as two or two as
 * one). Words that line up are hers. Short common words that line up on their
 * own ("I", "the") and fillers ("uh", "mm", "yeah") count for nobody. The
 * rest are theirs, and enough of them, together, is a barge-in:
 *
 * - mostly not hers, with at least two words of theirs;
 * - or their words running on after hers, three or more, or two with a word
 *   that means stop ("wait, stop");
 * - or a finished sentence, mostly not hers, with a word that means stop.
 *
 * Pure: the website's call uses it (hooks/useCall.ts); a phone recogniser
 * that can listen while she plays could use it the same way.
 */

export interface BargeIn {
  /** They are talking over her: cut her off. */
  bargeIn: boolean;
  /** What they said, without her words before it: the start of their turn. */
  theirs: string;
}

/** Fillers and listening noises: not a reason to stop her, and not hers either. */
const FILLERS = new Set([
  'uh', 'uhh', 'um', 'umm', 'uhm', 'mm', 'mmm', 'hmm', 'hm', 'mhm', 'mmhmm', 'uhhuh', 'ah', 'ahh', 'oh',
  'er', 'erm', 'eh', 'yeah', 'yea', 'yep', 'yup', 'ok', 'okay', 'right', 'sure', 'wow', 'haha', 'ha',
  'lol', 'cool', 'nice', 'aha', 'ooh',
]);

/** Words that mean "stop talking": one is enough, with the rest of the rules. */
const STOP_WORDS = new Set(['stop', 'wait', 'hold', 'hang', 'no', 'nope', 'sorry', 'excuse', 'actually', 'pause', 'shush', 'quiet', 'enough']);

/** Short common words, which line up with almost any sentence by chance. */
const COMMON = new Set([
  'i', 'a', 'an', 'the', 'to', 'of', 'and', 'or', 'in', 'on', 'at', 'it', 'is', 'am', 'are', 'was',
  'be', 'you', 'me', 'my', 'we', 'us', 'so', 'that', 'this', 'for', 'do', 'did', 'just', 'some',
  'what', 'with', 'but', 'not', 'your', 'its', 'im', 'if', 'as', 'he', 'she', 'they', 'them', 'all',
  'can', 'have', 'has', 'about', 'there', 'then', 'like', 'one', 'out', 'up', 'too', 'how', 'go',
]);

const NUMBERS: Record<string, string> = {
  '0': 'zero', '1': 'one', '2': 'two', '3': 'three', '4': 'four', '5': 'five', '6': 'six', '7': 'seven',
  '8': 'eight', '9': 'nine', '10': 'ten', '11': 'eleven', '12': 'twelve', '20': 'twenty',
};

/** At most this many of her words are compared (the latest). */
const HER_WORDS_KEPT = 120;

function normal(word: string): string {
  const plain = word.toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}]/gu, '');
  return NUMBERS[plain] ?? plain;
}

function editDistance(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const value = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      row.push(value);
      best = Math.min(best, value);
    }
    if (best > most) return most + 1;
    previous = row;
  }
  return previous[b.length]!;
}

/** The same word, as a recogniser might hear it: a letter out, a plural, a tense. */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  if (shorter < 4) return false;
  if ((a.startsWith(b) || b.startsWith(a)) && Math.abs(a.length - b.length) <= 2) return true;
  return editDistance(a, b, shorter >= 7 ? 2 : 1) <= (shorter >= 7 ? 2 : 1);
}

interface Token {
  /** As heard, for their turn. */
  raw: string;
  word: string;
}

function tokens(text: string): Token[] {
  return text
    .split(/\s+/)
    .map((raw) => ({ raw, word: normal(raw) }))
    .filter((token) => token.word !== '');
}

/**
 * For each heard word, the index of her word it lines up with (or -1): the
 * most heard words matched, in order, one to one, two heard as one, or one
 * heard as two.
 */
function lineUp(heard: string[], her: string[]): number[] {
  const n = heard.length;
  const m = her.length;
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const one = (i: number, j: number) => sameWord(heard[i]!, her[j]!);
  const twoHeard = (i: number, j: number) => i + 1 < n && sameWord(heard[i]! + heard[i + 1]!, her[j]!);
  const twoHers = (i: number, j: number) => j + 1 < m && sameWord(heard[i]!, her[j]! + her[j + 1]!);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      let value = Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
      if (one(i, j)) value = Math.max(value, 1 + best[i + 1]![j + 1]!);
      if (twoHeard(i, j)) value = Math.max(value, 2 + best[i + 2]![j + 1]!);
      if (twoHers(i, j)) value = Math.max(value, 1 + best[i + 1]![j + 2]!);
      best[i]![j] = value;
    }
  }
  const matched = new Array<number>(n).fill(-1);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const here = best[i]![j]!;
    if (one(i, j) && here === 1 + best[i + 1]![j + 1]!) {
      matched[i] = j;
      i += 1;
      j += 1;
    } else if (twoHeard(i, j) && here === 2 + best[i + 2]![j + 1]!) {
      matched[i] = matched[i + 1] = j;
      i += 2;
      j += 1;
    } else if (twoHers(i, j) && here === 1 + best[i + 1]![j + 2]!) {
      matched[i] = j;
      i += 1;
      j += 2;
    } else if (here === best[i + 1]![j]!) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return matched;
}

type Whose = 'hers' | 'theirs' | 'nobody';

function whoseWords(heard: Token[], herText: string): Whose[] {
  const her = tokens(herText).map((token) => token.word).slice(-HER_WORDS_KEPT);
  const words = heard.map((token) => token.word);
  const matched = lineUp(words, her);
  return words.map((word, index) => {
    if (FILLERS.has(word)) return 'nobody';
    const at = matched[index]!;
    if (at < 0) return 'theirs';
    // A match with a neighbour that also lines up nearby is her sentence.
    const before = index > 0 ? matched[index - 1]! : -1;
    const after = index + 1 < words.length ? matched[index + 1]! : -1;
    const together = (before >= 0 && at - before >= 0 && at - before <= 3) || (after >= 0 && after - at >= 0 && after - at <= 3);
    if (together) return 'hers';
    // On its own: a short common word means nothing; a real word of hers is hers.
    return COMMON.has(word) || word.length <= 3 ? 'nobody' : 'hers';
  });
}

/** Whether `heard`, heard while she says `herText`, is them talking over her. */
export function judgeBargeIn(heard: string, isFinal: boolean, herText: string): BargeIn {
  const heardTokens = tokens(heard);
  const whose = whoseWords(heardTokens, herText);
  const theirsCount = whose.filter((w) => w === 'theirs').length;
  const hersCount = whose.filter((w) => w === 'hers').length;
  const counted = theirsCount + hersCount;
  const nothing = { bargeIn: false, theirs: '' };
  if (theirsCount === 0) return nothing;
  const herShare = hersCount / counted;
  const stopWord = heardTokens.some((token, index) => whose[index] === 'theirs' && STOP_WORDS.has(token.word));

  // Their words at the end, after the last of hers (words for nobody in between are theirs too).
  let tailStart = heardTokens.length;
  let tailTheirs = 0;
  let tailStop = false;
  for (let index = heardTokens.length - 1; index >= 0 && whose[index] !== 'hers'; index -= 1) {
    tailStart = index;
    if (whose[index] === 'theirs') {
      tailTheirs += 1;
      if (STOP_WORDS.has(heardTokens[index]!.word)) tailStop = true;
    }
  }

  const mostlyTheirs = herShare < 0.5 && theirsCount >= 2;
  const talkingOn = tailTheirs >= 3 || (tailTheirs >= 2 && tailStop);
  const saidStop = isFinal && herShare <= 0.5 && stopWord;
  if (!mostlyTheirs && !talkingOn && !saidStop) return nothing;

  // Their turn starts after her words: at the run that ran on, or at their first word.
  let start = tailStart;
  if (!talkingOn) {
    start = whose.findIndex((w) => w === 'theirs');
    while (start > 0 && whose[start - 1] === 'nobody') start -= 1;
  }
  return { bargeIn: true, theirs: heardTokens.slice(start).map((token) => token.raw).join(' ') };
}

/** What they said in `heard`, without her words before it (after a barge-in, as the sentence goes on). */
export function theirWords(heard: string, herText: string): string {
  const heardTokens = tokens(heard);
  const whose = whoseWords(heardTokens, herText);
  let start = whose.findIndex((w) => w === 'theirs');
  if (start < 0) return '';
  // Her words heard before theirs, at the start, are dropped; anything after is theirs.
  const lastHersBefore = whose.slice(0, start).lastIndexOf('hers');
  start = lastHersBefore + 1;
  return heardTokens.slice(start).map((token) => token.raw).join(' ');
}
