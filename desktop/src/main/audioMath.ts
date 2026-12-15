/**
 * Pure audio constants, helpers, and worker message types shared between
 * hearing.ts, hearingWorker.ts, and voices.ts — breaking the 3-way circular
 * import so hearingWorker.js stays tiny and free of main-process code.
 */

export const SAMPLE_RATE = 16_000;
/** Less speech than this in a line is too little to tell who it was. */
export const MIN_SPEECH_SECONDS = 1;
const FRAME = SAMPLE_RATE / 50;
const QUIET_RMS = 0.003;

export type ToWorker =
  | { type: 'load'; dir: string }
  | { type: 'voices'; file: string }
  | { type: 'hear'; seq: number; stream: number; samples: Float32Array; keepAudio: boolean }
  | { type: 'restart'; seq: number; stream: number };

export interface HeardLine {
  text: string;
  isFinal: boolean;
  /** Only finished lines from the call carry sound. */
  audio?: Float32Array;
  /** Null with too little speech, absent with no speaker model loaded. */
  print?: Float32Array | null;
}

export type FromWorker =
  | { type: 'loaded' }
  | { type: 'voices-loaded' }
  | { type: 'failed'; what: 'load' | 'voices'; message: string }
  | { type: 'heard'; seq: number; lines: HeardLine[] };

export function tidy(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function level(audio: Float32Array, at: number): number {
  let sum = 0;
  for (let i = at; i < at + FRAME; i++) sum += audio[i]! * audio[i]!;
  return Math.sqrt(sum / FRAME);
}

/** A 280 ms pause between words in the call mix, shorter than the recogniser's endpoint. */
export function quietBetween(audio: Float32Array, from: number, to: number): number | null {
  let quiet = 0;
  for (let at = Math.max(0, from); at + FRAME <= to; at += FRAME) {
    quiet = level(audio, at) < QUIET_RMS ? quiet + FRAME : 0;
    if (quiet >= SAMPLE_RATE * 0.28) return at + FRAME - quiet / 2;
  }
  return null;
}

/** Trim quiet ends but keep the softer sounds inside words intact for the speaker model. */
export function speechOnly(audio: Float32Array, minSpeechSeconds = 0): Float32Array {
  const levels: number[] = [];
  for (let at = 0; at + FRAME <= audio.length; at += FRAME) levels.push(level(audio, at));
  if (!levels.length) return new Float32Array(0);
  // Only clearly voiced frames count toward the minimum, even inside the trimmed span.
  const loud = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.9)]!;
  const floor = Math.max(QUIET_RMS, loud * 0.15);
  const voiced = levels.filter((rms) => rms >= floor).length;
  if (!voiced || voiced * FRAME < minSpeechSeconds * SAMPLE_RATE) return new Float32Array(0);
  const first = levels.findIndex((rms) => rms >= QUIET_RMS);
  const last = levels.findLastIndex((rms) => rms >= QUIET_RMS);
  return audio.subarray(first * FRAME, (last + 1) * FRAME);
}
