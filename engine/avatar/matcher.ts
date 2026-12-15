/** Match only whole, unambiguous names. Ids are opaque outside of this file
 * and the renderer. Never copy creator text into the prompt. */
import {
  APPROVED_EXTRAS, isAvatarMapping, MAX_RIG_CONTROLS, PROCEDURAL_CONTROLS, validControlId,
  type AvatarMapping, type AvatarRig, type MappingRow, type MappingTarget, type RigControl,
} from '../core/contract/avatarMapping.ts';
import { EMOTIONS, type Emotion } from '../core/voice/emotion.ts';
import type { StageExpression } from './drawn.ts';
import { wearing, type Weights } from './emotions.ts';
import { attitudeFor, poseFor } from './pro2dPose.ts';

const MATCHER = 1;
const ALIASES: Record<Emotion | keyof typeof APPROVED_EXTRAS, string[]> = {
  neutral: ['normal', 'rest', '通常', '真顔'],
  happy: ['joy', 'smile', 'smiling', 'cheerful', '笑顔', '喜び', '嬉しい'],
  excited: ['thrilled', 'excitement', 'わくわく'],
  relaxed: ['fun', 'calm', 'peaceful', 'relax', '楽しい'],
  curious: ['curiosity', 'question', '疑問'],
  playful: ['mischievous', 'teasing', 'いたずら'],
  shy: ['embarrassed', '照れ', '恥ずかしい'],
  surprised: ['surprise', 'shock', 'shocked', 'びっくり', '驚き'],
  concerned: ['worried', 'worry', 'anxious', '心配'],
  sad: ['sorrow', 'sadness', '悲しい', '悲しみ'],
  angry: ['anger', 'mad', '怒り', '怒る'],
  wink: ['ウィンク', 'ウインク'],
  blush: ['flushed', '赤面'],
  side_eye: ['sidelook', '横目'],
  starry_eyes: ['stars', 'キラキラ'],
  heart_eyes: ['hearts', 'ハート目'],
  pout: ['pouting', 'むすっ'],
  glare: ['glowering', '睨み'],
  tears: ['crying', 'cry', '泣き', '涙'],
  smug: ['smirk', 'ドヤ顔'],
  gasp: ['gasping'],
  thinking: ['pondering', '考える'],
  disgust: ['disgusted', 'cringedisgust'],
};
const PRESET_BLENDS: Partial<Record<Emotion, Partial<Record<Emotion, number>>>> = {
  excited: { happy: 1, surprised: 0.35 },
  curious: { surprised: 0.45 },
  playful: { happy: 0.6, relaxed: 0.4 },
  shy: { relaxed: 0.6, happy: 0.25 },
  concerned: { sad: 0.55 },
};

export function normalizedName(id: string): string {
  return id.normalize('NFKC').toLowerCase().replace(/[\s._-]+/gu, '').replace(/\d+$/u, '');
}

function groupFor(id: string): RigControl['group'] {
  switch (normalizedName(id)) {
    case 'aa': case 'a': case 'mouthopen': case 'parammouthopeny': case 'paramjawopen': return 'mouth';
    case 'blink': case 'eyesclosed': case 'まばたき': return 'blink';
    case 'blinkleft': case 'blinkl': case 'winkleft': case 'winkl': case 'parameyelopen': return 'blinkLeft';
    case 'blinkright': case 'blinkr': case 'winkright': case 'winkr': case 'parameyeropen': return 'blinkRight';
    case 'lookleft': case 'lookright': case 'lookdown': case 'lookup':
    case 'parameyeballx': case 'parameyebally': return 'gaze';
  }
}

/** All adapters report the *working* controls of the loaded model. */
export function inspectRig(input: readonly RigControl[], gaze = false): AvatarRig {
  const controls: RigControl[] = [];
  const ids = new Set<string>();
  for (const c of input) {
    if (!validControlId(c.id) || ids.has(c.id) || ![c.min, c.max, c.default].every(Number.isFinite) ||
        c.max <= c.min || c.default < c.min || c.default > c.max) continue;
    const group = c.group ?? groupFor(c.id);
    controls.push(group ? { ...c, group } : c);
    ids.add(c.id);
    if (controls.length > MAX_RIG_CONTROLS) throw new Error('This rig has too many controls for this device.');
  }
  const has = (group: RigControl['group']) => controls.some((c) => c.group === group);
  return {
    controls, lipSync: has('mouth'), blink: has('blink') || (has('blinkLeft') && has('blinkRight')),
    gaze: gaze || has('gaze'),
  };
}

