/**
 * Who they are talking to: her, or the people on their call.
 *
 * With live talk on its own, everything said into the microphone is for her.
 * While she is also listening in on a call, they talk to their friends through
 * the same microphone, so a line is hers only when:
 * - it has her name in it ("Nova, what time is it?"), or
 * - it starts within a few seconds of her answering a line that was clearly
 *   hers (her name, or the shortcut), before anyone on the call says something:
 *   one follow-up, then her name again (so talking on to friends right after
 *   she answers can't keep her answering, even when the call's sound isn't
 *   heard), or
 * - they pressed the shortcut for "the next thing I say is for you".
 * Everything else is left to the call (listen-in still hears it).
 *
 * All of it is decided here, on the words the recogniser heard: nothing is
 * sent anywhere to decide it.
 */

/** After she answers a line that was clearly hers, this long to start a follow-up without her name. */
export const FOLLOW_UP_MS = 5_000;
/** After the shortcut, this long to start talking to her. */
export const NEXT_LINE_MS = 10_000;

export type Ears = 'all' | 'name' | 'open';

function simplify(word: string): string {
  return word
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/'s$/, '')
    .replace(/[^a-z]/g, '');
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/**
 * Her name in what they said, allowing for the recogniser mishearing it a
 * little: one letter off for a name of four letters or more, or split in two
 * ("no va" for Nova).
 */
export function namedIn(text: string, name: string): boolean {
  const target = simplify(name.trim().split(/\s+/)[0] ?? '');
  if (target.length < 2) return false;
  const words = text.split(/[\s,.!?;:"()-]+/).map(simplify).filter(Boolean);
  const close = (word: string) => word === target || (target.length >= 4 && Math.abs(word.length - target.length) <= 1 && distance(word, target) <= 1);
  for (let i = 0; i < words.length; i += 1) {
    if (close(words[i]!)) return true;
    if (i + 1 < words.length && close(words[i]! + words[i + 1]!)) return true;
  }
  return false;
}

/** Letters that sound alike made one, and doubled letters single: "noofa" and "nova" sound the same. */
function soundOf(word: string): string {
  return word
    .replace(/ph/g, 'f')
    .replace(/v/g, 'f')
    .replace(/ck|c|q/g, 'k')
    .replace(/z/g, 's')
    .replace(/y/g, 'i')
    .replace(/(.)\1+/g, '$1');
}

/**
 * Something that might be her name, heard badly: up to a third of its letters
 * off, or run across up to three words ("I've he" for Ivy). Too loose to act
 * on alone; it only asks for a closer look (mind/attention.ts).
 */
export function namedLoosely(text: string, name: string): boolean {
  if (namedIn(text, name)) return true;
  const target = simplify(name.trim().split(/\s+/)[0] ?? '');
  if (target.length < 3) return false;
  const allowed = Math.max(1, Math.floor(target.length / 3));
  const sound = soundOf(target);
  const words = text.split(/[\s,.!?;:"()-]+/).map(simplify).filter(Boolean);
  for (let i = 0; i < words.length; i += 1) {
    let joined = '';
    for (let j = i; j < Math.min(words.length, i + 3); j += 1) {
      joined += words[j]!;
      const fuzzyOk = target.length >= 4
        ? Math.abs(joined.length - target.length) <= allowed && distance(joined, target) <= allowed
        : joined[0] === target[0] && Math.abs(joined.length - target.length) <= 1 && distance(joined, target) <= 1;
      if (fuzzyOk) return true;
      if (soundOf(joined) === sound) return true;
      if (joined.length > target.length + allowed) break;
    }
  }
  return false;
}

/** Words that stop her mid-sentence even when they don't say her name. */
export function soundsLikeStop(text: string): boolean {
  return /\b(stop|wait|hold on|shush|shh+|quiet|be quiet|enough|not now|pause)\b/i.test(text);
}

export class Addressing {
  /** The shortcut: the next line is hers. */
  private nextUntil = 0;
  /** A follow-up to her answer may start until then. */
  private followUntil = 0;
  /** The line being heard now is hers (decided at its start or when her name came up). */
  private hers = false;
  /** ...and clearly so (her name or the shortcut), not just a follow-up. */
  private clearly = false;
  /** She is answering a line that was clearly hers: her answer opens a follow-up. */
  private answeringClearly = false;

  constructor(
    private readonly deps: {
      /** On while she listens in on a call. */
      gated: () => boolean;
      name: () => string;
      now?: () => number;
    },
  ) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** What the badge says: everything is hers, her name is needed, or she's listening to them now. */
  get ears(): Ears {
    if (!this.deps.gated()) return 'all';
    const now = this.now();
    return this.hers || now < this.nextUntil || now < this.followUntil ? 'open' : 'name';
  }

  /** The shortcut: the next thing they say is for her. */
  nextLine(): void {
    this.nextUntil = this.now() + NEXT_LINE_MS;
  }

  /**
   * She is listening again after her turn. Only an answer to a line that was
   * clearly hers opens a follow-up; her greeting, or her answer to a follow-up,
   * does not.
   */
  herTurnEnded(): void {
    if (!this.answeringClearly) return;
    this.answeringClearly = false;
    this.followUntil = this.now() + FOLLOW_UP_MS;
  }

  /** A line of theirs was found to be hers after all, and she is answering it: like her name, it opens a follow-up. */
  answeringLate(): void {
    this.answeringClearly = true;
  }

  /** Someone on the call said something: the conversation moved on, back to them. */
  othersSpoke(): void {
    if (!this.hers) this.followUntil = 0;
  }

  reset(): void {
    this.nextUntil = 0;
    this.followUntil = 0;
    this.hers = false;
    this.clearly = false;
    this.answeringClearly = false;
  }

  /** A line heard on the microphone, so far or finished: true when it is for her. */
  take(text: string, isFinal: boolean): boolean {
    if (!this.deps.gated()) {
      this.hers = false;
      return true;
    }
    const now = this.now();
    if (!this.clearly && (now < this.nextUntil || namedIn(text, this.deps.name()))) {
      this.hers = true;
      this.clearly = true;
    } else if (!this.hers && now < this.followUntil) {
      this.hers = true;
    }
    const hers = this.hers;
    if (isFinal) {
      if (hers) {
        // Used up: the next follow-up needs her answer to a clear line first.
        this.answeringClearly = this.clearly;
        this.nextUntil = 0;
        this.followUntil = 0;
      }
      this.hers = false;
      this.clearly = false;
    }
    return hers;
  }

  /** Them talking over her: does it stop her? */
  stops(text: string): boolean {
    if (!this.deps.gated()) return true;
    return namedIn(text, this.deps.name()) || soundsLikeStop(text);
  }
}
