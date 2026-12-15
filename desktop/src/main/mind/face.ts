/**
 * Her face while she follows along: a passing reaction to one line (free cues),
 * then back to the mood of what's going on (from attention's decisions).
 */
import { MOODS, type Mood } from '../../../shared/prompts.ts';
import { reactionTo } from './cues';

/** A reaction to one line shows this long, then she goes back to the mood. */
export const REACTION_MS = 6_000;
/** Reactions no closer together than this, so her face doesn't flicker. */
const REACTION_GAP_MS = 2_500;

export class Face {
  private base: Mood = 'neutral';
  private lastReactionAt = -Infinity;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: { mood: (m: Mood) => void; now?: () => number }) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** A line heard: a passing face, if its words call for one. */
  react(text: string, name: string): void {
    const reaction = reactionTo(text, name);
    const now = this.now();
    if (!reaction || now - this.lastReactionAt < REACTION_GAP_MS) return;
    this.lastReactionAt = now;
    this.deps.mood(reaction);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.deps.mood(this.base);
    }, REACTION_MS);
  }

  /** The mood of what's going on; shown at once unless a reaction is up (it goes back to this). */
  setBase(mood: string | undefined): void {
    if (!mood || !(MOODS as readonly string[]).includes(mood)) return;
    this.base = mood as Mood;
    if (!this.timer) this.deps.mood(this.base);
  }

  /** Back to a resting face (nothing followed any more). */
  reset(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.base = 'neutral';
    this.lastReactionAt = -Infinity;
    this.deps.mood('neutral');
  }
}
