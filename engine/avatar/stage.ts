/**
 * The avatar stage: everything that runs inside the AvatarStage WebView.
 *
 * Bundled into one self-contained HTML page by scripts/build-avatar.mjs, with
 * the app's 2D character built in. A host can also request a public builder
 * model or a single authorized private package.
 *
 * Opened in a desktop browser (no React Native around it), the page can be
 * driven from the URL for development, e.g. `#demo=1`,
 * `#emotion=happy&mouth=0.6&state=speaking&vrm=https://...`,
 * `#emotion=shy&worn=10` to see an emotion once it has eased off, or
 * `#state=speaking&play=reply.mp3` to hear a clip and watch the mouth follow it.
 */
import * as THREE from 'three';

import { StageFace } from '../lib/stageFace.ts';
import { EMOTIONS } from '../lib/voiceProtocol.ts';
import { faceIsDue, goalsFor, wearing } from './emotions.ts';
import { cueStart, stillHeld, WINK_SECONDS } from './expressions.ts';
import { formatFor, Loads } from './loads.ts';
import { readPackage, withPro2dPackage } from './package.ts';
import { VRMUtils } from '@pixiv/three-vrm';
import { PlaceholderAvatar } from './placeholder';
import { Pro2dAvatar, type Pro2dCharacter } from './pro2d';
import type {
  AvatarRenderer,
  LoadIdentity,
  StageLoad,
  AvatarZoom,
  Emotion,
  SelfDrawnAvatar,
  StageCommand,
  StageEvent,
  StageState,
} from './protocol';
import { type SceneAvatar, SceneView } from './scene';
import { portraitRequested, stagePortrait } from './stagePortrait.ts';
import {
  type GestureAction,
  HOLD_SECONDS,
  PointerGesture,
  type PointerSample,
  Toucher,
  withReaction,
} from './touch.ts';
import { type BodyTuning, cleanBody, cleanTuning, type FaceTuning } from './tuning.ts';
import { VoicePlayer } from './voicePlayer';
import { loadVrm, VrmAvatar } from './vrm';

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(message: string): void };
    __avatar?: { handle(command: StageCommand): void };
  }
}

const STATES: StageState[] = ['idle', 'listening', 'thinking', 'speaking'];

/** Where scripts/build-avatar.mjs puts the built-in character. */
const BUILT_IN_ELEMENT = 'builtin-character';
/** Drawing more pixels than this per CSS pixel costs battery for nothing visible. */
const MAX_PIXEL_RATIO = 2;
const EMOTION_FADE_SECONDS = 0.35;
const MOUTH_ATTACK_SECONDS = 0.045;
const MOUTH_RELEASE_SECONDS = 0.09;
/** If the app stops sending levels (track ended, app paused), close the mouth. */
const MOUTH_STALE_SECONDS = 0.3;
const BLINK_SECONDS = 0.14;
/** How long to count frames before noting the frame rate in the console. */
const FRAME_RATE_SAMPLE_SECONDS = 5;

/** Opened by itself, the page is its own host: what it reports goes here (see `alone`). */
let ownHost: ((event: StageEvent) => void) | null = null;

