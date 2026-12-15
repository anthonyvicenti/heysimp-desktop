/**
 * Extra expressions on a 2D (Pro2D) character: faces her model was built with
 * beyond the fixed emotions (a cold glare, starry eyes, a side-eye...), each
 * listed in the model's `customExpressions` with a pose and an overlay
 * parameter (`ParamExpr_<id>`) that draws its marks (shadows, sparkles).
 *
 * One at a time is asked for. Its weight eases in, and the others' out, the
 * way the desktop booth does it (image2dmodel/avatar-experiments/booth); it
 * is held a few seconds and then eases out by itself. Its pose is blended on
 * top of the emotion's, so she still talks and blinks through it.
 *
 * Pure arithmetic, with no drawing and no browser, so it can be tested.
 */
import { validControlId } from '../core/contract/avatarMapping.ts';
import type { Pose } from './pro2dPose.ts';
import type { StageExpression } from './protocol';

/** How long an expression stays once shown, unless another (or none) is asked for first. */
export const EXPRESSION_HOLD_SECONDS = 5;
/** Distinct occurrences of the same wink have a short open interval, even
 * if the second cue arrives while the first is still on screen. */
export const WINK_SECONDS = 0.4;
export function cueStart(now: number, current: string | null, next: string | null): number {
  return current === 'wink' && next === current ? now + 0.14 : now;
}

/** How quickly weights move: the booth's rate, most of the way in about a sixth of a second. */
const EXPRESSION_RATE = 14;
/** The booth's units for head bias are shares of these angles, in degrees. */
const YAW_DEGREES = 30;
const PITCH_DEGREES = 26;
const ROLL_DEGREES = 30;
const MAX_EXPRESSIONS = 16;
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const PARAM = /^[A-Za-z0-9_]{1,64}$/;

/** The parts of a face an extra expression may set, in the booth's terms. */
const POSE_KEYS = [
  'eyeOpen',
  'eyeSmile',
  'browY',
  'browYL',
  'browYR',
  'browAngle',
  'browAngleL',
  'browAngleR',
  'mouthForm',
  'mouthOpen',
  'mouthFunnel',
  'cheek',
  'yawBias',
  'pitchBias',
  'rollBias',
  'gazeXBias',
  'gazeYBias',
  'eyeHighlightDim',
  'irisShrink',
] as const;
type PoseKey = (typeof POSE_KEYS)[number];
export type ExpressionPose = Partial<Record<PoseKey, number>>;

/** An extra expression as the stage uses it. */
export interface CustomExpression extends StageExpression {
  /** The overlay parameter: `ParamExpr_<id>` unless the model names another. */
  param: string;
  pose: ExpressionPose;
}

/** Weight of each extra expression by id, 0..1. */
export type ExpressionWeights = Record<string, number>;

function clamp(value: number, low: number, high: number): number {
  return value < low ? low : value > high ? high : value;
}

/** The usable extra expressions of a model, from its `customExpressions`. */
export function customExpressionsOf(model: { customExpressions?: unknown }, uploaded = false): CustomExpression[] {
  const list = model.customExpressions;
  if (!Array.isArray(list)) return [];
  const out: CustomExpression[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (out.length >= MAX_EXPRESSIONS) break;
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const id = raw.id;
    if (!validControlId(id) || (!uploaded && !ID.test(id)) || seen.has(id)) continue;
    seen.add(id);
    const pose: ExpressionPose = {};
    const given = raw.pose && typeof raw.pose === 'object' ? (raw.pose as Record<string, unknown>) : {};
    for (const key of POSE_KEYS) {
      const value = given[key];
      if (typeof value === 'number' && Number.isFinite(value)) pose[key] = clamp(value, -2, 2);
    }
    const expression: CustomExpression = {
      id,
      label: typeof raw.label === 'string' ? raw.label.slice(0, 60) : id,
      param: typeof raw.param === 'string' && PARAM.test(raw.param) ? raw.param : `ParamExpr_${id}`,
      pose,
    };
    if (typeof raw.talkStyle === 'string') expression.talkStyle = raw.talkStyle.slice(0, 24);
    out.push(expression);
  }
  return out;
}

/** What the app is told of them: ids, labels and voices, nothing to draw with. */
export function toldOf(expressions: readonly CustomExpression[]): StageExpression[] {
  return expressions.map(({ id, label, talkStyle }) => (talkStyle ? { id, label, talkStyle } : { id, label }));
}

/** Whether an expression shown `seconds` ago is still held. */
export function stillHeld(seconds: number): boolean {
  return seconds >= 0 && seconds < EXPRESSION_HOLD_SECONDS;
}

/**
 * Move every weight towards 1 for `active` and 0 for the rest, over `delta`
 * seconds, as the booth does. Returns the new weights.
 */
export function stepWeights(
  weights: Readonly<ExpressionWeights>,
  expressions: readonly CustomExpression[],
  active: string | null,
  delta: number,
): ExpressionWeights {
  const alpha = 1 - Math.exp(-Math.max(0, delta) * EXPRESSION_RATE);
  const next: ExpressionWeights = {};
  for (const { id } of expressions) {
    const goal = id === active ? 1 : 0;
    const now = weights[id] ?? 0;
    next[id] = Math.abs(goal - now) < 0.002 ? goal : now + (goal - now) * alpha;
  }
  return next;
}