function direct(rig: AvatarRig, key: keyof typeof ALIASES): MappingRow | null {
  const names = [key, ...ALIASES[key]].map(normalizedName);
  const presets = rig.controls.filter((c) => c.preset && names.includes(normalizedName(c.preset)));
  const matches = presets.length ? presets : rig.controls.filter(
    (c) => !c.group && c.kind !== 'pose' && names.includes(normalizedName(c.id)),
  );
  if (matches.length !== 1) return null;
  const c = matches[0]!;
  return { source: presets.length ? 'preset' : 'alias', targets: [{ id: c.id, weight: direction(c) }] };
}

/** ParamEyeLOpen closes towards its minimum. A VRM blink closes towards its maximum. */
export function direction(control: RigControl): number {
  if (control.default === control.max || (control.default > control.min && control.group?.startsWith('blink'))) return -1;
  return 1;
}

function pose(emotion: Emotion) {
  const emotions = wearing(emotion);
  const head = attitudeFor({ yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0 }, emotions);
  return poseFor({ time: 0, mouth: 0, blink: 0, emotions, head });
}
const REST = pose('neutral');

/** The same physical cues that drive Pro2D, in shares of each control's range.
 * An actual head/gaze control is required before we report a pose. */
function compose(rig: AvatarRig, emotion: Emotion): MappingRow {
  const targets: MappingTarget[] = [];
  const posture: MappingTarget[] = [];
  for (const [id, value] of Object.entries(pose(emotion))) {
    const delta = value - REST[id]!;
    if (!delta) continue;
    const c = rig.controls.find((control) => control.kind !== 'expression' && control.id === id);
    if (!c || (delta < 0 ? c.default <= c.min : c.default >= c.max)) continue;
    const angle = id.startsWith('ParamAngle');
    const weight = Math.max(-1, Math.min(1, delta / (angle ? 30 : 1)));
    const list = angle || id.startsWith('ParamBodyAngle') || c.group === 'gaze' || c.kind === 'pose' ? posture : targets;
    list.push({ id, weight });
  }
  const source = targets.length ? 'blend' : posture.length ? 'pose' : 'rest';
  return { source, targets: [...targets, ...posture].slice(0, 12) };
}

function procedural(rig: AvatarRig, key: typeof PROCEDURAL_CONTROLS[number]): MappingRow {
  const declared = rig.controls.filter((c) => c.group === key);
  const found = declared.length || key === 'mouth' ? declared : rig.controls.filter((c) => c.group === 'blink');
  const targets = found.slice(0, 12).map((c) => ({ id: c.id, weight: direction(c) }));
  return { source: targets.length ? 'preset' : 'rest', targets };
}

/** Recompute every row so a stale mapping cannot activate a removed switch. */
export function matchRig(rig: AvatarRig, saved?: AvatarMapping | null): AvatarMapping {
  const rows: AvatarMapping['rows'] = {};
  const overrides: AvatarMapping['overrides'] = {};
  if (isAvatarMapping(saved)) {
    for (const [key, choice] of Object.entries(saved.overrides)) {
      const control = rig.controls.find((c) => c.id === choice.id);
      if (!control) continue;
      overrides[key] = { ...choice };
      rows[key] = { source: 'override', targets: [{ id: choice.id, weight: choice.weight * direction(control) }] };
    }
  }
  for (const key of PROCEDURAL_CONTROLS) rows[key] ??= procedural(rig, key);
  // First pass: all direct matches, including those used in a later blend.
  for (const key of EMOTIONS) {
    const match = direct(rig, key);
    if (match) rows[key] ??= match;
  }
  for (const key of EMOTIONS) {
    if (rows[key]) continue;
    const targets: MappingTarget[] = [];
    for (const [name, part] of Object.entries(PRESET_BLENDS[key] ?? {})) {
      const base = rows[name];
      if (!base || base.source === 'blend' || base.source === 'pose') continue;
      for (const target of base.targets) {
        const c = rig.controls.find((control) => control.id === target.id);
        if (c?.binary && part < 0.5) continue;
        targets.push({ id: target.id, weight: target.weight * part });
      }
    }
    rows[key] = targets.length ? { source: 'blend', targets } : compose(rig, key);
  }
  for (const key of Object.keys(APPROVED_EXTRAS) as (keyof typeof APPROVED_EXTRAS)[]) {
    rows[key] ??= direct(rig, key) ?? { source: 'rest', targets: [] };
  }
  if (rows.wink!.source === 'rest') {
    const right = rows.blinkRight!.targets, left = rows.blinkLeft!.targets;
    // A shared blink closes both eyes. Never advertise one of those as a wink.
    const single = (a: MappingTarget[], b: MappingTarget[]) => a.length === 1 && a[0]!.weight !== 0 &&
      !b.some((item) => item.id === a[0]!.id) &&
      !rig.controls.some((c) => c.id === a[0]!.id && c.group === 'blink') ? a[0] : undefined;
    const lid = single(right, left) ?? single(left, right);
    if (lid) rows.wink = { source: 'blend', targets: [{ ...lid }] };
  }
  for (const [key, id] of [['blush', 'ParamCheek'], ['side_eye', 'ParamEyeBallX']] as const) {
    if (rows[key]!.source === 'rest' && rig.controls.some((c) => c.id === id && c.kind === 'parameter' && c.max > c.default)) {
      rows[key] = { source: 'blend', targets: [{ id, weight: 0.9 }] };
    }
  }
  return { version: 1, matcher: MATCHER, rows, overrides };
}