function post(event: StageEvent): void {
  if (window.ReactNativeWebView) {
    window.ReactNativeWebView.postMessage(JSON.stringify(event));
  } else {
    if (event.type !== 'portrait' && event.type !== 'thumbnail') console.log('[avatar]', JSON.stringify(event)); // Desktop development.
    ownHost?.(event);
  }
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

class Stage {
  private readonly timer = new THREE.Timer();

  /** What is on screen. Null until the first character has loaded. */
  private avatar: AvatarRenderer | null = null;
  /** Set when `avatar` draws on a canvas of its own. */
  private selfDrawn: SelfDrawnAvatar | null = null;
  /** The 3D scene. Made on first use: a 2D character never needs it. */
  private scene: SceneView | null = null;

  private state: StageState = 'idle';
  private zoom: AvatarZoom = 'full';
  private emotion: Emotion = 'neutral';
  /** When she began to feel `emotion`, in the timer's seconds. */
  private emotionSince = 0;
  /** A feeling waiting for her voice, and since when (avatar/emotions.ts). */
  private awaited: { emotion: Emotion; since: number } | null = null;
  private readonly weights = wearing();
  /** The extra expression showing (avatar/expressions.ts), and since when. */
  private expression: string | null = null;
  private expressionSince = 0;
  /** One waiting for her voice, as a feeling can. */
  private awaitedExpression: { id: string; since: number } | null = null;
  /** The person's own face for some feelings (avatar/tuning.ts), for every avatar loaded. */
  private tuning: FaceTuning | null = null;
  /** The person's own body values for the avatar (how her chest bounces), for every avatar loaded. */
  private body: BodyTuning | null = null;
  /** Pokes, drags and the mouse over her (avatar/touch.ts), for a character that can be touched. */
  private toucher: Toucher | null = null;
  /** Cached canvas layout rect for pointer mapping; invalidated on resize and refreshed on pointerdown. */
  private touchRect: DOMRect | null = null;

  private mouth = 0;
  private mouthTarget = 0;
  private mouthPeak = 0.08;
  private mouthUpdatedAt = 0;
  private nextBlinkAt = 2;
  private blinkStartedAt = -1;

  private active = true;
  private frame = 0;
  /** Which character is on her way and which is on stage, so a slow download cannot replace a newer one (loads.ts). */
  private readonly loads = new Loads();
  /** The last word about the character on stage (`loaded`, or why she could not be drawn), to say again when asked for her again. */
  private standing: Extract<StageEvent, { type: 'loaded' | 'error' }> | null = null;
  private pendingPortrait?: number;
  private lastPortrait?: number;
  private readonly thumbnailQueue: Extract<StageCommand, { type: 'thumbnail' }>[] = [];
  private thumbnailBusy = false;
  private download?: AbortController;
  /** Retain only the active compressed drawing, for WebGL context recovery.
   * The short-lived grant itself is never retained. */
  private drawing?: ArrayBuffer;
  private current: LoadIdentity = {};
  /** Frames drawn since the character appeared, until the rate has been noted. */
  private sampledFrames = -1;
  private sampleStartedAt = 0;

  /** Replays: a clip played here, in the page, with the mouth following it. */
  private readonly player = new VoicePlayer((id, status, seconds) =>
    post(
      seconds === undefined
        ? { type: 'playback', id, status }
        : { type: 'playback', id, status, duration: seconds },
    ),
  );

  /**
   * The character built into the page: megabytes of text and dozens of
   * pictures. Read (`readBuiltIn`) only when it is the one to show, so someone
   * with a character of their own never pays for it. Undefined: not read yet.
   */
  private builtIn: Pro2dCharacter | null | undefined;

  constructor(private readonly readBuiltIn: () => Pro2dCharacter | null) {
    window.addEventListener('resize', this.resize);
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(this.resize).observe(document.documentElement);
    }
    document.addEventListener('visibilitychange', this.syncLoop);
    this.syncLoop();
  }

  /** Development: show her emotion as it looks once worn for this many seconds. */
  wornFor(seconds: number): void {
    this.emotionSince = this.timer.getElapsed() - seconds;
  }

  handle(command: StageCommand): void {
    switch (command.type) {
      case 'zoom':
        if (command.level === 'full' || command.level === 'half' || command.level === 'face') {
          this.zoom = command.level;
          this.resize();
        }
        break;
      case 'mouth':
        this.setMouthLevel(Number(command.level));
        break;
      case 'emotion':
        if (!EMOTIONS.includes(command.emotion)) break;
        if (command.withVoice === true) {
          this.awaited = { emotion: command.emotion, since: this.timer.getElapsed() };
        } else {
          this.awaited = null;
          this.feel(command.emotion);
        }
        break;
      case 'expression': {
        const id = typeof command.id === 'string' && command.id ? command.id.slice(0, 40) : null;
        if (id !== null && command.withVoice === true) {
          this.awaitedExpression = { id, since: this.timer.getElapsed() };
        } else {
          this.awaitedExpression = null;
          this.showExpression(id);
        }
        break;
      }
      case 'tuning': {
        const tuning = cleanTuning(command.emotions);
        this.tuning = Object.keys(tuning).length ? tuning : null;
        this.avatar?.setTuning?.(this.tuning);
        const body = cleanBody(command.body);
        this.body = Object.keys(body).length ? body : null;
        this.avatar?.setBody?.(this.body);
        break;
      }
      case 'bounce':
        this.toucher?.bounce(this.timer.getElapsed());
        break;
      case 'state':
        if (STATES.includes(command.state)) this.state = command.state;
        break;
      case 'load': {
        const { grant, ...model } = command;
        const asked = this.loads.ask(model);
        if (asked === 'shown') {
          if (this.standing) post(this.standing);
        } else if (asked !== 'coming') {
          this.download?.abort();
          this.awaitedExpression = null;
          this.awaited = null;
          this.showExpression(null);
          this.drawing = undefined;
          this.standing = null;
          this.pendingPortrait = undefined;
          this.current = { loadId: model.loadId, revision: model.revision, format: model.format };
          void this.load(asked, { ...model, grant });
        }
        break;
      }
      case 'portrait':
        if (portraitRequested(this.standing, command.loadId, this.lastPortrait)) this.pendingPortrait = command.loadId;
        break;
      case 'thumbnail':
        if (
          typeof command.requestId === 'string' &&
          command.requestId &&
          this.thumbnailQueue.length < 64 &&
          !this.thumbnailQueue.some((item) => item.requestId === command.requestId)
        ) {
          this.thumbnailQueue.push(command);
          void this.drainThumbnails();
        }
        break;
      case 'mapping':
        if (this.standing?.type === 'loaded' && command.loadId === this.current.loadId && this.avatar?.setMapping) {
          this.awaitedExpression = null;
          this.showExpression(null);
          this.avatar.setMapping(command.mapping);
          this.standing = { ...this.standing, ...this.capabilities(this.avatar) };
          post(this.standing);
        }
        break;
      case 'blink':
        this.blinkStartedAt = this.timer.getElapsed();
        break;
      case 'active':
        this.active = Boolean(command.active);
        this.syncLoop();
        break;
      case 'play':
        void this.player.play(String(command.id), String(command.audio));
        break;
      case 'stop':
        this.awaitedExpression = null;
        this.awaited = null;
        this.showExpression(null);
        this.player.stop();
        break;
    }
  }

  private feel(emotion: Emotion): void {
    this.emotion = emotion;
    this.emotionSince = this.timer.getElapsed();
  }

  private showExpression(id: string | null): void {
    this.expressionSince = cueStart(this.timer.getElapsed(), this.expression, id);
    this.expression = id;
  }

  private setMouthLevel(level: number): void {
    if (!Number.isFinite(level)) return;
    const clamped = clamp01(level);
    // The app sends raw loudness, whose scale depends on the phone and the
    // voice. Normalising against a slowly decaying peak makes a quiet voice
    // open the mouth as fully as a loud one.
    this.mouthPeak = Math.max(this.mouthPeak * 0.995, clamped, 0.05);
    const relative = clamped / this.mouthPeak;
    this.mouthTarget = relative < 0.12 ? 0 : Math.pow(relative, 0.7);
    this.mouthUpdatedAt = this.timer.getElapsed();
  }

  private capabilities(avatar: AvatarRenderer) {
    return {
      expressions: [...(avatar.expressions ?? [])],
      ...(avatar.rig && avatar.mapping ? { rig: avatar.rig, mapping: avatar.mapping } : {}),
      breastBounce: avatar.breastBounce,
    };
  }

  /** The grant and package bytes are never echoed into a stage event. */
  private async load(id: number, load: StageLoad, restored?: ArrayBuffer): Promise<void> {
    const { url } = load;
    if (!url) {
      await this.showBuiltIn(id);
      return;
    }
    const controller = new AbortController();
    this.download = controller;
    let rendered: AvatarRenderer | null = null;
    try {
      const format = formatFor(load);
      this.current.format = format;
      if (format === 'live2d') throw new Error('This build does not include Cubism.');
      let reported = -1;
      const progress = (fraction: number) => {
        if (!this.loads.isCurrent(id) || fraction - reported < 0.1) return;
        reported = fraction;
        post({ type: 'loading', ...this.current, fraction });
      };
      progress(0);
      const bytes = restored ?? (load.packaged || load.grant
        ? await readPackage(load, controller.signal, (n) => progress(n * 0.75)) : null);
      if (!this.loads.isCurrent(id)) return;
      if (format === 'vrm') {
        const data = bytes ?? await (await fetch(url, { signal: controller.signal })).arrayBuffer();
        const vrm = await loadVrm(data);
        if (!this.loads.isCurrent(id)) {
          VRMUtils.deepDispose(vrm.scene);
          return;
        }
        try {
          rendered = new VrmAvatar(vrm, this.sceneView().camera, load.mapping);
        } catch (error) {
          VRMUtils.deepDispose(vrm.scene);
          throw error;
        }
        this.showInScene(rendered as SceneAvatar);
        this.scene?.draw(); // Only report success after the first frame.
      } else {
        let avatar: SelfDrawnAvatar;
        if (format === 'pro2d') {
          avatar = bytes
            ? await withPro2dPackage(bytes, (assets) => Pro2dAvatar.load(assets, load.mapping ?? null))
            : await Pro2dAvatar.loadFromUrl(url, progress, controller.signal);
        } else {
          throw new Error('Unsupported avatar format.');
        }
        rendered = avatar;
        if (!this.loads.isCurrent(id)) {
          avatar.dispose();
          return;
        }
        this.showSelfDrawn(avatar);
        avatar.update(0, 0, 'idle');
        avatar.draw();
        this.drawing = bytes ?? undefined;
      }
      this.drew(id, { type: 'loaded', url, renderer: rendered.kind, ...this.capabilities(rendered) });
    } catch (error) {
      if (!this.loads.isCurrent(id)) return;
      if (rendered) {
        rendered.dispose();
        if (this.avatar === rendered) this.avatar = this.selfDrawn = null;
      }
      this.loads.failed(id);
      post({
        type: 'error', ...this.current, url,
        message: load.packaged || load.grant ? 'Cannot render this model on this device. Try again or choose another model.'
          : error instanceof Error ? error.message : 'Could not load the character.',
      });
    } finally {
      if (this.download === controller) this.download = undefined;
    }
  }

  /** Load `id` drew its character: `event` is the word about her. */
  private drew(id: number, event: Extract<StageEvent, { type: 'loaded' | 'error' }>): void {
    this.loads.drawn(id);
    this.standing = { ...event, ...this.current };
    post(this.standing);
  }

  /** Capture offscreen gallery thumbnails one at a time, immediately releasing each temporary GPU context. */
  private async drainThumbnails(): Promise<void> {
    if (this.thumbnailBusy) return;
    this.thumbnailBusy = true;
    try {
      while (this.thumbnailQueue.length > 0) {
        const next = this.thumbnailQueue.shift()!;
        const data = await this.captureThumbnail(next);
        post({ type: 'thumbnail', requestId: next.requestId, data });
      }
    } finally {
      this.thumbnailBusy = false;
    }
  }

  private async captureThumbnail(item: Extract<StageCommand, { type: 'thumbnail' }>): Promise<string | null> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    const pro2dOpts = { signal: controller.signal, preserveDrawingBuffer: true, portraitOnly: true } as const;
    try {
      if (!item.url) {
        if (this.builtIn === undefined) this.builtIn = this.readBuiltIn();
        if (!this.builtIn) return null;
        const avatar = await Pro2dAvatar.load(this.builtIn, undefined, pro2dOpts);
        try {
          avatar.update(0, 0, 'idle');
          return stagePortrait(avatar, () => {});
        } finally {
          avatar.dispose();
        }
      }
      if (item.format === 'pro2d') {
        const avatar =
          item.packaged || item.grant
            ? await withPro2dPackage(
                await readPackage(
                  { type: 'load', url: item.url, format: 'pro2d', packaged: item.packaged, grant: item.grant },
                  controller.signal,
                  () => {},
                ),
                (assets) => Pro2dAvatar.load(assets, null, pro2dOpts),
              )
            : await Pro2dAvatar.loadFromUrl(item.url, undefined, controller.signal, pro2dOpts);
        try {
          avatar.update(0, 0, 'idle');
          return stagePortrait(avatar, () => {});
        } finally {
          avatar.dispose();
        }
      }
      if (item.format === 'vrm') {
        const bytes =
          item.packaged || item.grant
            ? await readPackage(
                { type: 'load', url: item.url, format: 'vrm', packaged: item.packaged, grant: item.grant },
                controller.signal,
                () => {},
              )
            : await (await fetch(item.url, { signal: controller.signal })).arrayBuffer();
        const vrm = await loadVrm(bytes);
        let scene: SceneView | null = null;
        let rendered: VrmAvatar | null = null;
        try {
          scene = new SceneView(() => {}, { preserveDrawingBuffer: true });
          rendered = new VrmAvatar(vrm, scene.camera, null);
          scene.show(rendered);
          rendered.update(0, 0, 'idle');
          return stagePortrait(scene, () => {});
        } finally {
          rendered?.dispose();
          if (!rendered) VRMUtils.deepDispose(vrm.scene);
          scene?.dispose();
        }
      }
      return null;
    } catch (error) {
      const reason = error instanceof Error ? `${error.name}: ${error.message}` : 'error';
      console.warn('[avatar] thumbnail capture failed:', item.format, reason);
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * The character built into the page, or the stand-in drawing if there is
   * none or it cannot be drawn (the reason is then the last word, not `loaded`).
   */
  private async showBuiltIn(id: number): Promise<void> {
    if (this.builtIn === undefined) this.builtIn = this.readBuiltIn();
    let trouble: StageEvent | null = null;
    if (this.builtIn) {
      try {
        const avatar = await Pro2dAvatar.load(this.builtIn);
        if (!this.loads.isCurrent(id)) {
          avatar.dispose(); // Superseded while its images were decoding.
          return;
        }
        this.showSelfDrawn(avatar);
        this.drew(id, {
          type: 'loaded',
          url: null,
          renderer: 'pro2d',
          expressions: [...avatar.expressions],
          breastBounce: avatar.breastBounce,
        });
        return;
      } catch {
        if (!this.loads.isCurrent(id)) return;
        trouble = { type: 'error', url: null, message: 'The character could not be drawn on this device.' };
      }
    }
    try {
      this.showInScene(new PlaceholderAvatar());
      this.drew(id, trouble ?? { type: 'loaded', url: null, renderer: 'placeholder' });
    } catch {
      this.loads.failed(id);
      post({ type: 'error', ...this.current, url: null, message: 'This device could not start 3D graphics.' });
    }
  }

  private sceneView(): SceneView {
    if (!this.scene) {
      this.scene = new SceneView(() => {
        this.pendingPortrait = undefined;
        this.standing = null;
        post({ type: 'error', ...this.current, message: 'The graphics context was lost.' });
      });
      document.body.appendChild(this.scene.canvas);
    }
    return this.scene;
  }

  private showInScene(avatar: SceneAvatar): void {
    const scene = this.sceneView();
    this.avatar?.dispose();
    this.selfDrawn = null;
    this.avatar = avatar;
    // A VRM is not touched (yet): only the 2D characters know where they are.
    this.toucher = null;
    avatar.setTuning?.(this.tuning);
    scene.show(avatar);
    this.shown();
  }

  private showSelfDrawn(avatar: SelfDrawnAvatar): void {
    this.avatar?.dispose();
    // One character, one graphics context: the 3D scene's memory is not needed.
    this.scene?.dispose();
    this.scene = null;
    this.avatar = avatar;
    this.selfDrawn = avatar;
    avatar.setTuning?.(this.tuning);
    avatar.setBody?.(this.body);
    document.body.appendChild(avatar.canvas);
    this.attachTouch(avatar);

    avatar.canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault(); // Lets the browser restore the context later.
      if (this.selfDrawn === avatar) {
        this.pendingPortrait = undefined;
        this.standing = null;
      }
    });
    avatar.canvas.addEventListener('webglcontextrestored', () => {
      // The engine cannot rebuild its textures; a fresh character can. Not while
      // another is on her way: she takes this one's place anyway.
      if (this.selfDrawn !== avatar) return;
      const again = this.loads.again();
      if (again && typeof again.model === 'object' && again.model) {
        void this.load(again.id, { ...again.model, mapping: avatar.mapping }, this.drawing);
      }
    });
    this.shown();
  }

  /**
   * Touch, on her canvas only: `touch-action: none` there and nowhere else,
   * so the page itself (and the app around it) keeps its own gestures. A press
   * that does not land on her is left alone, never captured or cancelled.
   * Pointer events work alike for a finger, a pen and a mouse.
   */
  private attachTouch(avatar: SelfDrawnAvatar): void {
    const regions = avatar.touchRegions;
    if (!regions || !avatar.touchAt || !avatar.pointAt) {
      this.toucher = null;
      return;
    }
    const toucher = new Toucher(regions);
    this.toucher = toucher;
    const gesture = new PointerGesture();
    const canvas = avatar.canvas;
    canvas.style.touchAction = 'none';
    this.touchRect = null;
    const readRect = (): DOMRect => (this.touchRect ??= canvas.getBoundingClientRect());

    const sampleOf = (event: PointerEvent): PointerSample => {
      if (event.type === 'pointerdown') this.touchRect = canvas.getBoundingClientRect();
      const rect = readRect();
      return {
        id: event.pointerId,
        kind: event.pointerType === 'mouse' || event.pointerType === 'pen' ? event.pointerType : 'touch',
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
        t: this.timer.getElapsed(),
        buttons: event.buttons,
      };
    };
    const share = (x: number, y: number) => {
      const rect = readRect();
      return [x / Math.max(1, rect.width), y / Math.max(1, rect.height)] as const;
    };
    const pointAt = (x: number, y: number) => avatar.pointAt!(...share(x, y));
    const talking = () => this.isTalking();

    const act = (action: GestureAction, event: PointerEvent): void => {
      if (this.toucher !== toucher) return; // Another character has taken her place.
      switch (action.type) {
        case 'capture':
          canvas.setPointerCapture(event.pointerId);
          break;
        case 'poke': {
          const { count } = toucher.poke(pointAt(action.x, action.y), action.region, this.timer.getElapsed(), talking());
          post({ type: 'poked', region: action.region, count });
          break;
        }
        case 'drag':
          toucher.dragTo(pointAt(action.startX, action.startY), pointAt(action.x, action.y), action.region);
          break;
        case 'release':
          toucher.release();
          break;
        case 'hover':
          toucher.hover(action.x === null || action.y === null ? null : pointAt(action.x, action.y));
          break;
        case 'hold':
          post({ type: 'held', region: action.region });
          break;
        case 'look':
          // Off her: she looks there, and keeps the pointer so a drag off the canvas still leads her eyes.
          if (!canvas.hasPointerCapture(event.pointerId)) canvas.setPointerCapture(event.pointerId);
          toucher.lookAt(pointAt(action.x, action.y));
          break;
        case 'lookEnd':
          toucher.lookEnd(this.timer.getElapsed());
          break;
        case 'none':
          break;
      }
    };
    const regionUnder = (sample: PointerSample) => avatar.touchAt!(...share(sample.x, sample.y))?.region ?? null;

    // A press still down, unmoved, after HOLD_SECONDS is a long-press (the gesture decides).
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    const stopHold = () => {
      if (holdTimer !== null) clearTimeout(holdTimer);
      holdTimer = null;
    };

    canvas.addEventListener('pointerdown', (event) => {
      const sample = sampleOf(event);
      const action = gesture.down(sample, regionUnder(sample));
      act(action, event);
      if (action.type === 'capture') {
        stopHold();
        holdTimer = setTimeout(() => {
          holdTimer = null;
          act(gesture.hold(event.pointerId, this.timer.getElapsed()), event);
        }, HOLD_SECONDS * 1000 + 20);
      }
    });
    canvas.addEventListener('pointermove', (event) => {
      const sample = sampleOf(event);
      const action = gesture.move(sample, gesture.active ? null : regionUnder(sample));
      if (action.type === 'drag') stopHold();
      act(action, event);
    });
    const finish = (event: PointerEvent) => {
      stopHold();
      act(gesture.up(sampleOf(event)), event);
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', (event) => {
      stopHold();
      act(gesture.cancel({ id: event.pointerId }), event);
    });
    canvas.addEventListener('pointerleave', (event) => {
      act(gesture.leave({ kind: event.pointerType === 'mouse' ? 'mouse' : 'touch' }), event);
    });
  }

  /** She is saying something, or about to: a poke then leaves her face alone. */
  private isTalking(): boolean {
    return this.state === 'speaking' || this.player.playing || this.mouthTarget > 0.02;
  }

  private shown(): void {
    this.resize();
    this.sampledFrames = 0;
    this.sampleStartedAt = this.timer.getElapsed();
  }

  private readonly resize = (): void => {
    this.touchRect = null;
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const pixelRatio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    this.scene?.resize(width, height, pixelRatio, this.zoom);
    this.selfDrawn?.resize(width, height, pixelRatio, this.zoom);
    if (this.frame === 0 && width > 1 && height > 1) {
      if (this.selfDrawn) this.selfDrawn.draw();
      else this.scene?.draw();
    }
  };

  private readonly syncLoop = (): void => {
    const shouldRun = this.active && !document.hidden;
    if (shouldRun && this.frame === 0) {
      // Back in view: fitted afresh, whatever happened to the window meanwhile.
      this.resize();
      this.timer.reset();
      this.sampledFrames = -1; // A pause would make the frame rate look low.
      this.frame = requestAnimationFrame(this.tick);
    } else if (!shouldRun && this.frame !== 0) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    // A voice with nobody on screen to say it: stop it with the drawing.
    if (!shouldRun) {
      this.awaitedExpression = null;
      this.showExpression(null);
      this.player.stop();
    }
  };

  private readonly tick = (timestamp: number): void => {
    this.frame = requestAnimationFrame(this.tick);
    this.timer.update(timestamp);
    // A long pause (tab switch, debugger) must not become one huge step.
    const delta = Math.min(this.timer.getDelta(), 0.1);
    const time = this.timer.getElapsed();
    const avatar = this.avatar;
    if (!avatar) return; // Still loading the first character.

    // A clip playing here drives the mouth itself; in a call the app sends the level.
    if (this.player.playing) this.setMouthLevel(this.player.level());

    // Mouth: fast to open, a little slower to close, like a real jaw.
    if (time - this.mouthUpdatedAt > MOUTH_STALE_SECONDS) this.mouthTarget = 0;
    const tau = this.mouthTarget > this.mouth ? MOUTH_ATTACK_SECONDS : MOUTH_RELEASE_SECONDS;
    this.mouth += (this.mouthTarget - this.mouth) * (1 - Math.exp(-delta / tau));
    // Being touched: springs, a bounce, and maybe a face for a moment (never while she talks).
    // Skip stepping and object churn once all touch springs and reactions have settled.
    const touch = this.toucher && !this.toucher.settled ? this.toucher.step(delta, time, this.isTalking()) : null;
    avatar.setTouch?.(touch);
    avatar.setMouth(touch && touch.face.laugh > this.mouth ? touch.face.laugh : this.mouth);

    // A feeling that came ahead of her voice shows as the first sound does.
    if (this.awaited && faceIsDue(time - this.awaited.since, this.mouthTarget > 0)) {
      this.feel(this.awaited.emotion);
      this.awaited = null;
    }

    // Emotions cross-fade rather than snap, and ease off once they have been seen.
    const step = delta / EMOTION_FADE_SECONDS;
    const goals = goalsFor(this.emotion, time - this.emotionSince);
    for (const name of EMOTIONS) {
      const goal = goals[name];
      const current = this.weights[name];
      this.weights[name] = goal > current ? Math.min(goal, current + step) : Math.max(goal, current - step);
    }
    // A poke's face shows over hers for a moment, and hers comes back as it was.
    avatar.setEmotions(touch ? withReaction(this.weights, touch.face) : this.weights);

    // An extra expression: shown as her voice starts, held a few seconds, then let go.
    if (this.awaitedExpression && faceIsDue(time - this.awaitedExpression.since, this.mouthTarget > 0)) {
      this.showExpression(this.awaitedExpression.id);
      this.awaitedExpression = null;
    }
    const waiting = time < this.expressionSince;
    if (!waiting && this.expression !== null && (!stillHeld(time - this.expressionSince) ||
        (this.expression === 'wink' && time - this.expressionSince >= WINK_SECONDS))) this.expression = null;
    avatar.setExpression?.(waiting ? null : this.expression);

    // Blink at irregular intervals.
    if (this.blinkStartedAt < 0 && time >= this.nextBlinkAt) this.blinkStartedAt = time;
    let blink = 0;
    if (this.blinkStartedAt >= 0) {
      const phase = (time - this.blinkStartedAt) / BLINK_SECONDS;
      if (phase >= 1) {
        this.blinkStartedAt = -1;
        this.nextBlinkAt = time + 2.2 + Math.random() * 3.5;
      } else {
        blink = 1 - Math.abs(phase * 2 - 1);
      }
    }
    avatar.setBlink(blink);

    avatar.update(delta, time, this.state);
    if (this.pendingPortrait !== undefined && blink === 0) {
      const loadId = this.pendingPortrait;
      const drawing = this.selfDrawn ?? this.scene;
      this.pendingPortrait = undefined;
      if (drawing && portraitRequested(this.standing, loadId, this.lastPortrait)) {
        this.lastPortrait = loadId;
        const data = stagePortrait(drawing, this.resize);
        if (data && this.standing?.loadId === loadId) post({ type: 'portrait', loadId, data });
      }
    }
    if (this.selfDrawn) this.selfDrawn.draw();
    else this.scene?.draw();

    // Noted once per character, so a slow phone shows up in the logs.
    if (this.sampledFrames >= 0) {
      this.sampledFrames += 1;
      const seconds = time - this.sampleStartedAt;
      if (seconds >= FRAME_RATE_SAMPLE_SECONDS) {
        console.info(`[avatar] ${avatar.kind} drawing at ${Math.round(this.sampledFrames / seconds)} fps`);
        this.sampledFrames = -1;
      }
    }
  };
}

