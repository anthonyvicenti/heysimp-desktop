/**
 * Previews on the 2D avatar screen: a feeling shown for a few seconds, or said
 * for a few seconds with a made-up voice so the mouth can be judged; one of
 * her extra expressions shown for as long as the stage holds it; and what the
 * stage says of itself, as the screen reads it.
 *
 * Pure, so it is tested without a phone.
 */
import { EXPRESSION_HOLD_SECONDS } from '../avatar/expressions.ts';
import type { RendererKind, StageExpression, StageState } from '../avatar/protocol';
import type { Emotion } from './voiceProtocol.ts';

/** How long a tapped feeling shows before her face goes back to neutral. */
export const EMOTION_PREVIEW_MS = 5000;
/** How long a tapped expression shows on the stage: the stage's own hold. */
export const EXPRESSION_PREVIEW_MS = EXPRESSION_HOLD_SECONDS * 1000;
/** How long a "talking" preview drives her mouth. */
export const TALK_PREVIEW_MS = 3000;
/** How often the made-up loudness is sent to the stage while she talks. */
export const TALK_STEP_MS = 40;

/**
 * A slider's value where the finger is: `x` across a track `width` wide,
 * from `min` at the left to `max` at the right, in steps of `step`.
 */
export function sliderValue(x: number, width: number, min: number, max: number, step: number): number {
  if (!(width > 0) || !Number.isFinite(x)) return min;
  const fraction = Math.min(1, Math.max(0, x / width));
  const raw = min + fraction * (max - min);
  const stepped = step > 0 ? Math.round(raw / step) * step : raw;
  return Math.round(Math.min(max, Math.max(min, stepped)) * 1000) / 1000;
}

/** Where a value sits along a slider's track, 0..1. */
export function sliderFraction(value: number, min: number, max: number): number {
  if (!(max > min) || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, (value - min) / (max - min)));
}

/** A repeatable number in [0, 1) for a whole number: each syllable's own loudness. */
function noise(n: number): number {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Loudness like speech, 0..1, at `seconds` into a preview: syllables of about
 * 0.2 s, each its own height (some stressed, near the top), in phrases of
 * 1.2 s with a 0.35 s breath between, the way a voice clip's level arrives.
 */
export function syntheticLoudness(seconds: number): number {
  if (!(seconds >= 0)) return 0;
  const PHRASE = 1.2;
  const BREATH = 0.35;
  const inPhrase = seconds % (PHRASE + BREATH);
  if (inPhrase >= PHRASE) return 0;
  const SYLLABLE = 0.2;
  const index = Math.floor(seconds / SYLLABLE);
  const within = (seconds % SYLLABLE) / SYLLABLE;
  const shape = Math.sin(Math.PI * within);
  const height = 0.35 + 0.65 * noise(index);
  return Math.max(0, Math.min(1, shape * height));
}

// --- a feeling tapped in Faces -----------------------------------------------------------------

/** A feeling being shown, or said (`talk`) with the made-up voice. `key`: when it was tapped, so the same one tapped again starts afresh. */
export interface Feeling {
  emotion: Emotion;
  talk: boolean;
  key: number;
}

/** A feeling tapped in Faces: shown, or said when "Talking" is on. */
export function tappedFeeling(emotion: Emotion, talk: boolean, now: number): Feeling {
  return { emotion, talk, key: now };
}

/** How long it holds her face: a talking one for as long as the made-up voice speaks. */
export function feelingHoldMs(feeling: Pick<Feeling, 'talk'>): number {
  return feeling.talk ? TALK_PREVIEW_MS : EMOTION_PREVIEW_MS;
}

/**
 * The feeling on her face: the one being previewed; else, with Faces open, the
 * one chosen for tuning there (so its sliders are seen on it); else neutral.
 */
export function stageEmotion(feeling: Pick<Feeling, 'emotion'> | null, facesOpen: boolean, tuned: Emotion): Emotion {
  return feeling?.emotion ?? (facesOpen ? tuned : 'neutral');
}

/** She is speaking for as long as a talking preview lasts; else as chosen under "Try her". */
export function stageStateFor(feeling: Pick<Feeling, 'talk'> | null, chosen: StageState): StageState {
  return feeling?.talk ? 'speaking' : chosen;
}

/** A clock for the made-up voice: the real one in the app, a stand-in in tests. */
export interface VoiceClock {
  now: () => number;
  setInterval: (run: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
}

const REAL_CLOCK: VoiceClock = {
  now: Date.now,
  setInterval: (run, ms) => setInterval(run, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/**
 * Drives her mouth with the made-up voice (`syntheticLoudness`), a level every
 * TALK_STEP_MS, until the function returned is called, which closes her mouth.
 */
export function madeUpVoice(setMouth: (level: number) => void, clock: VoiceClock = REAL_CLOCK): () => void {
  const startedAt = clock.now();
  const voice = clock.setInterval(() => {
    setMouth(syntheticLoudness((clock.now() - startedAt) / 1000));
  }, TALK_STEP_MS);
  return () => {
    clock.clearInterval(voice);
    setMouth(0);
  };
}

// --- one of her extra expressions, tapped ------------------------------------------------------

/** An extra expression to show on the stage. A new `key` each tap, so the same one shows afresh. */
export function expressionPreview(id: string, now: number): { id: string; key: string } {
  return { id, key: `${id}-${now}` };
}

// --- what the stage says of itself -------------------------------------------------------------

/** The stage's state (components/AvatarStage.tsx `AvatarStatus`), as far as the screen reads it. */
export type StageStatus =
  | { phase: 'starting' }
  | { phase: 'loading'; fraction: number }
  | { phase: 'ready'; renderer: RendererKind; expressions: StageExpression[]; breastBounce?: number }
  | { phase: 'fallback'; message: string };

/** The loaded avatar's own extra expressions; none until it is up. */
export function expressionsOf(status: StageStatus): StageExpression[] {
  return status.phase === 'ready' ? status.expressions : [];
}

/** A 2D avatar is up: what can be tuned in body as well as in face. */
export function isPro2d(status: StageStatus): boolean {
  return status.phase === 'ready' && status.renderer === 'pro2d';
}

/** The model's own bounce, as the stage says once it is up (1 without one, or until then). */
export function modelBounceOf(status: StageStatus): number {
  return status.phase === 'ready' ? (status.breastBounce ?? 1) : 1;
}

/** What is on the stage, or how far it has got, in a few words. */
export function describeStage(status: StageStatus): string {
  switch (status.phase) {
    case 'starting':
      return 'Starting…';
    case 'loading':
      return `Loading model… ${Math.round(status.fraction * 100)}%`;
    case 'ready':
      if (status.renderer === 'vrm') return 'VRM model';
      return status.renderer === 'pro2d' ? '2D character' : 'Stand-in character';
    case 'fallback':
      return `${status.message} Showing the stand-in character.`;
  }
}
