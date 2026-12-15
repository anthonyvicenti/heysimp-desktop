/**
 * The timeline (core_plan.md, part 2): everything she perceives, in order.
 * Senses add to it; attention reads its last few minutes for each decision;
 * her prompt's picture of what's going on comes from it.
 *
 * Bounded: the last two hours, at most MAX_MOMENTS. What must last longer (a
 * whole call, word for word) is kept by what needs it (callNotes.ts), and the
 * long view is the running summary.
 */
import type { MindLine } from '../../../shared/prompts.ts';

export type Who = 'you' | 'them' | 'her' | 'screen';

export interface Moment {
  who: Who;
  text: string;
  at: number;
  /** A line from the call: its key with the call's voices (voices.ts), looked up as it now stands. */
  voice?: number;
}

/** Who said a moment from the call ("Jake", "Voice 2"), or '' when not told apart. */
export type Labeller = (moment: Moment) => string;
export const noLabel: Labeller = () => '';

const KEEP_MS = 2 * 60 * 60_000;
const MAX_MOMENTS = 1000;
/** What a decision is shown: the last few minutes, at most this much. */
export const CHECK_WINDOW_MS = 3 * 60_000;
const CHECK_MAX_CHARS = 7000;
const CHECK_MAX_LINES = 40;

/** The lines for a decision: the last few minutes, the newest kept when cut. */
export function linesForCheck(moments: readonly Moment[], now: number, label: Labeller = noLabel): MindLine[] {
  const recent = moments.filter((m) => now - m.at <= CHECK_WINDOW_MS).slice(-CHECK_MAX_LINES);
  const kept: Moment[] = [];
  let chars = 0;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const moment = recent[i]!;
    const text = moment.text.slice(0, 1500);
    if (chars + text.length > CHECK_MAX_CHARS) break;
    chars += text.length;
    kept.unshift({ ...moment, text });
  }
  return kept.map((m) => {
    const line: MindLine = { who: m.who, text: m.text, ago: Math.max(0, Math.round((now - m.at) / 1000)) };
    const speaker = m.who === 'them' ? label(m) : '';
    return speaker ? { ...line, speaker } : line;
  });
}

export class Timeline {
  private moments: Moment[] = [];

  add(moment: Moment): Moment {
    this.moments.push(moment);
    const oldest = moment.at - KEEP_MS;
    while (this.moments.length > MAX_MOMENTS || (this.moments[0] && this.moments[0].at < oldest)) this.moments.shift();
    return moment;
  }

  all(): readonly Moment[] {
    return this.moments;
  }

  last(who: Who): Moment | undefined {
    for (let i = this.moments.length - 1; i >= 0; i -= 1) if (this.moments[i]!.who === who) return this.moments[i];
    return undefined;
  }

  /** Lets go of what a sense saw (a new call starts afresh). */
  forget(who: readonly Who[]): void {
    this.moments = this.moments.filter((m) => !who.includes(m.who));
  }

  /** Lets go of everything (e.g. when the signed-in account changes). */
  clear(): void {
    this.moments = [];
  }
}