/** A weighted average of one part of the face over the expressions showing, and how much of it shows. */
function blendOf(
  expressions: readonly CustomExpression[],
  weights: Readonly<ExpressionWeights>,
  pick: (pose: ExpressionPose) => number | undefined,
): { amount: number; value: number } {
  let amount = 0;
  let sum = 0;
  for (const expression of expressions) {
    const weight = weights[expression.id] ?? 0;
    const value = pick(expression.pose);
    if (weight <= 0.001 || value === undefined) continue;
    amount += weight;
    sum += weight * value;
  }
  return { amount: clamp(amount, 0, 1), value: amount > 0 ? sum / amount : 0 };
}

/** The sum of one part over the expressions showing, each by its weight. */
function sumOf(
  expressions: readonly CustomExpression[],
  weights: Readonly<ExpressionWeights>,
  pick: (pose: ExpressionPose) => number | undefined,
): number {
  let sum = 0;
  for (const expression of expressions) {
    const weight = weights[expression.id] ?? 0;
    const value = pick(expression.pose);
    if (weight > 0.001 && value !== undefined) sum += weight * value;
  }
  return sum;
}

function mix(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

/**
 * `pose` (avatar/pro2dPose.ts) with the extra expressions blended over it by
 * their weights, and their overlay parameters set. `talking` (0..1) is how far
 * into talking she is: then her voice alone opens her mouth.
 */
export function withExpressions(
  pose: Readonly<Pose>,
  expressions: readonly CustomExpression[],
  weights: Readonly<ExpressionWeights>,
  talking = 0,
): Pose {
  if (!expressions.length) return { ...pose };
  const out: Pose = { ...pose };
  const at = (id: string, fallback = 0) => out[id] ?? fallback;

  const eyeOpen = blendOf(expressions, weights, (p) => p.eyeOpen);
  if (eyeOpen.amount > 0) {
    const scale = mix(1, eyeOpen.value, eyeOpen.amount);
    out.ParamEyeLOpen = clamp(at('ParamEyeLOpen', 1) * scale, 0, 1.25);
    out.ParamEyeROpen = clamp(at('ParamEyeROpen', 1) * scale, 0, 1.25);
  }
  const towards = (params: string[], pick: (pose: ExpressionPose) => number | undefined) => {
    const part = blendOf(expressions, weights, pick);
    if (part.amount <= 0) return;
    for (const param of params) out[param] = mix(at(param), part.value, part.amount);
  };
  towards(['ParamEyeLSmile', 'ParamEyeRSmile'], (p) => p.eyeSmile);
  towards(['ParamBrowLY'], (p) => p.browYL ?? p.browY);
  towards(['ParamBrowRY'], (p) => p.browYR ?? p.browY);
  towards(['ParamBrowLAngle'], (p) => p.browAngleL ?? p.browAngle);
  towards(['ParamBrowRAngle'], (p) => p.browAngleR ?? p.browAngle);
  towards(['ParamMouthForm'], (p) => p.mouthForm);
  towards(['ParamCheek'], (p) => p.cheek);

  // A gasp or an open smile at rest, never over her voice.
  const quiet = 1 - clamp(talking, 0, 1);
  const open = blendOf(expressions, weights, (p) => p.mouthOpen);
  if (open.amount > 0) {
    const rest = open.value * open.amount * quiet;
    out.ParamMouthOpenY = Math.max(at('ParamMouthOpenY'), rest);
    out.ParamJawOpen = Math.max(at('ParamJawOpen'), rest * 0.8);
  }
  const funnel = blendOf(expressions, weights, (p) => p.mouthFunnel);
  if (funnel.amount > 0) {
    out.ParamMouthFunnel = Math.max(at('ParamMouthFunnel'), funnel.value * funnel.amount * quiet);
  }

  // How she holds her head: on top of where it already is.
  const yaw = sumOf(expressions, weights, (p) => p.yawBias) * YAW_DEGREES;
  const pitch = sumOf(expressions, weights, (p) => p.pitchBias) * PITCH_DEGREES;
  const roll = sumOf(expressions, weights, (p) => p.rollBias) * ROLL_DEGREES;
  if (yaw || pitch || roll) {
    out.ParamAngleX = at('ParamAngleX') + yaw;
    out.ParamAngleY = at('ParamAngleY') + pitch;
    out.ParamAngleZ = at('ParamAngleZ') + roll;
    out.ParamBodyAngleX = at('ParamBodyAngleX') + yaw * 0.22;
    out.ParamBodyAngleZ = at('ParamBodyAngleZ') + roll * 0.2;
  }
  // Where she looks: mostly where the expression says.
  const gazeX = blendOf(expressions, weights, (p) => p.gazeXBias);
  if (gazeX.amount > 0) {
    out.ParamEyeBallX = clamp(mix(at('ParamEyeBallX'), at('ParamEyeBallX') * 0.35 + gazeX.value, gazeX.amount), -1, 1);
  }
  const gazeY = blendOf(expressions, weights, (p) => p.gazeYBias);
  if (gazeY.amount > 0) {
    out.ParamEyeBallY = clamp(mix(at('ParamEyeBallY'), at('ParamEyeBallY') * 0.35 + gazeY.value, gazeY.amount), -1, 1);
  }

  // The marks drawn over the face, each by its own weight; set every frame, so they also go.
  for (const expression of expressions) out[expression.param] = clamp(weights[expression.id] ?? 0, 0, 1);
  out.ParamEyeHighlightDim = clamp(sumOf(expressions, weights, (p) => p.eyeHighlightDim), 0, 1);
  out.ParamIrisShrink = clamp(sumOf(expressions, weights, (p) => p.irisShrink), 0, 1);
  return out;
}
