/**
 * Messages between the app and the avatar WebView.
 *
 * This is the whole contract a renderer has to honour. The app never knows
 * whether a 2D character, a VRM or the stand-in is on screen, so a new
 * renderer only has to speak this.
 */
import type { AvatarFormat, AvatarMapping, AvatarRig } from '../core/contract/avatars.ts';
import type { Emotion } from '../lib/voiceProtocol';
import type { LoadIdentity, RendererKind, StageExpression, StageLoad } from './drawn.ts';
import type { Point, Region, Regions, TouchPose } from './touch.ts';
import type { BodyTuning, FaceTuning } from './tuning.ts';

export type { Emotion };

/** What the character is doing. Drives posture, not the face. */
export type StageState = 'idle' | 'listening' | 'thinking' | 'speaking';
export type AvatarZoom = 'full' | 'half' | 'face';

/** App -> stage. */
export type StageCommand =
  /** Loudness of the character's voice right now, 0..1. Sent many times a second. */
  | { type: 'mouth'; level: number }
  /**
   * How she feels. `withVoice` says she is about to say something with this
   * feeling: her face then changes as her voice starts, not before it.
   */
  | { type: 'emotion'; emotion: Emotion; withVoice?: boolean }
  /**
   * Show one of the character's extra expressions (`StageExpression.id`) on
   * top of her emotion, eased in, held a few seconds, then eased out. Null
   * eases it out now. `withVoice` waits for her voice, as for an emotion. An
   * id the character on screen does not have shows nothing.
   */
  | { type: 'expression'; id: string | null; withVoice?: boolean }
  /**
   * The person's own face for some of her feelings (avatar/tuning.ts
   * `FaceTuning`), over the stage's table, part by part. Kept by the stage for
   * every avatar it loads after, until another one comes. `{}` is none.
   */
  /** `body`: the person's own body values for the avatar (`BodyTuning`); none, the model's. */
  | { type: 'tuning'; emotions: unknown; body?: unknown }
  /** A small bounce of her body, as a body poke gives, so a change to how she bounces can be seen. */
  | { type: 'bounce' }
  | { type: 'state'; state: StageState }
  | { type: 'zoom'; level: AvatarZoom }
  /**
   * Which character to show: one loaded from a URL, or (null) the one built
   * into the page. The page never chooses: it reads and draws nothing until
   * it is told, and what it is told is decided in one place (lib/stageFace.ts).
   * Said again of the character already on her way or on stage, it starts
   * nothing (avatar/loads.ts).
   */
  | StageLoad
  | { type: 'mapping'; loadId: number; mapping: AvatarMapping | null }
  /** Ask once, after loaded, for a thumbnail of the current avatar. */
  | { type: 'portrait'; loadId: number }
  /** Render one offscreen 192px portrait without disturbing the character on stage. */
  | {
      type: 'thumbnail';
      requestId: string;
      url: string | null;
      format: AvatarFormat;
      packaged?: boolean;
      grant?: string;
    }
  | { type: 'blink' }
  /** Stop drawing while the screen is not visible, to save battery. */
  | { type: 'active'; active: boolean }
  /**
   * Play a clip of the character's voice (base64 audio) and move the mouth to
   * it. It takes the place of any clip already playing. `id` comes back in the
   * `playback` events about it.
   */
  | { type: 'play'; id: string; audio: string }
  /** Stop the clip that is playing, if any. */
  | { type: 'stop' };

/** `ended` covers both running to the end and being stopped. */
export type PlaybackStatus = 'started' | 'ended' | 'failed';

export type { LoadIdentity, RendererKind, StageExpression, StageLoad } from './drawn.ts';

