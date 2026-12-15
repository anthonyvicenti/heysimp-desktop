/**
 * How a 2D (Pro2D) character holds her face, head and body at one instant.
 *
 * Pure arithmetic, with no drawing and no browser, so it can be tested. The
 * parameter names are the Live2D-style ones every Pro2D model uses.
 */
import type { Weights } from './emotions.ts';
import type { AvatarZoom, Emotion, StageState } from './protocol';
import type { Regions } from './touch.ts';
import type { FaceTuning } from './tuning.ts';

/** Parameter id -> value. The engine clamps each to the model's range. */
export type Pose = Record<string, number>;

export interface Head {
  /** Degrees. Positive yaw turns to the viewer's right, positive pitch looks up. */
  yaw: number;
  pitch: number;
  roll: number;
  /** Where the eyes look, -1..1. */
  gazeX: number;
  gazeY: number;
}

/** The part of the model that is on screen, in model units. */
export interface Frame {
  centerX: number;
  /** Top edge. Stays put when the view has to grow. */
  top: number;
  height: number;
  /** Never show less than this across, so the shoulders stay in. */
  minWidth: number;
}

export type CameraPresets = Record<string, { x?: number; y?: number; zoom?: number } | undefined>;

/** Use the head-to-toe camera when the model includes one. Portrait rigs leave room for the header. */
export function frameOf(cameras: CameraPresets | undefined, width: number, height: number): Frame {
  const full = cameras?.full;
  const preset = full ?? cameras?.upper;
  const shown = height / (preset?.zoom && preset.zoom > 0 ? preset.zoom : 1);
  const centerY = preset?.y ?? height / 2;
  return {
    centerX: preset?.x ?? width / 2,
    top: centerY - shown / 2 - (full ? 0 : shown * 0.09),
    height: shown,
    minWidth: width * (full ? 1 : 0.52),
  };
}

/** Build views in the rig's original coordinates, before resizing the drawing surface. */
export function zoomFrames(
  full: Frame,
  cameras: CameraPresets | undefined,
  canvasHeight: number,
  { face, scale }: Pick<Regions, 'face' | 'scale'>,
): Record<AvatarZoom, Frame> {
  const upper = cameras?.upper;
  // Some rigs call a chest portrait "upper". Include the waist in a half-body view.
  const upperHeight = upper?.zoom && upper.zoom > 0 ? canvasHeight / upper.zoom : 0;
  const halfHeight = cameras?.full
    ? Math.min(full.height * 0.8, Math.max(upperHeight, full.height * 0.54))
    : full.height * 0.78;
  const half = {
    centerX: upper?.x ?? full.centerX,
    top: Math.min(full.top + full.height * 0.035, face.y - halfHeight * 0.22),
    height: halfHeight,
    minWidth: Math.min(full.minWidth * 0.88, halfHeight * 0.42),
  };
  const close = cameras?.face;
  const faceHeight = Math.min(halfHeight * 0.78, close?.zoom && close.zoom > 0 ? canvasHeight / close.zoom : scale * 4.3);
  // Keep the features in frame even when the authored camera is centred on tall headgear.
  const centerY = Math.max(face.y - faceHeight * 0.1, Math.min(close?.y ?? face.y, face.y + faceHeight * 0.1));
  return {
    full,
    half,
    face: {
      centerX: close?.x ?? face.x,
      top: centerY - faceHeight / 2,
      height: faceHeight,
      minWidth: Math.min(half.minWidth * 0.8, scale * 2.8),
    },
  };
}

export interface View {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
}

/**
 * The area to draw on a screen of the given shape (width / height).
 * Tall, narrow screens would crop the shoulders: show more below instead.
 */
export function viewFor(frame: Frame, aspect: number): View {
  const shape = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const height = Math.max(frame.height, frame.minWidth / shape);
  return {
    centerX: frame.centerX,
    centerY: frame.top + height / 2,
    width: height * shape,
    height,
  };
}

export interface Expression {
  /** The closed mouth's curve: 1 smiles, -1 frowns. */
  mouthForm: number;
  /** How far the mouth hangs open when she is not speaking: an open smile, a gasp. */
  mouthOpen: number;
  eyeOpen: number;
  eyeSmile: number;
  /** How much further shut her right eye is than her left, 0..1. */
  wink: number;
  browY: number;
  /** Negative lifts the inner ends (worried), positive lowers them (cross). */
  browAngle: number;
  /** One brow up and the other down by this much. */
  browSkew: number;
  cheek: number;
  funnel: number;
  /** How the head is held, in degrees, on top of where it already is. */
  turn: number;
  pitch: number;
  tilt: number;
  /** Where the eyes rest, -1..1, on top of where they already look. */
  gazeX: number;
  gazeY: number;
}

