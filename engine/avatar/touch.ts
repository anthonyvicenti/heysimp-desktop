/**
 * Touching her: a poke (a tap or a click on her), a drag (a finger or the
 * mouse held down on her and moved), and, with a mouse, her eyes following
 * the pointer while it is over her.
 *
 * - A poke's reaction depends on where it lands (head and face, a cheek, the
 *   body) and on how many came in the last few seconds: one is a start, two
 *   to four a giggle, five or more a pout that calms down after.
 * - The head flinches away from the poke and springs back past where it was;
 *   a poke on the body bounces her.
 * - While she talks a poke still moves her, but smaller and without any
 *   change to her face: her voice and her feelings stay hers.
 * - A drag turns her eyes and head towards the finger; one on the body
 *   sways her, and on release she springs back with a wobble.
 * - A press anywhere else on the stage turns her eyes and head to it: held,
 *   she follows it; let go, she keeps glancing there a moment, then looks back.
 *
 * Pure: no browser, no drawing. The stage turns pointer events into calls
 * here and puts the result over the pose each frame (`withTouch`).
 */
import type { Emotion } from '../lib/voiceProtocol.ts';
import type { Pose } from './pro2dPose.ts';

export type Region = 'head' | 'cheek' | 'body';

export interface Point {
  x: number;
  y: number;
}

/** Where her head, cheeks and body are, in the model's own units (y down). */
export interface Regions {
  /** Between the eyes and the mouth: what a poke flinches away from. */
  face: Point;
  /** The eyes' distance apart: the size of everything else. */
  scale: number;
  head: { cx: number; cy: number; rx: number; ry: number };
  cheeks: { cx: number; cy: number; r: number }[];
  body: { x0: number; x1: number; y0: number; y1: number };
}

/** The part of the model on screen (avatar/pro2dPose.ts `View`). */
export interface ViewBox {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
}

