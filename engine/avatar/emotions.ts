/**
 * How strongly each emotion shows on the character's face at one instant.
 *
 * Pure arithmetic, shared by every kind of character (2D, 3D, the stand-in),
 * so it can be tested without a browser.
 */
import { DEFAULT_EMOTION, EMOTIONS, type Emotion } from '../lib/voiceProtocol.ts';

/** Weight of each emotion, 0..1. They cross-fade, so several can be non-zero. */
export type Weights = Record<Emotion, number>;

/** A new feeling is shown in full for this long, so the change is seen. */
export const FULL_SECONDS = 4;
/**
 * Then it eases off to this share of itself, the rest being her resting face.
 * In a call a feeling lasts until her next reply: nobody holds a gasp, or a
 * wide open smile, through the whole of someone else's turn.
 */
export const SETTLED = 0.55;
const SETTLE_SECONDS = 2;
/**
 * A feeling that comes with something she is about to say waits for her voice,
 * so that her face and the sound change together. Not for longer than this:
 * if the voice never comes, the face still does.
 */
export const VOICE_WAIT_SECONDS = 4;

/** Whether a face that has waited `seconds` for her voice should show now. */
export function faceIsDue(seconds: number, voiceHeard: boolean): boolean {
  return voiceHeard || !(seconds < VOICE_WAIT_SECONDS);
}

/** One emotion showing and nothing else. */
export function wearing(emotion: Emotion = DEFAULT_EMOTION): Weights {
  const weights = {} as Weights;
  for (const name of EMOTIONS) weights[name] = name === emotion ? 1 : 0;
  return weights;
}

/** Where each weight is heading once `worn` has been her emotion for `seconds`. */
export function goalsFor(worn: Emotion, seconds: number): Weights {
  const goals = wearing(worn);
  if (worn === DEFAULT_EMOTION) return goals;
  const settling = Math.min(1, Math.max(0, (seconds - FULL_SECONDS) / SETTLE_SECONDS));
  const strength = 1 - (1 - SETTLED) * settling;
  goals[worn] = strength;
  goals[DEFAULT_EMOTION] = 1 - strength;
  return goals;
}