const RESTING: Expression = {
  mouthForm: 0.08,
  mouthOpen: 0,
  eyeOpen: 1,
  eyeSmile: 0,
  wink: 0,
  browY: 0,
  browAngle: 0,
  browSkew: 0,
  cheek: 0.15,
  funnel: 0,
  turn: 0,
  pitch: 0,
  tilt: 0,
  gazeX: 0,
  gazeY: 0,
};

/**
 * The face for each emotion.
 *
 * These are numbers for controls every model has under the same names and
 * ranges, so one set serves every character: nothing here is for one model.
 *
 * On a character with a heavy fringe the brows are thin lines lost among the
 * hair's own, and the closed mouth is a short one: moved alone, as they first
 * were here, every emotion looked like the resting face. What reads on a
 * phone on any character is how far the eyes are open, an open mouth, the
 * blush, where she looks and how she holds her head, so each emotion is told
 * by those as well.
 */
const EXPRESSIONS: Record<Emotion, Partial<Expression>> = {
  neutral: {},
  happy: {
    mouthForm: 1,
    mouthOpen: 0.2,
    eyeOpen: 0.9,
    eyeSmile: 0.9,
    browY: 0.3,
    cheek: 0.6,
    tilt: 3,
  },
  excited: {
    mouthForm: 1,
    mouthOpen: 0.55,
    eyeOpen: 1.22,
    eyeSmile: 0.2,
    browY: 0.8,
    cheek: 0.8,
    pitch: 4,
  },
  relaxed: { mouthForm: 0.6, eyeOpen: 0.66, eyeSmile: 0.8, browY: 0.1, cheek: 0.3, tilt: -5 },
  curious: {
    mouthForm: 0.1,
    mouthOpen: 0.08,
    funnel: 0.3,
    eyeOpen: 1.18,
    browY: 0.5,
    browSkew: 0.5,
    turn: 4,
    tilt: 10,
  },
  playful: {
    mouthForm: 1,
    mouthOpen: 0.1,
    eyeOpen: 0.72,
    eyeSmile: 0.6,
    wink: 0.3,
    browSkew: 0.5,
    cheek: 0.4,
    turn: 6,
    tilt: -9,
  },
  shy: {
    mouthForm: 0.5,
    eyeOpen: 0.78,
    eyeSmile: 0.4,
    browY: -0.2,
    cheek: 1,
    turn: -9,
    pitch: -7,
    tilt: 4,
    gazeX: 0.7,
    gazeY: -0.5,
  },
  surprised: {
    mouthForm: -0.1,
    mouthOpen: 0.3,
    funnel: 0.9,
    eyeOpen: 1.25,
    browY: 1,
    pitch: 3,
  },
  concerned: {
    mouthForm: -0.5,
    mouthOpen: 0.06,
    eyeOpen: 1.06,
    browY: 0.3,
    browAngle: -0.9,
    cheek: 0.1,
    pitch: -3,
    tilt: 8,
  },
  sad: {
    mouthForm: -0.9,
    eyeOpen: 0.6,
    eyeSmile: 0.25,
    browY: -0.2,
    browAngle: -1,
    cheek: 0.05,
    pitch: -10,
    tilt: 4,
    gazeX: -0.2,
    gazeY: -0.8,
  },
  // Cross more than furious: a frown with narrowed eyes looked like sad, so
  // she turns her head away, flushed, and looks back out of the side of her eyes.
  angry: {
    mouthForm: -1,
    funnel: 0.4,
    eyeOpen: 0.7,
    browY: -1,
    browAngle: 1,
    cheek: 0.6,
    turn: 12,
    pitch: 3,
    tilt: -5,
    gazeX: -0.8,
  },
};

const EXPRESSION_KEYS = Object.keys(RESTING) as (keyof Expression)[];

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function clampUnit(value: number): number {
  return value < -1 ? -1 : value > 1 ? 1 : value;
}

