/**
 * The screen sense: watching their screen, because they asked ("watch me play
 * League and tell me what you think", "keep an eye on my screen").
 *
 * Every TICK_MS a small picture of the screen is compared with the one last
 * looked at, here on the computer (free). Only when it has changed (or a while
 * has passed), and at least LOOK_GAP_MS since the last look, is the picture
 * itself made (a JPEG) and sent to the vision provider (their own Codex or
 * Claude Code, unless they chose otherwise) to be described. Each description
 * is a moment for the mind; attention decides whether it is worth a word, in
 * the spirit of what they asked.
 *
 * Never more than LOOKS_PER_HOUR looks, never longer than WATCH_MAX_MS without
 * them asking again, and always shown (the 👁 badge, which stops it).
 */
import { type ContextSection, RANK } from '../../../shared/context.ts';
import type { Moment } from './timeline';

export const TICK_MS = 10_000;
/** At least this long between looks while the screen is changing. */
export const LOOK_GAP_MS = 10_000;
/** With nothing changing, still a look this often. */
export const STILL_LOOK_MS = 3 * 60_000;
export const LOOKS_PER_HOUR = 360;
export const WATCH_MAX_MS = 60 * 60_000;
/** The screen has changed when the small grey pictures differ this much on average (0 to 255). */
export const CHANGED = 6;
/** Two failed looks in a row and she stops, saying why (and so does her very first look failing). */
const FAILS_TO_STOP = 2;

export interface ScreenPicture {
  /** A tiny grey copy (the same size every time), for telling whether the screen changed. */
  tiny: Uint8Array;
  /** The picture itself, as a JPEG: asked for only when it is to be looked at (making it is the costly part). */
  jpeg: () => Buffer;
}

export interface WatchView {
  on: boolean;
  /** Where the looks run ("Codex"), '' when off. */
  tool: string;
  /** A look is under way. */
  looking: boolean;
}

export interface ScreenSenseDeps {
  capture: () => Promise<ScreenPicture | null>;
  /** The picture described, with what they asked her to watch for; where it ran. Throws with a short reason. */
  describe: (jpeg: Buffer, watching: string, earlier: string[], signal: AbortSignal) => Promise<{ text: string; by: string }>;
  /** A look's description. */
  onMoment: (moment: Moment) => void;
  /** The first look's description: her first reaction to what they asked. */
  onFirstLook: (seen: string) => void;
  /** Watching stopped on its own (an hour passed, looks failing): why, for her to tell them. */
  onStopped: (note: string) => void;
  onView: (view: WatchView) => void;
  log?: (text: string) => void;
  now?: () => number;
}

