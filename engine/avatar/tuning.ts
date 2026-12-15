/**
 * A person's own touch to how a 2D avatar shows her feelings: for each of the
 * app's 11 emotions, a few face parts set to their own values in place of the
 * stage's table (`expressionFor` in pro2dPose.ts). Kept per person and per
 * avatar on the Worker (`/v1/pro2d/avatars/{slug}/tuning`), and sent to the
 * stage as a `tuning` command.
 *
 * Pure, and shared by the stage page and the app, so it is tested without
 * either.
 */
import { BODY_RANGES, TUNING_RANGES } from '../core/contract/tuning.ts';
import { EMOTIONS, type Emotion } from '../lib/voiceProtocol.ts';

/**
 * The face parts that can be tuned and the body values a person may set, with
 * the range of each. The Worker clamps to the same table
 * (core/contract/tuning.ts).
 */
export { BODY_RANGES, TUNING_RANGES };

export type TuningKey = keyof typeof TUNING_RANGES;
export const TUNING_KEYS = Object.keys(TUNING_RANGES) as TuningKey[];

/** One emotion's tuned parts. */
export type EmotionTuning = Partial<Record<TuningKey, number>>;
/** Every tuned emotion. An emotion not in it shows as the table has it. */
export type FaceTuning = Partial<Record<Emotion, EmotionTuning>>;

function isTuningKey(key: string): key is TuningKey {
  return Object.prototype.hasOwnProperty.call(TUNING_RANGES, key);
}

function isEmotionName(name: string): name is Emotion {
  return (EMOTIONS as readonly string[]).includes(name);
}

/** One value as kept: inside its range, to 3 decimals. */
export function clampTuning(key: TuningKey, value: number): number {
  const [low, high] = TUNING_RANGES[key];
  const inside = Math.min(high, Math.max(low, value));
  return Math.round(inside * 1000) / 1000;
}

/**
 * A tuning as it may be used, from anything (the Worker's answer, a stage
 * command): known emotions and keys only, finite numbers, each clamped;
 * an emotion left with nothing tuned is dropped.
 */
export function cleanTuning(raw: unknown): FaceTuning {
  const out: FaceTuning = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [emotion, parts] of Object.entries(raw as Record<string, unknown>)) {
    if (!isEmotionName(emotion) || !parts || typeof parts !== 'object' || Array.isArray(parts)) continue;
    const tuned: EmotionTuning = {};
    for (const [key, value] of Object.entries(parts as Record<string, unknown>)) {
      if (!isTuningKey(key) || typeof value !== 'number' || !Number.isFinite(value)) continue;
      tuned[key] = clampTuning(key, value);
    }
    if (Object.keys(tuned).length) out[emotion] = tuned;
  }
  return out;
}

/** The tuning with one emotion's parts put in its place (none: that emotion as the table has it). */
export function withEmotionTuning(tuning: FaceTuning, emotion: Emotion, parts: EmotionTuning | null): FaceTuning {
  const next: FaceTuning = { ...tuning };
  delete next[emotion];
  if (parts) {
    const clean = cleanTuning({ [emotion]: parts })[emotion];
    if (clean) next[emotion] = clean;
  }
  return next;
}

/**
 * `over` on top of `base`, emotion by emotion and part by part (unsaved
 * changes over what is kept), cleaned and clamped.
 */
export function mergeTuning(base: FaceTuning | null | undefined, over: FaceTuning | null | undefined): FaceTuning {
  const merged: Record<string, EmotionTuning> = {};
  for (const emotion of EMOTIONS) {
    const parts = { ...(base?.[emotion] ?? {}), ...(over?.[emotion] ?? {}) };
    if (Object.keys(parts).length) merged[emotion] = parts;
  }
  return cleanTuning(merged);
}

// --- the body ------------------------------------------------------------------------------

export type BodyKey = keyof typeof BODY_RANGES;
export type BodyTuning = Partial<Record<BodyKey, number>>;

/** One body value as kept: inside its range, to 3 decimals. */
export function clampBody(key: BodyKey, value: number): number {
  const [low, high] = BODY_RANGES[key];
  return Math.round(Math.min(high, Math.max(low, value)) * 1000) / 1000;
}

/** Known body keys with finite numbers, each clamped. */
export function cleanBody(raw: unknown): BodyTuning {
  const out: BodyTuning = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of Object.keys(BODY_RANGES) as BodyKey[]) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = clampBody(key, value);
  }
  return out;
}

/** All a person has set for one avatar: her feelings' faces, and her body. */
export interface AvatarTuning {
  emotions: FaceTuning;
  body: BodyTuning;
}

export const NO_TUNING: AvatarTuning = { emotions: {}, body: {} };

/** The same, written the same way whatever order it was built in, body and all. */
export function avatarTuningKey(tuning: AvatarTuning | null | undefined): string {
  if (!tuning) return '';
  const body = cleanBody(tuning.body);
  return `${tuningKey(tuning.emotions)}|${body.breastBounce ?? ''}`;
}

/** The same tuning, written the same way whatever order it was built in: to tell a change from none. */
export function tuningKey(tuning: FaceTuning | null | undefined): string {
  if (!tuning) return '';
  const clean = cleanTuning(tuning);
  return JSON.stringify(
    EMOTIONS.filter((e) => clean[e]).map((e) => [e, TUNING_KEYS.filter((k) => clean[e]![k] !== undefined).map((k) => [k, clean[e]![k]])]),
  );
}