/** Desktop-browser development controls. Inert inside the app. */
function applyDevelopmentControls(stage: Stage): void {
  if (window.ReactNativeWebView) return;
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));

  const emotion = params.get('emotion');
  if (emotion) stage.handle({ type: 'emotion', emotion: emotion as Emotion });
  const worn = Number(params.get('worn'));
  if (worn > 0) stage.wornFor(worn);
  const state = params.get('state');
  if (state) stage.handle({ type: 'state', state: state as StageState });
  const expression = params.get('expression');
  if (expression) {
    // After the character has had a moment to load, and again as each hold runs out.
    const show = () => stage.handle({ type: 'expression', id: expression });
    setTimeout(show, 1500);
    setInterval(show, 6000);
  }
  const mouth = params.get('mouth');
  if (mouth) {
    // Re-sent continuously, as the app would, so the stale-level timeout holds off.
    setInterval(() => stage.handle({ type: 'mouth', level: Number(mouth) }), 50);
  }

  const clip = params.get('play');
  if (clip) void playFromUrl(stage, clip);

  if (params.get('demo')) {
    let index = 0;
    stage.handle({ type: 'state', state: 'speaking' });
    setInterval(() => {
      index = (index + 1) % EMOTIONS.length;
      stage.handle({ type: 'emotion', emotion: EMOTIONS[index] });
    }, 2500);
    setInterval(() => {
      const t = performance.now() / 1000;
      const syllable = Math.max(0, Math.sin(t * 11)) * (0.5 + 0.5 * Math.sin(t * 1.7));
      stage.handle({ type: 'mouth', level: syllable * 0.3 });
    }, 40);
  }
}