/** They asked her to watch their screen (not just look once). */
export function asksToWatch(message: string): boolean {
  return (
    /\bwatch(ing)?\s+(me|my\s+(screen|game|stream|match|monitor)|what i'?m doing|while i)\b/i.test(message) ||
    /\bkeep (an )?eyes? on (me|my|the screen|this)\b/i.test(message) ||
    /\bkeep (watching|looking at) (me|my)\b/i.test(message)
  );
}

export function asksToStopWatching(message: string): boolean {
  return /\b(stop|quit|no more|done)\s+(watching|looking at (me|my)|keeping an eye)\b/i.test(message) || /\byou can stop (watching|looking)\b/i.test(message);
}

/** Which provider they explicitly named for watching ("watch with HeySimp", "watch locally"), if any. */
export function toolNamed(message: string): 'custom' | 'server' | null {
  if (/\bheysimp\b/i.test(message)) return 'server';
  if (/\b(ollama|local(ly)?)\b/i.test(message)) return 'custom';
  return null;
}

/** Average difference between two tiny grey pictures (0 to 255); 255 when they can't be compared. */
export function difference(a: Uint8Array | null, b: Uint8Array): number {
  if (!a || a.length !== b.length || !b.length) return 255;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
}

export class ScreenSense {
  private on = false;
  private goal = '';
  private by = '';
  private startedAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private looking = false;
  private lastLookAt: number | null = null;
  private lastTiny: Uint8Array | null = null;
  private lookTimes: number[] = [];
  private seen: { text: string; at: number }[] = [];
  private fails = 0;
  private lifetime = new AbortController();

  constructor(private readonly deps: ScreenSenseDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  get active(): boolean {
    return this.on;
  }

  /** Changes on every accepted start and stop, even when the watch stays on. */
  get signal(): AbortSignal {
    return this.lifetime.signal;
  }

  private clearGoal(): void {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.looking = false;
    this.seen = [];
    this.fails = 0;
    this.lastTiny = null;
    this.lastLookAt = null;
    this.goal = this.by = '';
  }

  /** What they asked her to watch for, '' when not watching. */
  get request(): string {
    return this.on ? this.goal : '';
  }

  /** Where the looks run ("Codex"). */
  get toolName(): string {
    return this.by;
  }

  /** Starts (or retargets) watching, with what they asked for; the first look is now. */
  start(goal: string, by: string): void {
    this.clearGoal();
    this.on = true;
    this.goal = goal;
    this.by = by;
    this.startedAt = this.now();
    if (!this.timer) this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.push();
    void this.tick();
  }

  stop(): void {
    if (!this.on) return;
    this.on = false;
    this.clearGoal();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.push();
  }

  /**
   * For her prompt: what she is watching for, and what she saw last. Null
   * when she is not watching. Short, so it is told whole for as long as
   * anything else can still be told in less.
   */
  section(): ContextSection | null {
    if (!this.on) return null;
    const minutes = Math.round((this.now() - this.startedAt) / 60_000);
    const last = this.seen[this.seen.length - 1];
    const ago = last ? Math.round((this.now() - last.at) / 1000) : 0;
    const text = [
      `[Watching their screen] Continuous screen watching is on (${minutes ? `${minutes} min ago` : 'just now'}): "${this.goal.slice(0, 300)}". You look every 10 seconds or so while it changes; they can click the 👀 button to stop.`,
      last ? `Your latest look (${ago} s ago): ${last.text}` : 'Your first look is under way.',
    ].join('\n');
    return { name: 'screen', rank: RANK.following, text, floor: text.length };
  }

  private async tick(): Promise<void> {
    if (!this.on) return;
    const now = this.now();
    if (now - this.startedAt >= WATCH_MAX_MS) {
      this.stop();
      this.deps.onStopped("[Watching their screen] You've watched their screen for an hour, so you stopped (they can click the 👀 button to start again). Tell them in a few words.");
      return;
    }
    if (this.looking || (this.lastLookAt !== null && now - this.lastLookAt < LOOK_GAP_MS)) return;
    this.lookTimes = this.lookTimes.filter((t) => now - t < 3_600_000);
    if (this.lookTimes.length >= LOOKS_PER_HOUR) return;
    const signal = this.signal;
    const first = this.lastLookAt === null;
    // Reserve the capture too. A slow screen grab must not overlap the next tick.
    this.looking = true;
    let pushedLooking = false;
    try {
      let jpeg: Buffer;
      try {
        const picture = await this.deps.capture();
        if (signal.aborted || !picture) return;
        const changed = difference(this.lastTiny, picture.tiny) >= CHANGED;
        if (this.lastLookAt !== null && !changed && now - this.lastLookAt < STILL_LOOK_MS) return;
        jpeg = picture.jpeg();
        this.lastTiny = picture.tiny;
      } catch {
        return; // No picture this time. Try again at the next tick.
      }
      this.lastLookAt = this.now();
      this.lookTimes.push(this.lastLookAt);
      pushedLooking = true;
      this.push();
      if (signal.aborted) return;
      const { text, by } = await this.deps.describe(
        jpeg,
        this.goal.slice(0, 400),
        this.seen.slice(-4).map((s) => s.text),
        signal,
      );
      if (signal.aborted) return;
      this.fails = 0;
      this.by = by;
      const seen = text.replace(/\s+/g, ' ').trim().slice(0, 600);
      this.deps.log?.(`watch: looked on ${by}`);
      if (!seen) return;
      const at = this.now();
      this.seen = [...this.seen, { text: seen, at }].slice(-8);
      if (first) this.deps.onFirstLook(seen);
      else this.deps.onMoment({ who: 'screen', text: seen, at });
    } catch (failure) {
      if (signal.aborted) return;
      this.fails += 1;
      const why = failure instanceof Error ? failure.message : String(failure);
      this.deps.log?.(`watch: look failed (${why})`);
      if (this.fails >= FAILS_TO_STOP || first) {
        this.stop();
        this.deps.onStopped(`[Watching their screen] You tried to watch their screen, but ${why}, so you stopped. Tell them briefly, with what would fix it.`);
      }
    } finally {
      if (!signal.aborted) {
        this.looking = false;
        if (pushedLooking) this.push();
      }
    }
  }

  private push(): void {
    this.deps.onView({ on: this.on, tool: this.on ? this.by : '', looking: this.looking });
  }
}