/** Stage -> app. */
export type StageEvent =
  | { type: 'ready'; formats: AvatarFormat[] }
  /** A 192px square JPEG data URL, at most 48 KiB including its prefix. */
  | { type: 'portrait'; loadId: number; data: string }
  /** Result of an offscreen thumbnail request (null when the model could not be captured). */
  | { type: 'thumbnail'; requestId: string; data: string | null }
  | (LoadIdentity & { type: 'loading'; fraction: number })
  /**
   * The character asked for is on stage. `url` is the one it was asked with
   * (null: the built-in one). `expressions` are her extra expressions; none for most.
   */
  | (LoadIdentity & {
      type: 'loaded';
      rig?: AvatarRig;
      mapping?: AvatarMapping;
      url?: string | null;
      renderer: RendererKind;
      expressions?: StageExpression[];
      /** A 2D model's own chest bounce (its `physicsProfile`, 1 without one). */
      breastBounce?: number;
    })
  /**
   * The character asked for with `url` could not be drawn. Whatever was on
   * stage still is, and the page shows nothing in her place by itself: what
   * to show instead is for whoever asked to say. Without `url`: the device
   * lost its graphics under the character on stage.
   */
  | (LoadIdentity & { type: 'error'; message: string; url?: string | null })
  /**
   * What became of a clip asked for with `play`. Its last word is `ended` or
   * `failed`. `started` is sent as the sound comes out of the phone, with how
   * many seconds of it there are, for captions to keep in step with.
   */
  | { type: 'playback'; id: string; status: PlaybackStatus; duration?: number }
  /**
   * She was poked (a tap or click on her): where, and how many pokes have
   * added up in the last few seconds. Nothing in the app acts on it yet.
   */
  | { type: 'poked'; region: Region; count: number }
  /** Held on her without moving (a long-press). The app may open her Avatar page. */
  | { type: 'held'; region: Region };

/** What every renderer implements. */
export interface AvatarRenderer {
  readonly kind: RendererKind;
  readonly rig?: AvatarRig;
  readonly mapping?: AvatarMapping;
  setMapping?(mapping: AvatarMapping | null): void;
  /** Mouth opening, 0 (closed) to 1 (wide), already smoothed. */
  setMouth(open: number): void;
  /** Weight of each emotion, 0..1. They cross-fade, so several can be non-zero. */
  setEmotions(weights: Readonly<Record<Emotion, number>>): void;
  /** Eyelids, 0 (open) to 1 (closed). */
  setBlink(closed: number): void;
  /** Her extra expressions, for a character that has any. */
  readonly expressions?: readonly StageExpression[];
  /** Ease towards this extra expression, or towards none. Unknown ids count as none. */
  setExpression?(id: string | null): void;
  /** The person's own face for some feelings (avatar/tuning.ts); null for the table's. */
  setTuning?(tuning: FaceTuning | null): void;
  /** The person's own body values (avatar/tuning.ts); null for the model's. */
  setBody?(body: BodyTuning | null): void;
  /** The model's own chest bounce, for a renderer that has one. */
  readonly breastBounce?: number;
  /** Where she can be touched (avatar/touch.ts), for a renderer that can be. */
  readonly touchRegions?: Regions;
  /** What part of her is under a point of the canvas (shares of its size), or null when it is not her. */
  touchAt?(fx: number, fy: number): { region: Region; point: Point } | null;
  /** Any point of the canvas in her own units (a drag may go off her). */
  pointAt?(fx: number, fy: number): Point;
  /** What being touched adds to her pose this frame. */
  setTouch?(touch: TouchPose | null): void;
  /** Advance idle motion. `time` and `delta` are in seconds. */
  update(delta: number, time: number, state: StageState): void;
  dispose(): void;
}

/**
 * A renderer that draws on a canvas of its own (2D characters), instead of
 * being an object in the shared 3D scene (avatar/scene.ts).
 */
export interface SelfDrawnAvatar extends AvatarRenderer {
  readonly canvas: HTMLCanvasElement;
  /** `width` and `height` are in CSS pixels. */
  resize(width: number, height: number, pixelRatio: number, zoom: AvatarZoom): void;
  draw(): void;
}
