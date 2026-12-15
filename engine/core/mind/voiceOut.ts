/**
 * Voice-out (core_plan.md, part 4): everything she says without being asked
 * goes through here, whoever thought of it: one queue, one set of manners,
 * on the desktop (its mind) and on the phone (news from their computer).
 *
 * - Priorities: an answer to them first, then news from their computer, then
 *   a nudge, then a comment.
 * - Pacing: nudges at least NUDGE_GAP_MS apart; comments rare when unasked
 *   (COMMENT_GAP_MS, COMMENTS_PER_HOUR), more often when they asked her to
 *   watch and say what she thinks (the ASKED_ values).
 * - Not over them: when they are talking she waits a little for a gap.
 * - What she said lately is kept, so decisions don't have her repeat herself.
 */

export type Kind = 'answer' | 'report' | 'nudge' | 'comment';

const PRIORITY: Record<Kind, number> = { answer: 0, report: 1, nudge: 2, comment: 3 };
/** How long each waits for them to stop talking before trying anyway. */
const WAIT_MS: Record<Kind, number> = { answer: 3_000, report: 0, nudge: 5_000, comment: 5_000 };
const WAIT_STEP_MS = 500;
/** How long anything waits for her to finish what she is saying. */
const HER_WAIT_MS = 10_000;

export const NUDGE_GAP_MS = 30_000;
export const COMMENT_GAP_MS = 3 * 60_000;
export const COMMENTS_PER_HOUR = 6;
export const ASKED_COMMENT_GAP_MS = 60_000;
export const ASKED_COMMENTS_PER_HOUR = 40;
const MAX_RECENT = 6;

export interface VoiceOutDeps {
  /** Has her say this (a note for her prompt) now; resolves with her words, or null if she could not. */
  say: (note: string, aloud: boolean, signal?: AbortSignal) => Promise<string | null>;
  /** They are talking right now. */
  theyTalking: () => boolean;
  /** She is speaking or busy answering them: wait for her to finish. */
  herBusy?: () => boolean;
  /** They asked her to watch something and say what she thinks: comments may come more often. */
  asked: () => boolean;
  now?: () => number;
  /** Waits this long (a timer by default; tests pass their own). */
  wait?: (ms: number) => Promise<void>;
  log?: (text: string) => void;
}

interface Item {
  kind: Kind;
  note: string;
  about: string;
  aloud: boolean;
  signal?: AbortSignal;
  order: number;
  resolve: (said: string | null) => void;
}

export class VoiceOut {
  private queue: Item[] = [];
  private speaking = false;
  private order = 0;
  private generation = 0;
  private lastNudgeAt = -Infinity;
  private lastCommentAt = -Infinity;
  private commentTimes: number[] = [];
  private said: { about: string; signal?: AbortSignal }[] = [];

  private readonly deps: VoiceOutDeps;

  constructor(deps: VoiceOutDeps) {
    this.deps = deps;
  }

  /** Clears queued speech, pacing state and recent history (e.g. on account change). */
  reset(): void {
    this.generation += 1;
    this.speaking = false;
    const dropped = this.queue;
    this.queue = [];
    for (const item of dropped) item.resolve(null);
    this.lastNudgeAt = -Infinity;
    this.lastCommentAt = -Infinity;
    this.commentTimes = [];
    this.said = [];
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private wait(ms: number): Promise<void> {
    return this.deps.wait ? this.deps.wait(ms) : new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * She says something about `note`, when its turn and the pacing allow.
   * Resolves with her words, or null when it was not said (too soon after
   * another, or she could not).
   */
  speak(kind: Kind, note: string, options: { about?: string; aloud?: boolean; signal?: AbortSignal } = {}): Promise<string | null> {
    return new Promise((resolve) => {
      this.queue.push({ kind, note, about: options.about ?? '', aloud: options.aloud ?? true, signal: options.signal, order: this.order++, resolve });
      void this.pump();
    });
  }

  /** What she said lately, unasked (for decisions, so she doesn't repeat it). */
  recent(): string[] {
    this.said = this.said.filter((item) => !item.signal?.aborted);
    return this.said.slice(-5).map((item) => item.about);
  }

  /** Would a comment be said now (for not asking about one that wouldn't)? */
  commentAllowed(): boolean {
    const now = this.now();
    const asked = this.deps.asked();
    this.commentTimes = this.commentTimes.filter((t) => now - t < 3_600_000);
    return now - this.lastCommentAt >= (asked ? ASKED_COMMENT_GAP_MS : COMMENT_GAP_MS) && this.commentTimes.length < (asked ? ASKED_COMMENTS_PER_HOUR : COMMENTS_PER_HOUR);
  }

  private allowed(kind: Kind): boolean {
    if (kind === 'nudge') return this.now() - this.lastNudgeAt >= NUDGE_GAP_MS;
    if (kind === 'comment') return this.commentAllowed();
    return true;
  }

  private async pump(): Promise<void> {
    if (this.speaking) return;
    const gen = this.generation;
    this.speaking = true;
    try {
      while (gen === this.generation && this.queue.length) {
        this.queue.sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || a.order - b.order);
        const item = this.queue.shift()!;
        const current = () => gen === this.generation && !item.signal?.aborted;
        if (!this.allowed(item.kind)) {
          this.deps.log?.(`voice-out: ${item.kind} held back (too soon)`);
          item.resolve(null);
          continue;
        }
        // Not over herself (her "on it" first of all), then not over them.
        for (let waited = 0; waited < HER_WAIT_MS && current() && this.deps.herBusy?.(); waited += WAIT_STEP_MS) {
          await this.wait(WAIT_STEP_MS);
        }
        for (let waited = 0; waited < WAIT_MS[item.kind] && current() && this.deps.theyTalking(); waited += WAIT_STEP_MS) {
          await this.wait(WAIT_STEP_MS);
        }
        if (!current()) {
          item.resolve(null);
          continue;
        }
        let words: string | null = null;
        try {
          words = await this.deps.say(item.note, item.aloud, item.signal);
        } catch {
          words = null;
        }
        if (!current()) {
          item.resolve(null);
          continue;
        }
        if (words) {
          const now = this.now();
          if (item.kind === 'nudge') this.lastNudgeAt = now;
          if (item.kind === 'comment') {
            this.lastCommentAt = now;
            this.commentTimes.push(now);
          }
          if (item.about) this.said = [...this.said, { about: item.about.slice(0, 280), signal: item.signal }].slice(-MAX_RECENT);
        }
        item.resolve(words);
      }
    } finally {
      if (gen === this.generation) this.speaking = false;
    }
  }
}