function numberAt(value: unknown, index: number): number | null {
  if (!Array.isArray(value)) return null;
  const n = value[index];
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function pointOf(value: unknown): Point | null {
  const x = numberAt(value, 0);
  const y = numberAt(value, 1);
  return x === null || y === null ? null : { x, y };
}

/** Regions laid out around a face at `face`, with the eyes `scale` apart. */
export function regionsAround(face: Point, scale: number, eyeY: number, mouthY: number): Regions {
  const d = scale;
  return {
    face,
    scale: d,
    // From the top of the hair to the chin, ear to ear.
    head: { cx: face.x, cy: eyeY - 0.15 * d, rx: 1.3 * d, ry: 1.65 * d },
    // Below the outer corners of the eyes, beside the mouth.
    cheeks: [
      { cx: face.x - 0.5 * d, cy: (eyeY + mouthY) / 2 + 0.1 * d, r: 0.3 * d },
      { cx: face.x + 0.5 * d, cy: (eyeY + mouthY) / 2 + 0.1 * d, r: 0.3 * d },
    ],
    // Neck down, shoulder to shoulder.
    body: { x0: face.x - 2.6 * d, x1: face.x + 2.6 * d, y0: mouthY + 0.45 * d, y1: mouthY + 9 * d },
  };
}

/**
 * Her regions from the model's own landmarks (the eyes' and the mouth's
 * centres, which every built model has), or, without them, from the framed
 * view: the face a third of the way down, as the "upper" camera frames her.
 */
export function regionsFor(landmarks: unknown, framed: { centerX: number; top: number; height: number }): Regions {
  const marks = landmarks && typeof landmarks === 'object' ? (landmarks as Record<string, unknown>) : {};
  const eyeR = pointOf((marks.eyeR as Record<string, unknown> | undefined)?.eye_center);
  const eyeL = pointOf((marks.eyeL as Record<string, unknown> | undefined)?.eye_center);
  const mouth = marks.mouth as Record<string, unknown> | undefined;
  const mouthX = typeof mouth?.lip_cx === 'number' ? mouth.lip_cx : null;
  const mouthY = typeof mouth?.lip_cy === 'number' ? mouth.lip_cy : null;
  if (eyeR && eyeL && mouthY !== null && Math.abs(eyeL.x - eyeR.x) > 1) {
    const eyeY = (eyeR.y + eyeL.y) / 2;
    const x = mouthX ?? (eyeR.x + eyeL.x) / 2;
    return regionsAround({ x, y: (eyeY + mouthY) / 2 }, Math.abs(eyeL.x - eyeR.x), eyeY, mouthY);
  }
  const d = framed.height * 0.12;
  const eyesAt = framed.top + framed.height * 0.3;
  const mouthAt = eyesAt + 0.65 * d;
  return regionsAround({ x: framed.centerX, y: (eyesAt + mouthAt) / 2 }, d, eyesAt, mouthAt);
}

/** A point on screen, as a share of the canvas across and down (0..1), in the model's units. */
export function screenToModel(fx: number, fy: number, view: ViewBox): Point {
  return { x: view.centerX + (fx - 0.5) * view.width, y: view.centerY + (fy - 0.5) * view.height };
}

/** Which part of her is at `p`: a cheek before the rest of the head; null when it is not on her. */
export function regionAt(regions: Regions, p: Point): Region | null {
  for (const cheek of regions.cheeks) {
    if (Math.hypot(p.x - cheek.cx, p.y - cheek.cy) <= cheek.r) return 'cheek';
  }
  const { head, body } = regions;
  const nx = (p.x - head.cx) / head.rx;
  const ny = (p.y - head.cy) / head.ry;
  if (nx * nx + ny * ny <= 1) return 'head';
  if (p.x >= body.x0 && p.x <= body.x1 && p.y >= body.y0 && p.y <= body.y1) return 'body';
  return null;
}

// --- how many pokes, and what she makes of them ------------------------------------------

/** Pokes this close together add up. */
export const POKE_WINDOW_SECONDS = 3;

export type PokeReaction = 'surprised' | 'shy' | 'giggle' | 'pout';

/** Counts the pokes of the last few seconds and says what the newest one makes her do. */
export class PokeCounter {
  private times: number[] = [];

  poke(now: number, region: Region): { count: number; reaction: PokeReaction } {
    this.times = this.times.filter((t) => now - t < POKE_WINDOW_SECONDS);
    this.times.push(now);
    const count = this.times.length;
    return { count, reaction: reactionFor(count, region) };
  }

  /** Pokes still adding up at `now`. */
  count(now: number): number {
    return this.times.filter((t) => now - t < POKE_WINDOW_SECONDS).length;
  }
}

/** One is a start (shy, on a cheek); two to four a giggle; five or more a pout. */
export function reactionFor(count: number, region: Region): PokeReaction {
  if (count >= 5) return 'pout';
  if (count >= 2) return 'giggle';
  return region === 'cheek' ? 'shy' : 'surprised';
}

/** How long each reaction's face lasts, in seconds. */
export const REACTION_SECONDS: Record<PokeReaction, number> = {
  surprised: 1.5,
  shy: 1.5,
  giggle: 1.3,
  pout: 3.5,
};

/** The feeling a reaction shows. */
export const REACTION_EMOTION: Record<PokeReaction, Emotion> = {
  surprised: 'surprised',
  shy: 'shy',
  giggle: 'happy',
  pout: 'angry',
};

/** Her face at `t` seconds into a reaction: the feeling's weight, eyes squeezed, a laugh. */
export interface ReactionFace {
  emotion: Emotion | null;
  /** 0..1: how far the feeling shows over hers. */
  weight: number;
  /** 0..1: eyes shut by the poke (a flinch; a giggle's closed eyes). */
  squeeze: number;
  /** 0..1: a laughing mouth, opening and closing. */
  laugh: number;
}

export function reactionFace(reaction: PokeReaction, t: number, talking: boolean): ReactionFace {
  const none: ReactionFace = { emotion: null, weight: 0, squeeze: 0, laugh: 0 };
  const length = REACTION_SECONDS[reaction];
  if (talking || t < 0 || t >= length) return none;
  // In fast, out slower.
  const weight = Math.min(1, t / 0.12) * Math.min(1, (length - t) / 0.4);
  // The eyes squeeze shut for a moment as the poke lands.
  const flinch = t < 0.22 ? 1 - t / 0.22 : 0;
  if (reaction === 'giggle') {
    return {
      emotion: 'happy',
      weight,
      squeeze: Math.max(flinch, 0.85 * weight),
      laugh: weight * (0.35 + 0.35 * Math.abs(Math.sin(t * Math.PI * 5))),
    };
  }
  return { emotion: REACTION_EMOTION[reaction], weight, squeeze: flinch, laugh: 0 };
}

// --- what a pointer is doing ---------------------------------------------------------------

export type PointerKind = 'mouse' | 'touch' | 'pen';

/** One pointer event, as the stage reads it: CSS pixels on the canvas, seconds. */
export interface PointerSample {
  id: number;
  kind: PointerKind;
  x: number;
  y: number;
  t: number;
  /** Buttons held (a mouse moving with none held is hovering). */
  buttons: number;
}

/** After a press off her is let go, she keeps looking there this long. */
export const GLANCE_SECONDS = 1.5;
/** Further than this and a press is a drag, not a poke. */
export const DRAG_PIXELS = 12;
/** Held longer than this without moving, a press is not a poke. */
export const POKE_MAX_SECONDS = 0.6;
/** Held this long on her without moving, a press is a long-press (the app may open her Avatar page). */
export const HOLD_SECONDS = 0.6;

export type GestureAction =
  | { type: 'none' }
  /** Pressed on her: the stage keeps the pointer (pointer capture) until it is let go. */
  | { type: 'capture' }
  | { type: 'poke'; x: number; y: number; region: Region }
  | { type: 'drag'; startX: number; startY: number; x: number; y: number; region: Region }
  /** A drag let go. */
  | { type: 'release' }
  /** Held on her without moving (a long-press): no poke follows when it is let go. */
  | { type: 'hold'; region: Region }
  /** A mouse over the canvas with no button held; null coordinates when it is not over her. */
  | { type: 'hover'; x: number | null; y: number | null }
  /** Pressed (and held, moving) off her: she looks there. The stage keeps the pointer until it is let go. */
  | { type: 'look'; x: number; y: number }
  /** That press let go: she glances there a moment more. */
  | { type: 'lookEnd' };

const NONE: GestureAction = { type: 'none' };

/**
 * Turns one pointer's events into pokes, drags, looks and (for a mouse only) hover.
 * A press that does not start on her never pokes or drags her: she only looks at it.
 */
export class PointerGesture {
  private pressed: {
    id: number;
    x: number;
    y: number;
    t: number;
    region: Region;
    dragging: boolean;
    held: boolean;
  } | null = null;
  /** A press off her, by its pointer: she looks where it is. */
  private looking: number | null = null;

  /**
   * Asked once the press has lasted `HOLD_SECONDS` (the stage sets a timer):
   * still down on her, not moved, it is a long-press.
   */
  hold(id: number, t: number): GestureAction {
    const pressed = this.pressed;
    if (!pressed || pressed.id !== id || pressed.dragging || pressed.held || t - pressed.t < HOLD_SECONDS) {
      return NONE;
    }
    pressed.held = true;
    return { type: 'hold', region: pressed.region };
  }

  get active(): boolean {
    return this.pressed !== null || this.looking !== null;
  }

  down(sample: PointerSample, region: Region | null): GestureAction {
    if (this.pressed || this.looking !== null) return NONE;
    if (!region) {
      this.looking = sample.id;
      return { type: 'look', x: sample.x, y: sample.y };
    }
    this.pressed = { id: sample.id, x: sample.x, y: sample.y, t: sample.t, region, dragging: false, held: false };
    return { type: 'capture' };
  }

  move(sample: PointerSample, over: Region | null): GestureAction {
    if (this.looking !== null) {
      return sample.id === this.looking ? { type: 'look', x: sample.x, y: sample.y } : NONE;
    }
    const pressed = this.pressed;
    if (pressed) {
      if (sample.id !== pressed.id) return NONE;
      if (!pressed.dragging && Math.hypot(sample.x - pressed.x, sample.y - pressed.y) < DRAG_PIXELS) return NONE;
      // Once it was a long-press, it stays one: no drag either.
      if (pressed.held) return NONE;
      pressed.dragging = true;
      return { type: 'drag', startX: pressed.x, startY: pressed.y, x: sample.x, y: sample.y, region: pressed.region };
    }
    // Following the pointer is for a mouse over her; a finger is never "hovering".
    if (sample.kind !== 'mouse' || sample.buttons !== 0) return NONE;
    return over ? { type: 'hover', x: sample.x, y: sample.y } : { type: 'hover', x: null, y: null };
  }

  up(sample: PointerSample): GestureAction {
    if (this.looking !== null) {
      if (sample.id !== this.looking) return NONE;
      this.looking = null;
      return { type: 'lookEnd' };
    }
    const pressed = this.pressed;
    if (!pressed || sample.id !== pressed.id) return NONE;
    this.pressed = null;
    if (pressed.dragging) return { type: 'release' };
    if (pressed.held || sample.t - pressed.t > POKE_MAX_SECONDS) return NONE;
    return { type: 'poke', x: pressed.x, y: pressed.y, region: pressed.region };
  }

  /** The system took the pointer away (a scroll, another app): a drag ends, a poke never happened. */
  cancel(sample: Pick<PointerSample, 'id'>): GestureAction {
    if (this.looking !== null) {
      if (sample.id !== this.looking) return NONE;
      this.looking = null;
      return { type: 'lookEnd' };
    }
    const pressed = this.pressed;
    if (!pressed || sample.id !== pressed.id) return NONE;
    this.pressed = null;
    return pressed.dragging ? { type: 'release' } : NONE;
  }

  /** The mouse left the canvas. */
  leave(sample: Pick<PointerSample, 'kind'>): GestureAction {
    return sample.kind === 'mouse' && !this.active ? { type: 'hover', x: null, y: null } : NONE;
  }
}

// --- springs -----------------------------------------------------------------------------

export interface Spring {
  value: number;
  velocity: number;
}

/** A spring loose enough to overshoot once or twice before it settles. */
export const SPRING = { stiffness: 140, damping: 9 } as const;

/**
 * One step of a damped spring pulled towards `target`, never past ±`limit`
 * (she never bends further than looks right). Long steps are taken in small
 * pieces so a slow frame cannot make it fly off.
 */
export function stepSpring(
  spring: Spring,
  target: number,
  dt: number,
  limit: number,
  stiffness: number = SPRING.stiffness,
  damping: number = SPRING.damping,
): Spring {
  let { value, velocity } = spring;
  let left = Math.max(0, Math.min(dt, 0.25));
  while (left > 0) {
    const h = Math.min(left, 1 / 120);
    velocity += (stiffness * (target - value) - damping * velocity) * h;
    value += velocity * h;
    if (value > limit) {
      value = limit;
      velocity = Math.min(0, velocity);
    } else if (value < -limit) {
      value = -limit;
      velocity = Math.max(0, velocity);
    }
    left -= h;
  }
  return { value, velocity };
}

// --- all of it, frame by frame ------------------------------------------------------------

/** How far each part may be moved by touch, at most. */
export const TOUCH_LIMITS = { yaw: 22, pitch: 14, roll: 14, bodyX: 9, bodyZ: 10 } as const;

/** What touch adds to her pose this frame. */
export interface TouchPose {
  /** Degrees, added to the head's angles and the body's. */
  yaw: number;
  pitch: number;
  roll: number;
  bodyX: number;
  bodyZ: number;
  /** A little bounce of the body, -1..1, and a shrug of the shoulders, 0..1. */
  bounce: number;
  shoulders: number;
  /** Where the eyes look while she follows a finger or the pointer, and how much (0..1). */
  gazeX: number;
  gazeY: number;
  gaze: number;
  /** A reaction's face over hers. */
  face: ReactionFace;
}

export const STILL: TouchPose = {
  yaw: 0,
  pitch: 0,
  roll: 0,
  bodyX: 0,
  bodyZ: 0,
  bounce: 0,
  shoulders: 0,
  gazeX: 0,
  gazeY: 0,
  gaze: 0,
  face: { emotion: null, weight: 0, squeeze: 0, laugh: 0 },
};

type Axis = keyof typeof TOUCH_LIMITS;
const AXES = Object.keys(TOUCH_LIMITS) as Axis[];

const clampUnit = (v: number) => (v < -1 ? -1 : v > 1 ? 1 : v);

/** Kicks, in degrees a second, that a poke gives: away from where it landed. */
const FLINCH = { yaw: 210, pitch: 140, roll: 150, body: 110 } as const;

export class Toucher {
  private springs: Record<Axis, Spring> = {
    yaw: { value: 0, velocity: 0 },
    pitch: { value: 0, velocity: 0 },
    roll: { value: 0, velocity: 0 },
    bodyX: { value: 0, velocity: 0 },
    bodyZ: { value: 0, velocity: 0 },
  };
  private readonly counter = new PokeCounter();
  private reaction: { kind: PokeReaction; since: number; side: number } | null = null;
  private bounceSince = -1;
  private bounceSize = 0;
  private drag: { start: Point; at: Point; region: Region } | null = null;
  private hovering: Point | null = null;
  /** Where a press off her is (or was): looked at while held, and until `lookUntil` after. */
  private lookPoint: Point | null = null;
  private lookHeld = false;
  private lookUntil = -1;
  private regions: Regions;

  constructor(regions: Regions) {
    this.regions = regions;
  }

  setRegions(regions: Regions): void {
    this.regions = regions;
  }

  /** A tap on her at `p` (model units). Returns how many have added up, and what it made her do. */
  poke(p: Point, region: Region, now: number, talking: boolean): { count: number; reaction: PokeReaction } {
    const result = this.counter.poke(now, region);
    const { face, scale } = this.regions;
    // -1..1: where the poke landed against the middle of her face.
    const side = clampUnit((p.x - face.x) / scale);
    const height = clampUnit((p.y - face.y) / scale);
    const size = talking ? 0.45 : 1;
    if (region === 'body') {
      this.springs.bodyZ.velocity += -side * FLINCH.body * size;
      this.springs.bodyX.velocity += -side * FLINCH.body * 0.5 * size;
    } else {
      // Away from the finger: turned, tipped and tilted from it.
      this.springs.yaw.velocity += -side * FLINCH.yaw * size;
      this.springs.pitch.velocity += height * FLINCH.pitch * size;
      this.springs.roll.velocity += side * FLINCH.roll * size;
    }
    // Two or three quick bobs: the giggle, or a poke on the body.
    if (region === 'body' || result.reaction === 'giggle') {
      this.bounceSince = now;
      this.bounceSize = size * (result.reaction === 'giggle' ? 1 : 0.7);
    }
    // While she talks her face stays hers.
    this.reaction = talking ? null : { kind: result.reaction, since: now, side: side || 1 };
    return result;
  }

  /** Just the bob a body poke gives, with no face and no count: to show how she bounces. */
  bounce(now: number): void {
    // A slider dragged asks many times a second: let each bob play out a while first.
    if (this.bounceSince >= 0 && now - this.bounceSince < 0.4) return;
    this.bounceSince = now;
    this.bounceSize = 0.7;
  }

  /** A finger (or the mouse) held on her and moved: at `p`, from where it went down. */
  dragTo(start: Point, p: Point, region: Region): void {
    this.drag = { start, at: p, region };
  }

  /** Let go: she springs back from wherever the drag left her. */
  release(): void {
    this.drag = null;
  }

  /** A press off her, at `p`: she looks there while it is held. */
  lookAt(p: Point): void {
    this.lookPoint = p;
    this.lookHeld = true;
  }

  /** That press let go at `now`: she glances there GLANCE_SECONDS more. */
  lookEnd(now: number): void {
    this.lookHeld = false;
    this.lookUntil = now + GLANCE_SECONDS;
  }

  private looking(now: number): Point | null {
    if (!this.lookPoint) return null;
    if (this.lookHeld || now < this.lookUntil) return this.lookPoint;
    this.lookPoint = null;
    return null;
  }

  /** The mouse over her (null: not over her). Never for a finger. */
  hover(p: Point | null): void {
    this.hovering = p;
  }

  get dragging(): boolean {
    return this.drag !== null;
  }

  step(dt: number, now: number, talking: boolean): TouchPose {
    const { face, scale } = this.regions;
    const targets: Record<Axis, number> = { yaw: 0, pitch: 0, roll: 0, bodyX: 0, bodyZ: 0 };
    let gazeX = 0;
    let gazeY = 0;
    let gaze = 0;

    const look = this.drag ? null : this.looking(now);
    const follow = this.drag?.at ?? look ?? this.hovering;
    if (follow) {
      // Eyes first, the head a little after them; with a mouse over her, gently.
      const gentle = this.drag || look ? 1 : 0.35;
      gazeX = clampUnit((follow.x - face.x) / (2.5 * scale));
      gazeY = clampUnit(-(follow.y - face.y) / (2.5 * scale));
      gaze = gentle;
      targets.yaw = gazeX * 14 * gentle;
      targets.pitch = gazeY * 9 * gentle;
    }
    if (this.drag && this.drag.region === 'body') {
      // Pushed about by the body: she sways with the finger, head tilting the other way.
      const dx = (this.drag.at.x - this.drag.start.x) / scale;
      const dy = (this.drag.at.y - this.drag.start.y) / scale;
      targets.bodyZ = clampUnit(-dx / 2.5) * TOUCH_LIMITS.bodyZ;
      targets.bodyX = clampUnit(dx / 3) * TOUCH_LIMITS.bodyX;
      targets.roll = clampUnit(dx / 3) * 8;
      targets.pitch += clampUnit(-dy / 3) * 5;
    }
    // A pout: head turned away from the pokes for a while.
    const reaction = this.reaction;
    const t = reaction ? now - reaction.since : 0;
    if (reaction && reaction.kind === 'pout' && t < REACTION_SECONDS.pout && !talking) {
      targets.yaw += -reaction.side * 13;
      targets.roll += -reaction.side * 4;
    }

    for (const axis of AXES) {
      this.springs[axis] = stepSpring(this.springs[axis], targets[axis], dt, TOUCH_LIMITS[axis]);
    }

    // Two or three fast little bobs, with the shoulders.
    let bounce = 0;
    let shoulders = 0;
    const bt = now - this.bounceSince;
    if (this.bounceSince >= 0 && bt >= 0 && bt < 0.75) {
      const envelope = 1 - bt / 0.75;
      bounce = Math.sin(bt * Math.PI * 2 * 4) * envelope * this.bounceSize;
      shoulders = Math.abs(Math.sin(bt * Math.PI * 2 * 4)) * envelope * this.bounceSize;
    } else if (this.bounceSince >= 0 && bt >= 0.75) {
      this.bounceSince = -1;
    }

    const faceNow = reaction ? reactionFace(reaction.kind, t, talking) : STILL.face;
    if (reaction && t >= REACTION_SECONDS[reaction.kind]) this.reaction = null;

    return {
      yaw: this.springs.yaw.value,
      pitch: this.springs.pitch.value,
      roll: this.springs.roll.value,
      bodyX: this.springs.bodyX.value,
      bodyZ: this.springs.bodyZ.value,
      bounce,
      shoulders,
      gazeX,
      gazeY,
      gaze,
      face: faceNow,
    };
  }

  /** Nothing moving and nothing showing: no need to touch the pose. */
  get settled(): boolean {
    return (
      !this.drag &&
      !this.hovering &&
      !this.lookPoint &&
      !this.reaction &&
      this.bounceSince < 0 &&
      AXES.every((a) => Math.abs(this.springs[a].value) < 0.01 && Math.abs(this.springs[a].velocity) < 0.01)
    );
  }
}

/**
 * Her feelings' weights with a reaction's face over them by its weight: hers
 * fade back as it goes. A new object; hers are left as they were.
 */
export function withReaction<T extends Readonly<Record<Emotion, number>>>(weights: T, face: ReactionFace): T {
  if (!face.emotion || face.weight <= 0) return weights;
  const w = Math.min(1, face.weight);
  const out = { ...weights } as Record<Emotion, number>;
  for (const name of Object.keys(out) as Emotion[]) out[name] = out[name] * (1 - w);
  out[face.emotion] = (out[face.emotion] ?? 0) + w;
  return out as T;
}

/**
 * The pose with touch on it: the head's and body's angles moved, the eyes
 * following, squeezed shut by a flinch, a bounce and a shrug. Parameters a
 * model lacks are ignored by the engine.
 */
export function withTouch(pose: Pose, touch: TouchPose): Pose {
  const out: Pose = { ...pose };
  const add = (id: string, by: number) => {
    out[id] = (out[id] ?? 0) + by;
  };
  add('ParamAngleX', touch.yaw);
  add('ParamAngleY', touch.pitch);
  add('ParamAngleZ', touch.roll);
  add('ParamBodyAngleX', touch.bodyX);
  add('ParamBodyAngleZ', touch.bodyZ);
  if (touch.bounce !== 0) {
    add('ParamBodyBounce', touch.bounce);
    add('ParamAngleY', touch.bounce * 3);
  }
  if (touch.shoulders !== 0) add('ParamShoulderLift', touch.shoulders);
  if (touch.gaze > 0) {
    const mix = (id: string, to: number) => {
      out[id] = (out[id] ?? 0) * (1 - touch.gaze) + to * touch.gaze;
    };
    mix('ParamEyeBallX', touch.gazeX);
    mix('ParamEyeBallY', touch.gazeY);
  }
  const open = 1 - Math.max(0, Math.min(1, touch.face.squeeze));
  if (open < 1) {
    out.ParamEyeLOpen = (out.ParamEyeLOpen ?? 1) * open;
    out.ParamEyeROpen = (out.ParamEyeROpen ?? 1) * open;
  }
  return out;
}
