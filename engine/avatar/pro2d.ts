/**
 * 2D character renderer (Pro2D: layered artwork bent by a rig, drawn with
 * WebGL2 on a canvas of its own).
 *
 * The engine in pro2d/ does the drawing. This file decides what the character
 * does: it turns the stage's mouth level, emotions, blink and state, and any
 * extra expression of the model's own (avatar/expressions.ts), into the
 * engine's parameters every frame.
 */
import type { AvatarMapping } from '../core/contract/avatarMapping.ts';
import { parameterValue, RigDriver } from './matcher.ts';
import { pro2dRig } from './pro2dRig.ts';
import { Pro2DEngine } from './pro2d/pro2d-engine.js';
import { type Weights, wearing } from './emotions.ts';
import {
  type CustomExpression,
  customExpressionsOf,
  type ExpressionWeights,
  stepWeights,
  toldOf,
  withExpressions,
} from './expressions.ts';
import {
  applyPhysicsProfile,
  attitudeFor,
  breastBounceOf,
  ease,
  expressionFor,
  type CameraPresets,
  frameOf,
  type Frame,
  type Head,
  headFor,
  poseFor,
  viewFor,
  zoomFrames,
} from './pro2dPose';
import type { AvatarZoom, SelfDrawnAvatar, StageExpression, StageState } from './protocol';
import { textureBaseFor } from './pro2dTextures.ts';
import {
  type Point,
  type Region,
  type Regions,
  regionAt,
  regionsFor,
  screenToModel,
  type TouchPose,
  type ViewBox,
  withTouch,
} from './touch.ts';
import type { BodyTuning, FaceTuning } from './tuning.ts';

/** A character as scripts/build-avatar.mjs builds it into the page. */
export interface Pro2dCharacter {
  /** The model file, as the Pro2D pipeline exports it. */
  model: Pro2dModel;
  /** Texture path in the model -> image URL (a `data:` URL when built in). */
  textures: Record<string, string>;
}

interface Pro2dModel {
  cameraPresets?: CameraPresets;
  customExpressions?: unknown;
  /** "sprite_swap": the mouth is drawn as one of a set of pictures, picked by form and funnel. */
  mouthMode?: unknown;
  [key: string]: unknown;
}

export interface Pro2dLoadOptions {
  signal?: AbortSignal;
  /** Keep the WebGL drawing buffer intact for immediate offscreen thumbnail readback. */
  preserveDrawingBuffer?: boolean;
  /** Load only meshes and multi-view textures visible in the neutral resting pose. */
  portraitOnly?: boolean;
}

function restingPortraitParams(model: Pro2dModel): Record<string, number> {
  const emotions = wearing();
  const face = expressionFor(emotions, null);
  const pose = poseFor({
    time: 0,
    mouth: 0,
    blink: 0,
    emotions,
    face,
    head: { yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0 },
    talking: 0,
    spriteMouth: model.mouthMode === 'sprite_swap',
    tuning: null,
  });
  const custom = customExpressionsOf(model, false);
  return custom.length ? withExpressions(pose, custom, {}, 0) : pose;
}

/** Head turns follow a little behind the eyes, as they do on a person. */
const HEAD_SECONDS = 0.16;
const EYE_SECONDS = 0.06;
/** How quickly an emotion's open mouth gives way to her voice, and comes back. */
const TALKING_SECONDS = 0.12;

export class Pro2dAvatar implements SelfDrawnAvatar {
  readonly kind = 'pro2d' as const;

  private readonly frames: Record<AvatarZoom, Frame>;
  private mouth = 0;
  private blink = 0;
  private emotions: Readonly<Weights> = wearing();
  /** 0 when she is not talking, 1 when she is, eased between the two. */
  private talking = 0;
  private head: Head = { yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0 };
  /** The model's extra expressions (avatar/expressions.ts), the one asked for, and how far each shows. */
  private readonly custom: CustomExpression[];
  private driver?: RigDriver;
  private readonly legacy: readonly StageExpression[];
  private readonly driven = new Set<string>();
  get rig() { return this.driver?.rig; }
  get mapping() { return this.driver?.mapping; }
  get expressions() { return this.driver?.expressions ?? this.legacy; }

  setMapping(mapping: AvatarMapping | null): void {
    if (this.driver) this.driver = new RigDriver(this.driver.rig, mapping);
  }
  private expression: string | null = null;
  private expressionWeights: ExpressionWeights = {};
  /** The mouth is a set of pictures, not a shape (avatar/pro2dPose.ts `spriteMouth`). */
  private readonly spriteMouth: boolean;
  /** The person's own values for how she shows some feelings (avatar/tuning.ts). */
  private tuning: FaceTuning | null = null;