/** Development: fetch an audio file and play it the way the app would send it. */
async function playFromUrl(stage: Stage, url: string): Promise<void> {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  stage.handle({ type: 'play', id: 'development', audio: btoa(binary) });
}

/**
 * The character scripts/build-avatar.mjs built into the page, if it had one.
 * Reading it is the page's most expensive moment: the stage does so once,
 * and only when this is the character to show.
 */
function builtInCharacter(): Pro2dCharacter | null {
  const element = document.getElementById(BUILT_IN_ELEMENT);
  if (!element?.textContent) return null;
  try {
    const character = JSON.parse(element.textContent) as Partial<Pro2dCharacter> | null;
    element.remove(); // The parsed copy is the one kept; this one is megabytes of text.
    return character?.model && character.textures ? (character as Pro2dCharacter) : null;
  } catch {
    return null;
  }
}

/**
 * Opened by itself (a browser, for development) the page has nothing around
 * it to say which character to show, so it is its own host, with the same
 * owner of that choice an app gives it (lib/stageFace.ts): the model named in
 * `#vrm=`, else the built-in one, and the built-in one if that model fails.
 */
function alone(stage: Stage): void {
  const vrm = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('vrm');
  const face = new StageFace();
  ownHost = (event) => {
    if (event.type === 'loading' || event.type === 'loaded' || event.type === 'error') face.said(event);
  };
  face.set({ wanted: vrm ? { kind: 'model', url: vrm, format: 'vrm' } : { kind: 'builtIn' }, list: null, inView: true });
  face.page((word) => stage.handle(word));
}

function start(): void {
  const stage = new Stage(builtInCharacter);
  window.__avatar = { handle: (command) => stage.handle(command) };
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    // In a srcdoc iframe (`about:srcdoc`), `location.origin` is `'null'` while
    // `window.origin` inherits the parent document's real origin.
    if (!window.origin || window.origin === 'null' || event.origin !== window.origin) return;
    if (typeof event.data !== 'string') return;
    try {
      const command = JSON.parse(event.data) as Partial<StageCommand> | null;
      if (command && typeof command === 'object' && typeof command.type === 'string') {
        stage.handle(command as StageCommand);
      }
    } catch {
      // Ignore malformed messages.
    }
  });
  post({ type: 'ready', formats: ['pro2d', 'vrm'] });
  if (!window.ReactNativeWebView) alone(stage);
  applyDevelopmentControls(stage);
}

start();