export function mappedExtras(mapping: AvatarMapping): StageExpression[] {
  return Object.entries(APPROVED_EXTRAS)
    .filter(([id]) => mapping.rows[id]?.targets.some((target) => target.weight !== 0))
    .map(([id, label]) => ({ id, label }));
}

/** Normalized drive -> model-specific bounded value. */
export function parameterValue(control: RigControl, weight: number): number {
  const amount = control.binary ? Number(Math.abs(weight) >= 0.5) : Math.min(1, Math.abs(weight));
  const end = weight < 0 ? control.min : control.max;
  return control.default + (end - control.default) * amount;
}

/** Small per-rig state. Expressions fade over the current emotional blend.
 * A speaking avatar must not use a mouth-locking expression, even if manually mapped. */
export class RigDriver {
  readonly rig: AvatarRig;
  readonly mapping: AvatarMapping;
  readonly expressions: StageExpression[];
  readonly values = new Map<string, number>();
  private readonly speakingRows: AvatarMapping['rows'];
  private readonly extras = new Map<string, number>();

  constructor(rig: AvatarRig, saved?: AvatarMapping | null) {
    this.rig = rig;
    this.mapping = matchRig(rig, saved);
    this.expressions = mappedExtras(this.mapping);
    // Compute the alternate table once. For instance, a locked Happy
    // preset can fall back to a custom Smile while the mouth is speaking.
    this.speakingRows = rig.controls.some((c) => c.locksMouth)
      ? matchRig({ ...rig, controls: rig.controls.filter((c) => !c.locksMouth) }, saved).rows
      : this.mapping.rows;
  }

  private add(key: string, strength: number, speaking = false): void {
    if (!strength) return;
    const rows = speaking ? this.speakingRows : this.mapping.rows;
    for (const target of rows[key]!.targets) {
      this.values.set(target.id, (this.values.get(target.id) ?? 0) + target.weight * strength);
    }
  }

  /** Pro2D supplies its own procedural pose. In that case only direct
   * expressions, overrides and extras are added here. */
  step(delta: number, emotions: Readonly<Weights>, extra: string | null, speaking: boolean,
       mouth: number, blink: number, pro2d = false): ReadonlyMap<string, number> {
    this.values.clear();
    for (const emotion of EMOTIONS) {
      const source = this.mapping.rows[emotion]!.source;
      if (pro2d && (source === 'blend' || source === 'pose')) continue;
      this.add(emotion, emotions[emotion], speaking);
    }
    for (const { id } of this.expressions) {
      const current = this.extras.get(id) ?? 0;
      const goal = extra === id ? 1 : 0;
      const value = current + (goal - current) * (1 - Math.exp(-14 * delta));
      this.extras.set(id, value < 0.001 ? 0 : value);
      this.add(id, this.extras.get(id)!, speaking);
    }
    if (!pro2d || this.mapping.overrides.mouth) {
      for (const { id, weight } of this.mapping.rows.mouth!.targets) {
        if (speaking || mouth || !this.values.has(id)) this.values.set(id, weight * mouth);
      }
    }
    const wink = this.winking;
    for (const key of ['blinkLeft', 'blinkRight']) {
      if (pro2d && !this.mapping.overrides[key]) continue;
      for (const { id, weight } of this.mapping.rows[key]!.targets) {
        if (!wink && blink) this.values.set(id, weight * blink);
      }
    }
    return this.values;
  }

  get winking(): boolean { return (this.extras.get('wink') ?? 0) > 0.02; }
}