function mix(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

/**
 * One emotion's value for one face part: the person's own (`tuning`, already
 * clamped by avatar/tuning.ts) where they set one, else the table's, else resting.
 */
function partFor(emotion: Emotion, key: keyof Expression, tuning: FaceTuning | null | undefined): number {
  const own = (tuning?.[emotion] as Partial<Record<keyof Expression, number>> | undefined)?.[key];
  if (typeof own === 'number' && Number.isFinite(own)) return own;
  return EXPRESSIONS[emotion][key] ?? RESTING[key];
}

/** One emotion's face alone, as the stage shows it (with the person's tuning, if given). */
export function faceOf(emotion: Emotion, tuning?: FaceTuning | null): Expression {
  return expressionFor({ [emotion]: 1 } as unknown as Weights, tuning);
}

const EMOTION_NAMES = Object.keys(EXPRESSIONS) as Emotion[];

/**
 * The face for a mix of emotions. Weights need not add up to one. A tuning
 * puts the person's own values in place of the table's, part by part.
 */
export function expressionFor(weights: Readonly<Weights>, tuning?: FaceTuning | null): Expression {
  const result = { ...RESTING };
  let total = 0;
  for (const emotion of EMOTION_NAMES) {
    total += Math.max(0, weights[emotion] ?? 0);
  }
  if (total <= 0) return result;
  for (const key of EXPRESSION_KEYS) {
    let value = 0;
    for (const emotion of EMOTION_NAMES) {
      const weight = Math.max(0, weights[emotion] ?? 0);
      if (weight > 0) value += weight * partFor(emotion, key, tuning);
    }
    result[key] = value / total;
  }
  return result;
}

/**
 * Where the head and eyes want to be. The caller eases towards this, so a
 * change of state is a movement and not a jump.
 */
export function headFor(state: StageState, time: number, mouth: number): Head {
  // Slow, never-repeating sway: nobody holds perfectly still.
  const sway = Math.sin(time * 0.53);
  const nod = Math.sin(time * 0.37 + 1.1);
  const lean = Math.sin(time * 0.29 + 2.3);
  switch (state) {
    case 'listening':
      // A slight tilt of the head reads as attention.
      return { yaw: sway * 1.2, pitch: 1.5 + nod * 0.6, roll: 3 + lean * 0.6, gazeX: 0, gazeY: 0 };
    case 'thinking':
      // Looking up and away, as people do when they search for words.
      return { yaw: -7 + sway, pitch: 4 + nod * 0.5, roll: 2.5, gazeX: -0.45, gazeY: 0.45 };
    case 'speaking': {
      // The head moves with the voice: a small nod on each loud syllable.
      const energy = clamp01(mouth);
      return {
        yaw: Math.sin(time * 0.9) * 2.4,
        pitch: nod * 0.8 - energy * 2.2,
        roll: Math.sin(time * 0.61 + 0.8) * 1.4,
        gazeX: 0,
        gazeY: 0,
      };
    }
    default:
      return { yaw: sway * 1.6, pitch: nod * 0.9, roll: lean * 0.8, gazeX: 0, gazeY: 0 };
  }
}

/**
 * The head as her emotion holds it: wherever it wants to be anyway, tilted,
 * lowered or turned by how she feels, with the eyes following.
 */
export function attitudeFor(
  head: Head,
  emotions: Readonly<Weights>,
  tuning?: FaceTuning | null,
  face: Expression = expressionFor(emotions, tuning),
): Head {
  return {
    yaw: head.yaw + face.turn,
    pitch: head.pitch + face.pitch,
    roll: head.roll + face.tilt,
    gazeX: clampUnit(head.gazeX + face.gazeX),
    gazeY: clampUnit(head.gazeY + face.gazeY),
  };
}

export interface PoseInput {
  /** Seconds since the stage started. */
  time: number;
  /** Mouth opening, 0 (closed) to 1 (wide), already smoothed. */
  mouth: number;
  /** Eyelids, 0 (open) to 1 (closed). */
  blink: number;
  emotions: Readonly<Weights>;
  /** Optional pre-computed blended face (avoids calling expressionFor twice per frame). */
  face?: Expression;
  /** Where the head is now (already eased towards `headFor`). */
  head: Head;
  /**
   * How far into talking she is, 0 (not) to 1 (talking). While she talks her
   * voice alone opens her mouth: an emotion's open mouth would stop it closing
   * between words.
   */
  talking?: number;
  /**
   * The model draws its mouth as one of a set of pictures (`mouthMode:
   * "sprite_swap"`), which the engine picks by hard thresholds on form and
   * funnel. Swaying those while she talks would flick between pictures (a
   * small round mouth and a big grin, several times a second), so the face's
   * own form and funnel are kept, and loudness alone opens and closes it.
   */
  spriteMouth?: boolean;
  /** The person's own values for some emotions' faces (avatar/tuning.ts), over the table's. */
  tuning?: FaceTuning | null;
}

/**
 * How far talking alone may open a drawn-mouth (sprite_swap) model's mouth.
 * Loudness reaches the stage normalised to her own recent peak
 * (avatar/stage.ts), so nearly every stressed syllable arrives near 1. The
 * engine keeps its big drawn mouths (wide "ah", laugh, wide angry, oval "oh")
 * for an opening of 0.72 to 0.82 and more, meant for rare loud peaks; at full
 * scale they showed on almost every word. Below 0.72 talking stays in the
 * everyday mouths; a feeling's own open mouth still shows between words.
 */
export const SPRITE_TALK_OPEN = 0.62;

/** The top of the Bounce scale, for the model's metadata and the person's own alike. */
export const BREAST_BOUNCE_MAX = 10;

/**
 * Up to here, Bounce is how hard the chest springs respond (the engine's
 * `breastBounceScale`). Past it their outputs would only pin at the params'
 * limits, so the rest of the scale is travel instead.
 */
export const BOUNCE_RESPONSE_MAX = 2.5;

/**
 * The most the chest's drawn movement is ever multiplied by. Travel starts
 * out as Bounce / 2.5 and eases into this ceiling, so the slider still goes
 * to 10 but the movement levels off before the mesh folds. Tested with three
 * quick pokes, travel alone: Alya's blazer turns a few triangles inside out
 * from about 2.6 (clean to 2.4); Tohru holds to 4 but squeezes some edges to
 * 4% of their length. At Bounce 10 travel is 2.36.
 */
export const BREAST_TRAVEL_MAX = 2.4;

/**
 * What a Bounce of 0..10 does: `response` (spring strength, up to 2.5) and
 * `travel` (how far the chest moves, from 1 towards BREAST_TRAVEL_MAX). Their
 * product starts out as Bounce itself, so the feel is smooth across 2.5 (same
 * value, same slope).
 */
export function bounceEffects(bounce: number): { response: number; travel: number } {
  const value = Number.isFinite(bounce) ? Math.min(BREAST_BOUNCE_MAX, Math.max(0, bounce)) : 1;
  if (value <= BOUNCE_RESPONSE_MAX) return { response: value, travel: 1 };
  // Linear travel would be value / 2.5; ease it into the ceiling (slope 1 at the start).
  const linear = value / BOUNCE_RESPONSE_MAX - 1;
  const room = BREAST_TRAVEL_MAX - 1;
  return { response: BOUNCE_RESPONSE_MAX, travel: 1 + room * Math.tanh(linear / room) };
}

/** A keyform binding as the engine keeps it: the params it reads and an optional scale. */
interface TravelBinding {
  params: readonly string[];
  scale?: number;
}

/** The bindings travel multiplies, with each one's own scale from the model. */
const travelBindings = new WeakMap<object, { binding: TravelBinding; base: number }[]>();

function bindingsOf(holder: unknown): TravelBinding[] {
  const list = holder && typeof holder === 'object' ? (holder as { bindings?: unknown }).bindings : null;
  return Array.isArray(list) ? (list as TravelBinding[]) : [];
}

/**
 * The deformation bindings the engine reads only from the breast springs'
 * sideways and up-down outputs (its `group: 'breast'` spring2d chains, not
 * their squash): on meshes (vertex and path bindings) and deformers. Their keyforms are deltas over rest, so a bigger
 * `scale` moves the chest further, the same as extrapolating them, while
 * leaving her at rest where she was. Bindings that read any other param are
 * left alone, and so are opacity and draw order (a fade is not travel).
 * Looked up once per loaded model.
 */
export function breastTravelBindings(engine: object): { binding: TravelBinding; base: number }[] {
  const known = travelBindings.get(engine);
  if (known) return known;
  const parts = engine as { physicsChains?: unknown; meshes?: unknown; deformers?: unknown };
  const breast = new Set<string>();
  for (const chain of Array.isArray(parts.physicsChains) ? parts.physicsChains : []) {
    // Only spring2d chains (they have a squash spring) are scaled by breastBounceScale.
    if (!chain || chain.group !== 'breast' || !('omegaSq' in chain) || !Array.isArray(chain.outputs)) continue;
    // Squash is shape, not travel: scaled up, it folds the chest's triangles flat (tested to 10).
    for (const out of chain.outputs) if (typeof out?.param === 'string' && out.type !== 'squash') breast.add(out.param);
  }
  const found: { binding: TravelBinding; base: number }[] = [];
  const consider = (binding: TravelBinding) => {
    if (!Array.isArray(binding?.params) || binding.params.length === 0) return;
    if (!binding.params.every((p) => breast.has(p))) return;
    found.push({ binding, base: typeof binding.scale === 'number' ? binding.scale : 1 });
  };
  if (breast.size > 0) {
    for (const mesh of Array.isArray(parts.meshes) ? parts.meshes : []) {
      for (const b of Array.isArray(mesh?.vertexBindings) ? mesh.vertexBindings : []) consider(b);
      for (const b of bindingsOf(mesh?.pathDeformer)) consider(b);
    }
    if (parts.deformers instanceof Map) for (const d of parts.deformers.values()) for (const b of bindingsOf(d)) consider(b);
  }
  travelBindings.set(engine, found);
  return found;
}

/** How far the chest moves: each breast-only binding at its own scale times `travel`. */
export function setBreastTravel(engine: object, travel: number): void {
  for (const { binding, base } of breastTravelBindings(engine)) binding.scale = base * travel;
}

/**
 * How strongly the model's chest chain (its spring chains in the "breast"
 * group, fed by ParamBodyBounce) follows a bounce: the model file's own
 * `physicsProfile.breastBounce`, clamped to 0..10; 1 (the engine's own) when
 * the file has none or it does not read. Only ever from the model file.
 */
export function breastBounceOf(model: unknown): number {
  const profile = model && typeof model === 'object' ? (model as Record<string, unknown>).physicsProfile : null;
  const value = profile && typeof profile === 'object' ? (profile as Record<string, unknown>).breastBounce : null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  return Math.min(BREAST_BOUNCE_MAX, Math.max(0, value));
}

/**
 * The chest bounce she is drawn with: the person's own for this avatar if
 * they set one, else the model file's, else 1. Clamped to 0..10.
 */
export function bounceScaleFor(personal: number | null | undefined, model: unknown): number {
  if (typeof personal === 'number' && Number.isFinite(personal)) {
    return Math.min(BREAST_BOUNCE_MAX, Math.max(0, personal));
  }
  return breastBounceOf(model);
}

/**
 * Set on every load (and when the person's value changes), so nothing is kept
 * from another model: the springs' strength, and how far the chest may move.
 */
export function applyPhysicsProfile(
  engine: { breastBounceScale: number },
  model: unknown,
  personal: number | null = null,
): void {
  const { response, travel } = bounceEffects(bounceScaleFor(personal, model));
  engine.breastBounceScale = response;
  setBreastTravel(engine, travel);
}

export function poseFor({
  time,
  mouth,
  blink,
  emotions,
  face: givenFace,
  head,
  talking = 0,
  spriteMouth = false,
  tuning = null,
}: PoseInput): Pose {
  const face = givenFace ?? expressionFor(emotions, tuning);
  const talkOpen = spriteMouth ? clamp01(mouth) * SPRITE_TALK_OPEN : clamp01(mouth);
  const open = Math.max(talkOpen, face.mouthOpen * (1 - clamp01(talking)));
  const lids = 1 - clamp01(blink);
  // Loudness says how far the mouth opens, not which vowel it is. Drifting
  // between a wide shape and a rounded one avoids a mouth that only flaps.
  const rounded = 0.5 + 0.5 * Math.sin(time * 7.3) * Math.sin(time * 2.9 + 1.3);
  const speaking = clamp01(clamp01(mouth) * 2.5);

  return {
    ParamAngleX: head.yaw,
    ParamAngleY: head.pitch,
    ParamAngleZ: head.roll,
    ParamBodyAngleX: head.yaw * 0.22,
    ParamBodyAngleZ: head.roll * 0.2,
    ParamBreath: 0.5 + 0.5 * Math.sin(time * 1.85),

    ParamEyeLOpen: face.eyeOpen * lids,
    ParamEyeROpen: face.eyeOpen * (1 - clamp01(face.wink)) * lids,
    ParamEyeLSmile: face.eyeSmile,
    ParamEyeRSmile: face.eyeSmile,
    ParamEyeBallX: head.gazeX,
    ParamEyeBallY: head.gazeY,

    ParamBrowLY: face.browY + face.browSkew,
    ParamBrowRY: face.browY - face.browSkew,
    ParamBrowLAngle: face.browAngle,
    ParamBrowRAngle: face.browAngle,
    ParamCheek: face.cheek,

    ParamMouthOpenY: open,
    ParamJawOpen: open * 0.8,
    ParamMouthForm: spriteMouth ? face.mouthForm : mix(face.mouthForm, mix(0.45, -0.25, rounded), 0.6 * speaking),
    ParamMouthFunnel: spriteMouth
      ? face.funnel
      : Math.max(face.funnel * (1 - speaking), rounded * 0.7 * clamp01(mouth)),
  };
}

/** Move `from` towards `to`, covering most of the gap in about `seconds`. */
export function ease(from: number, to: number, delta: number, seconds: number): number {
  if (seconds <= 0) return to;
  return from + (to - from) * (1 - Math.exp(-Math.max(0, delta) / seconds));
}
