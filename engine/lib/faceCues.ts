/**
 * When her avatar's extra expressions show, over a typed reply of hers.
 *
 * Each sentence of a reply may carry an extra expression
 * (core/voice/expressions.ts). A typed reply is said as one clip, so each
 * expression is a cue at the share of the line where its sentence starts, and
 * shows when her voice gets there: the face never runs ahead of the voice. A
 * reply that is only read shows each as the caption reaches its sentence.
 * On a call each sentence is its own clip, and the call says when
 * (lib/callTurns.ts).
 *
 * The stage eases an expression in, holds it a few seconds and eases it out
 * (avatar/expressions.ts); a new cue, or none, takes over at once.
 *
 * Pure arithmetic, so it is tested without a phone.
 */
import { captionsEndAt, cues as captionsOf, readMs } from './captions.ts';

/** One extra expression in a line: `at` (0 to 1) is how far into the line its sentence starts. */
export interface ExpressionCue {
  at: number;
  id: string;
}

/** How the line is reaching the person. */
export type CueTiming =
  /** Her voice is saying it. `durationMs` is 0 when the clip's length is not known. */
  | { kind: 'voiced'; startedAt: number; durationMs: number }
  /** Only written: each caption of it is read in turn from `since`. */
  | { kind: 'written'; since: number };

/** A line holds at most this many: a reply has a handful of sentences. */
export const MAX_CUES = 24;
/** Shown this much before her voice reaches the sentence, as a caption is. */
const LEAD_MS = 150;
/** Her pace when the clip's length is not known. */
const SPEAKING_MS_PER_CHAR = 65;

interface Said {
  text: string;
  expression?: string | null;
}

/** The cues of a reply, from its sentences in order. Empty when none has an expression. */
export function cuesFrom(sentences: readonly Said[]): ExpressionCue[] {
  // The line is its sentences with a space between each.
  let total = Math.max(0, sentences.length - 1);
  for (const sentence of sentences) total += sentence.text.length;
  if (total <= 0) return [];
  const out: ExpressionCue[] = [];
  let passed = 0;
  for (const sentence of sentences) {
    if (sentence.expression && out.length < MAX_CUES) {
      out.push({ at: passed / total, id: sentence.expression });
    }
    passed += sentence.text.length + 1;
  }
  return out;
}

/** When (ms, the phone's clock) each cue of a line of `text` is due. */
export function cueTimes(cues: readonly ExpressionCue[], text: string, timing: CueTiming): number[] {
  if (timing.kind === 'voiced') {
    const length = timing.durationMs > 0 ? timing.durationMs : text.length * SPEAKING_MS_PER_CHAR;
    return cues.map((cue) => {
      const offset = cue.at * length;
      // Even on a very short first sentence the second cue must be later.
      return timing.startedAt + Math.max(offset / 2, offset - LEAD_MS);
    });
  }
  // Written: when the caption holding the cue's first letter comes up.
  const parts = captionsOf(text);
  return cues.map((cue) => {
    // Half a letter in, so a cue on a caption's first letter is not taken for the one before.
    const letter = cue.at * text.length + 0.5;
    let start = timing.since;
    let passed = 0;
    for (const part of parts) {
      const next = passed + part.length + 1;
      if (letter < next) {
        // Several short sentences can share a caption. Advance through them
        // at reading speed so a later wink never replaces the first one.
        const offset = Math.max(0, Math.round(cue.at * text.length) - passed);
        return start + Math.round(readMs(part) * offset / Math.max(1, part.length));
      }
      passed = next;
      start += readMs(part);
    }
    return start;
  });
}

/**
 * The cue showing at `now`: the latest one due, with its place in the line,
 * or null before the first. `next` is when the one after it is due (null
 * when there is none), for the screen to look again then.
 */
export function cueAt(
  cues: readonly ExpressionCue[],
  text: string,
  timing: CueTiming,
  now: number,
): { cue: { index: number; id: string } | null; next: number | null } {
  const end = timing.kind === 'written' ? captionsEndAt({ speaker: 'agent', text }, timing)
    : timing.durationMs > 0 ? timing.startedAt + timing.durationMs : Infinity;
  if (now >= end) return { cue: null, next: null };
  const times = cueTimes(cues, text, timing);
  let index = -1;
  for (let i = 0; i < times.length; i += 1) {
    if (times[i]! <= now) index = i;
  }
  const next = index + 1 < times.length ? times[index + 1]! : null;
  return { cue: index >= 0 ? { index, id: cues[index]!.id } : null, next };
}

/** Capture the loaded rig for a reply, including the wait for its first
 * clip. Allowed ids can only shrink within that reply. A reload, a fallback
 * or leaving the screen cancels the rest, even if the new rig also winks. */
export interface CueScope {
  turn: string;
  rig: object | null;
  enabled: ReadonlySet<string>;
}

export function cueScope(
  before: CueScope | null,
  turn: string | null,
  rig: object | null,
  enabled: readonly { id: string }[],
): CueScope | null {
  if (turn === null) return null;
  // Before a chat reply is complete we have no stored line id yet.
  const sameTurn = before?.turn === turn || (before?.turn === 'typing' && turn.startsWith('typed:'));
  const previous = sameTurn ? before : null;
  const current = previous && previous.rig !== rig ? null : rig;
  const ids = new Set<string>();
  if (current) {
    for (const { id } of enabled) {
      if (!previous || previous.enabled.has(id)) ids.add(id);
    }
  }
  return { turn, rig: current, enabled: ids };
}
