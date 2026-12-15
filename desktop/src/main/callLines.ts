/**
 * Turn the call's single mixed audio stream into lines. Kroko can keep adding
 * words to the same result across several speakers. Leave it decoding with
 * that context, but hand off finished prefixes, each with just its own sound.
 */
import { type HeardLine, quietBetween, SAMPLE_RATE, speechOnly, tidy } from './audioMath';

/** No more than this much call audio can go into a single voice print. */
const MAX_LINE = 6 * SAMPLE_RATE;
const WINDOW = 1.2 * SAMPLE_RATE;
/** Short neighbouring windows need a clearer difference than whole lines. */
const CHANGE = 0.32;
/** Give a possible handoff a moment to find the clearest split near it. */
const SETTLE = 0.8 * SAMPLE_RATE;

/** Kroko's word pieces and their times in seconds relative to the recogniser's last reset. */
export interface Recognition {
  text: string;
  tokens?: string[];
  timestamps?: number[];
  start_time?: number;
}

interface Boundary {
  /** Word starting the next line and the corresponding sample in the buffer. */
  token: number;
  at: number;
  sentence: boolean;
}

type Embed = (audio: Float32Array) => Float32Array | null;

export class CallLines {
  private readonly audio = new Float32Array(MAX_LINE);
  private used = 0;
  /** Absolute sample index of the start of the buffer, even across recogniser resets. */
  private start = 0;
  private resetAt = 0;
  /** Already delivered from the recogniser's current cumulative result. */
  private firstToken = 0;
  private delivered = 0;
  private readonly scores = new Map<number, number>();

  get room(): number {
    return MAX_LINE - this.used;
  }

  /** True if the recogniser should reset too. A normal speaker change leaves it running. */
  add(samples: Float32Array, result: Recognition, endpoint: boolean, embed: Embed | null, out: HeardLine[]): boolean {
    this.audio.set(samples, this.used);
    this.used += samples.length;
    const text = tidy(result.text);
    const { tokens, timestamps } = result;
    if (tokens && timestamps && tokens.length === timestamps.length && tokens.length > 1
        && timestamps.every(Number.isFinite) && tidy(tokens.join('')) === text) {
      const origin = result.start_time === undefined ? this.resetAt : Math.round(result.start_time * SAMPLE_RATE);
      for (;;) {
        const cut = this.boundary(tokens, timestamps, origin, endpoint, embed);
        if (!cut) break;
        const prefix = tidy(tokens.slice(0, cut.token).join(''));
        out.push({ text: prefix.slice(this.delivered).trim(), audio: this.take(cut.at), isFinal: true });
        this.firstToken = cut.token;
        this.delivered = prefix.length;
      }
    }
    // Also bound calls when there is no timing information or no usable word break.
    const final = endpoint || this.room === 0;
    const rest = text.slice(this.delivered).trim();
    if (final) {
      const audio = this.take(this.used);
      this.resetAt = this.start;
      this.firstToken = 0;
      this.delivered = 0;
      out.push({ text: rest, isFinal: true, ...(rest ? { audio } : {}) });
    } else {
      out.push({ text: rest, isFinal: false });
    }
    return final;
  }

  private take(count: number): Float32Array {
    const part = this.audio.slice(0, count);
    this.audio.copyWithin(0, count, this.used);
    this.used -= count;
    this.start += count;
    this.scores.clear();
    return part;
  }

  private boundary(tokens: string[], times: number[], origin: number, endpoint: boolean, embed: Embed | null): Boundary | null {
    let change: Boundary | null = null;
    let best = CHANGE;
    let fallback: Boundary | null = null;
    let lastChecked = 0;
    const full = this.room === 0;
    const sample = (i: number) => origin + Math.round(times[i]! * SAMPLE_RATE) - this.start;
    for (let i = this.firstToken + 1; i < tokens.length; i++) {
      if (!/^\s+\S/.test(tokens[i]!)) continue;
      const sentence = /[.!?]$/.test(tokens[i - 1]!);
      const previous = sample(i - 1);
      const next = sample(i);
      if (!Number.isFinite(next) || next <= 0 || next > this.used || previous < 0 || previous > next) continue;
      // The model emits pieces a little after their sound, especially punctuation.
      const spoken = sentence && i > 1 ? sample(i - 2) : previous;
      const pause = quietBetween(this.audio, spoken - 0.2 * SAMPLE_RATE, next);
      const at = pause ?? Math.round((previous + next) / 2 - (sentence ? 0.22 : 0.15) * SAMPLE_RATE);
      if (at <= 0 || at >= this.used) continue;
      const here = { token: i, at, sentence };
      if (change && at > change.at + SETTLE) break;
      if (pause !== null) return here;
      // At the cap leave enough of the next line to compare voices, preferring
      // a nearby sentence end. No need for a forced split on a natural endpoint.
      if (full && !endpoint && at <= MAX_LINE - WINDOW) {
        if (!fallback?.sentence || at > fallback.at + SAMPLE_RATE || sentence) fallback = here;
      }
      if (!embed || at < WINDOW || at + WINDOW > this.used) continue;
      // Compare a word break at most once, skipping very close neighbours.
      if (!sentence && at - lastChecked < SAMPLE_RATE * 0.15) continue;
      lastChecked = at;
      let score = this.scores.get(i);
      if (score === undefined) {
        score = similarity(this.audio.subarray(at - WINDOW, at), this.audio.subarray(at, at + WINDOW), embed);
        this.scores.set(i, score);
      }
      // Prefer punctuation when two nearby breaks both indicate a change.
      if (sentence && score < CHANGE) score -= 0.12;
      if (score < best) {
        change = here;
        best = score;
      }
    }
    // Decoding advances in batches. Seeing enough audio is not enough if the
    // decoder has yet to give us the words around the likely handoff.
    if (change) {
      const settled = this.used >= change.at + WINDOW + SETTLE && sample(times.length - 1) >= change.at + SETTLE;
      if (endpoint || full || settled) return change;
    }
    return fallback;
  }
}

/** Compare the surrounding voices without keeping speculative prints or labelling silence. */
function similarity(left: Float32Array, right: Float32Array, embed: Embed): number {
  if (!speechOnly(left, 0.5).length || !speechOnly(right, 0.5).length) return 1;
  const a = embed(left);
  const b = embed(right);
  if (!a || !b || a.length !== b.length) return 1;
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    aa += a[i]! ** 2;
    bb += b[i]! ** 2;
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 1;
}