  private constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly engine: Pro2DEngine,
    model: Pro2dModel,
    mapping?: AvatarMapping | null,
  ) {
    // The engine reads the size of the model here before `resize` changes it.
    const full = frameOf(model.cameraPresets, engine.canvasWidth, engine.canvasHeight);
    canvas.classList.toggle('full-body', !!model.cameraPresets?.full);
    this.custom = customExpressionsOf(model, mapping !== undefined);
    if (mapping !== undefined) {
      // An uploaded overlay must not take over her procedural controls.
      this.custom = this.custom.filter((c) => !/^Param(?:Mouth|Jaw|Eye|Brow|Angle)/.test(c.param));
    }
    this.legacy = toldOf(this.custom);
    if (mapping !== undefined) {
      this.driver = new RigDriver(pro2dRig(model, engine.paramDefs.values(), this.custom), mapping);
    }
    this.spriteMouth = model.mouthMode === 'sprite_swap';
    // How strongly her chest follows a bounce: the model file's own say (1 without one).
    applyPhysicsProfile(engine, model);
    this.profile = { physicsProfile: model.physicsProfile };
    this.breastBounce = breastBounceOf(model);
    const portrait = frameOf({ upper: model.cameraPresets?.upper }, engine.canvasWidth, engine.canvasHeight);
    this.touchRegions = regionsFor(model.landmarks, portrait);
    this.frames = zoomFrames(full, model.cameraPresets, engine.canvasHeight, this.touchRegions);
    this.view = viewFor(full, 1);
  }

  /** The model file's own physics profile, for the person's values to be set over. */
  private readonly profile: unknown;
  /** The model's own chest bounce (1 without one): what the person's value starts from. */
  readonly breastBounce: number;

  /** The person's own body values for this avatar ({} or null: the model's). */
  setBody(body: BodyTuning | null): void {
    applyPhysicsProfile(this.engine, this.profile, body?.breastBounce ?? null);
  }

  /** Where her head, cheeks and body are, for touch (avatar/touch.ts). */
  readonly touchRegions: Regions;
  /** The part of the model on the canvas now. */
  private view: ViewBox;
  /** What touch adds to her pose this frame, if anything. */
  private touch: TouchPose | null = null;

  /** What is under a point of the canvas (shares of its width and height), if it is her. */
  touchAt(fx: number, fy: number): { region: Region; point: Point } | null {
    const point = screenToModel(fx, fy, this.view);
    const region = regionAt(this.touchRegions, point);
    return region ? { region, point } : null;
  }

  /** The point under a share of the canvas, in model units, on her or not (a drag goes off her). */
  pointAt(fx: number, fy: number): Point {
    return screenToModel(fx, fy, this.view);
  }

  setTouch(touch: TouchPose | null): void {
    this.touch = touch;
  }

  static async load(
    character: Pro2dCharacter,
    mapping?: AvatarMapping | null,
    options?: Pro2dLoadOptions,
  ): Promise<Pro2dAvatar> {
    const canvas = Pro2dAvatar.createCanvas(options?.preserveDrawingBuffer ?? false);
    const engine = new Pro2DEngine(canvas);
    try {
      const portraitParams = options?.portraitOnly ? restingPortraitParams(character.model) : null;
      await engine.loadModel(character.model, '', character.textures, '', {
        signal: options?.signal ?? null,
        portraitParams,
      });
      return new Pro2dAvatar(canvas, engine, character.model, mapping);
    } catch (error) {
      engine.gl.getExtension('WEBGL_lose_context')?.loseContext();
      throw error;
    }
  }

  /** Load a remote Pro2D bundle (`.../model.json` + sibling `layers/*.png`). */
  static async loadFromUrl(
    modelUrl: string,
    onProgress?: (fraction: number) => void,
    signal?: AbortSignal,
    options?: Pro2dLoadOptions,
  ): Promise<Pro2dAvatar> {
    const activeSignal = signal ?? options?.signal;
    onProgress?.(0.1);
    const response = await fetch(modelUrl, { mode: 'cors', signal: activeSignal });
    if (!response.ok) {
      throw new Error(`Could not fetch 2D character (${response.status}).`);
    }
    const model = (await response.json()) as Pro2dModel;
    onProgress?.(0.35);
    const textureBaseUrl = textureBaseFor(modelUrl, model);
    const assetHash = typeof model.assetHash === 'string' ? model.assetHash : '';
    const textureQuery = assetHash ? `v=${encodeURIComponent(assetHash)}` : '';

    const canvas = Pro2dAvatar.createCanvas(options?.preserveDrawingBuffer ?? false);
    const engine = new Pro2DEngine(canvas);
    try {
      const portraitParams = options?.portraitOnly ? restingPortraitParams(model) : null;
      await engine.loadModel(model, textureBaseUrl, null, textureQuery, {
        signal: activeSignal ?? null,
        portraitParams,
      });
      onProgress?.(1);
      return new Pro2dAvatar(canvas, engine, model);
    } catch (error) {
      engine.gl.getExtension('WEBGL_lose_context')?.loseContext();
      throw error;
    }
  }

  private static createCanvas(preserveDrawingBuffer = false): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    // The engine asks for a context that keeps every finished frame readable,
    // which costs a copy per frame on a phone. A canvas only ever has one
    // context, so asking first, without that, decides it (except for one-shot
    // offscreen thumbnails where `preserveDrawingBuffer` guarantees readback).
    const context = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      stencil: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer,
      powerPreference: 'high-performance',
    });
    if (!context) throw new Error('This device cannot draw the 2D character.');
    return canvas;
  }

  resize(width: number, height: number, pixelRatio: number, zoom: AvatarZoom): void {
    this.canvas.width = Math.max(1, Math.round(width * pixelRatio));
    this.canvas.height = Math.max(1, Math.round(height * pixelRatio));
    // The engine stretches a square of the model over the canvas. Telling it
    // the area to draw has the screen's shape keeps the character's proportions.
    const view = viewFor(this.frames[zoom], width / height);
    this.view = view;
    this.engine.canvasWidth = view.width;
    this.engine.canvasHeight = view.height;
    this.engine.setCamera(view.centerX, view.centerY, 1);
  }

  setMouth(open: number): void {
    this.mouth = open;
  }

  setEmotions(weights: Readonly<Weights>): void {
    this.emotions = weights;
  }

  setBlink(closed: number): void {
    this.blink = closed;
  }

  setExpression(id: string | null): void {
    this.expression = id !== null && this.expressions.some((e) => e.id === id) ? id : null;
  }

  setTuning(tuning: FaceTuning | null): void {
    this.tuning = tuning && Object.keys(tuning).length ? tuning : null;
  }

  update(delta: number, time: number, state: StageState): void {
    const driven = this.driver?.step(delta, this.emotions, this.expression, state === 'speaking' || this.mouth > 0.02,
      this.mouth, this.blink, true);
    const face = expressionFor(this.emotions, this.tuning);
    const target = attitudeFor(headFor(state, time, this.mouth), this.emotions, this.tuning, face);
    this.talking = ease(this.talking, state === 'speaking' ? 1 : 0, delta, TALKING_SECONDS);
    this.head.yaw = ease(this.head.yaw, target.yaw, delta, HEAD_SECONDS);
    this.head.pitch = ease(this.head.pitch, target.pitch, delta, HEAD_SECONDS);
    this.head.roll = ease(this.head.roll, target.roll, delta, HEAD_SECONDS);
    this.head.gazeX = ease(this.head.gazeX, target.gazeX, delta, EYE_SECONDS);
    this.head.gazeY = ease(this.head.gazeY, target.gazeY, delta, EYE_SECONDS);
    let pose = poseFor({
      time,
      mouth: this.mouth,
      blink: this.driver?.winking ? 0 : this.blink,
      emotions: this.emotions,
      face,
      head: this.head,
      talking: this.talking,
      spriteMouth: this.spriteMouth,
      tuning: this.tuning,
    });
    if (this.custom.length) {
      // An extra expression goes over the emotion's face, eased in and out.
      if (driven) {
        for (const c of this.custom) this.expressionWeights[c.id] = driven.get(c.id) ?? 0;
      } else {
        this.expressionWeights = stepWeights(this.expressionWeights, this.custom, this.expression, delta);
      }
      pose = withExpressions(pose, this.custom, this.expressionWeights, this.talking);
    }
    if (driven && this.driver) {
      // Restore the previous override's default when a cue ends or is remapped.
      for (const c of this.driver.rig.controls) {
        if (c.kind !== 'parameter') continue;
        const weight = driven.get(c.id);
        if (weight !== undefined) {
          if (c.group === 'mouth' && this.talking > 0.1 && !this.driver.mapping.overrides.mouth) continue;
          pose[c.id] = parameterValue(c, weight);
          this.driven.add(c.id);
        } else if (this.driven.delete(c.id)) pose[c.id] ??= c.default;
      }
    }
    // Poked or held: on top of everything else, so it is always seen.
    if (this.touch) pose = withTouch(pose, this.touch);
    for (const id in pose) this.engine.setParam(id, pose[id]);
    // Hair, clothes and the rest of the physics follow from the pose.
    this.engine.update(delta);
  }

  draw(): void {
    this.engine.render();
  }

  dispose(): void {
    this.canvas.remove();
    // The engine has no teardown of its own. Giving up the context frees the
    // textures at once instead of whenever the page is next collected.
    this.engine.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
