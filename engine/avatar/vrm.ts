/**
 * VRM character renderer (three-vrm).
 *
 * Works with VRM 0.x and 1.0 files. The two formats face opposite ways, which
 * flips the sign of some bone rotations; `forward` below accounts for that.
 */
import { type VRM, VRMExpressionMorphTargetBind, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

import type { AvatarMapping, RigControl } from '../core/contract/avatarMapping.ts';
import { wearing, type Weights } from './emotions.ts';
import { inspectRig, parameterValue, RigDriver } from './matcher.ts';
import type { StageState } from './protocol';
import type { SceneAvatar } from './scene';

/** How far the arms hang down from the T-pose the file is stored in. */
const ARM_DROP_RADIANS = 1.22;
/** Full-strength emotion blendshapes tend to look exaggerated in conversation. */
const EMOTION_STRENGTH = 0.85;
/** GLTFLoader creates blob URLs for embedded image buffer views. Reject
 * everything else in uploaded packages, including references in extensions. */
export async function loadVrm(data: ArrayBuffer): Promise<VRM> {
  const manager = new THREE.LoadingManager();
  const urls = new Set<string>();
  manager.setURLModifier((url) => {
    if (!url.startsWith('blob:')) throw new Error('Use a self-contained VRM with embedded assets.');
    urls.add(url);
    return url;
  });
  let missingTexture = false;
  manager.onError = () => { missingTexture = true; };
  const loader = new GLTFLoader(manager);
  loader.register((parser) => new VRMLoaderPlugin(parser));
  try {
    const gltf = await loader.parseAsync(data, '');
    const vrm = gltf.userData.vrm as VRM | undefined;
    if (!vrm || missingTexture) {
      VRMUtils.deepDispose(gltf.scene);
      throw new Error('This file is missing VRM model data or a texture.');
    }
    try {
      VRMUtils.removeUnnecessaryVertices(gltf.scene);
      VRMUtils.combineSkeletons(gltf.scene);
      VRMUtils.rotateVRM0(vrm);
      vrm.scene.traverse((object) => { object.frustumCulled = false; });
      return vrm;
    } catch (error) {
      VRMUtils.deepDispose(vrm.scene);
      throw error;
    }
  } finally {
    for (const url of urls) URL.revokeObjectURL(url);
  }
}

export function vrmRig(vrm: VRM) {
  const controls: RigControl[] = [];
  const manager = vrm.expressionManager;
  const presets = manager?.presetExpressionMap;
  for (const expression of manager?.expressions ?? []) {
    const bound = expression.binds.some((bind) => !(bind instanceof VRMExpressionMorphTargetBind) ||
      (bind.weight > 0 && bind.primitives.some((mesh) => (mesh.morphTargetInfluences?.length ?? 0) > bind.index)));
    if (!bound) continue;
    const id = expression.expressionName;
    controls.push({
      kind: 'expression', id, min: 0, max: 1, default: 0,
      ...(presets && Object.prototype.hasOwnProperty.call(presets, id) ? { preset: id } : {}),
      binary: expression.isBinary, locksMouth: expression.overrideMouth !== 'none',
      locksBlink: expression.overrideBlink !== 'none',
    });
  }
  if (!controls.some((c) => c.id === 'aa')) {
    // Some older exports only bind one vowel.
    const vowel = ['oh', 'ou', 'ee', 'ih'].map((id) => controls.find((c) => c.id === id)).find(Boolean);
    if (vowel) vowel.group = 'mouth';
  }
  if (vrm.humanoid.getNormalizedBoneNode('head')) {
    for (const id of ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ']) {
      controls.push({ kind: 'pose', id, min: -30, max: 30, default: 0 });
    }
  }
  return inspectRig(controls, !!vrm.lookAt);
}

export class VrmAvatar implements SceneAvatar {
  readonly kind = 'vrm' as const;
  readonly root: THREE.Object3D;

  /** +1 for VRM 1.0, -1 for VRM 0.x (see file comment). */
  private readonly forward: number;
  private readonly vrm: VRM;
  private readonly gaze = new THREE.Object3D();
  private readonly headRest = new THREE.Vector3();
  private mouth = 0;
  private blink = 0;
  private emotions: Readonly<Weights> = wearing();
  private extra: string | null = null;
  private driver: RigDriver;
  get rig() { return this.driver.rig; }
  get mapping() { return this.driver.mapping; }
  get expressions() { return this.driver.expressions; }

  setMapping(saved: AvatarMapping | null): void {
    this.driver = new RigDriver(this.rig, saved);
  }
  private headYaw = 0;
  private headPitch = 0;
  private headRoll = 0;

  constructor(
    vrm: VRM,
    camera: THREE.Camera,
    mapping?: AvatarMapping | null,
  ) {
    this.vrm = vrm;
    this.driver = new RigDriver(vrmRig(vrm), mapping);
    this.root = vrm.scene;
    this.forward = vrm.meta.metaVersion === '0' ? -1 : 1;

    // The eyes follow a point that rides with the camera, so "looking at the
    // camera" is the gaze target at the camera's own position.
    camera.add(this.gaze);
    if (vrm.lookAt) vrm.lookAt.target = this.gaze;

    this.poseArms();
    vrm.update(0);
    this.root.updateMatrixWorld(true);
    const head = vrm.humanoid.getNormalizedBoneNode('head');
    if (head) head.getWorldPosition(this.headRest);
    else this.headRest.set(0, 1.4, 0);
  }

  setMouth(open: number): void {
    this.mouth = open;
  }

  setEmotions(weights: Readonly<Weights>): void { this.emotions = weights; }
  setExpression(id: string | null): void { this.extra = id; }
  setBlink(closed: number): void { this.blink = closed; }

  update(delta: number, time: number, state: StageState): void {
    const { humanoid, expressionManager } = this.vrm;
    const speaking = state === 'speaking' || this.mouth > 0.02;
    const weights = this.driver.step(delta, this.emotions, this.extra, speaking, this.mouth, this.blink);
    if (expressionManager) {
      for (const c of this.rig.controls) {
        if (c.kind !== 'expression') continue;
        const weight = weights.get(c.id) ?? 0;
        const strength = c.binary || c.group ? 1 : EMOTION_STRENGTH;
        expressionManager.setValue(c.id, parameterValue(c, weight * strength));
      }
      // A mouth rig with a second vowel can also round out its syllables.
      if (!this.mapping.overrides.mouth && this.rig.controls.some((c) => c.id === 'oh') &&
          this.rig.controls.some((c) => c.id === 'aa')) {
        const round = 0.15 + 0.15 * Math.sin(time * 7.3);
        expressionManager.setValue('aa', this.mouth * (0.9 - round));
        expressionManager.setValue('oh', this.mouth * round);
      }
    }

    const breath = Math.sin(time * 1.5);
    const chest = humanoid.getNormalizedBoneNode('chest') ?? humanoid.getNormalizedBoneNode('spine');
    if (chest) chest.rotation.x = this.forward * breath * 0.012;

    let yaw = Math.sin(time * 0.43) * 0.05;
    let pitch = Math.sin(time * 0.31 + 1.3) * 0.02; // Positive nods toward the camera.
    let roll = Math.sin(time * 0.27 + 0.4) * 0.02;
    yaw += (weights.get('ParamAngleX') ?? 0) * Math.PI / 6;
    pitch -= (weights.get('ParamAngleY') ?? 0) * Math.PI / 6;
    roll += (weights.get('ParamAngleZ') ?? 0) * Math.PI / 6;
    let gazeX = 0;
    let gazeY = 0;

    if (state === 'listening') {
      roll += 0.06;
      pitch += 0.03;
    } else if (state === 'thinking') {
      yaw += 0.14;
      pitch -= 0.07;
      gazeX = 0.5; // Eyes drift up and away while it works out what to say.
      gazeY = 0.35;
    } else if (state === 'speaking') {
      pitch += Math.sin(time * 5.1) * 0.012 * (0.4 + this.mouth);
      yaw += Math.sin(time * 2.3) * 0.02;
    }

    const ease = 1 - Math.exp(-delta * 7);
    this.headYaw += (yaw - this.headYaw) * ease;
    this.headPitch += (pitch - this.headPitch) * ease;
    this.headRoll += (roll - this.headRoll) * ease;
    this.gaze.position.x += (gazeX - this.gaze.position.x) * ease;
    this.gaze.position.y += (gazeY - this.gaze.position.y) * ease;

    // Split the motion between neck and head so it does not look like a hinge.
    const neck = humanoid.getNormalizedBoneNode('neck');
    const head = humanoid.getNormalizedBoneNode('head');
    for (const [bone, share] of [
      [neck, 0.4],
      [head, 0.6],
    ] as const) {
      if (!bone) continue;
      bone.rotation.set(
        this.forward * this.headPitch * share,
        this.headYaw * share,
        this.forward * this.headRoll * share,
      );
    }

    this.poseArms();
    this.vrm.update(delta); // Expressions, eye gaze, hair and cloth physics.
  }

  framing(): { x: number; y: number; z: number; height: number } {
    // The head bone sits at the base of the skull. Frame from just above the
    // hair down to the chest, scaled to the model's size.
    const scale = Math.max(0.5, this.headRest.y / 1.44);
    return {
      x: this.headRest.x,
      y: this.headRest.y - 0.08 * scale,
      z: this.headRest.z,
      height: 0.74 * scale,
    };
  }

  dispose(): void {
    if (this.vrm.lookAt) this.vrm.lookAt.target = null;
    this.gaze.removeFromParent();
    this.root.removeFromParent();
    this.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture && typeof ImageBitmap !== 'undefined' && value.image instanceof ImageBitmap) {
            value.image.close();
          }
        }
      }
    });
    VRMUtils.deepDispose(this.root);
  }

  private poseArms(): void {
    const { humanoid } = this.vrm;
    const left = humanoid.getNormalizedBoneNode('leftUpperArm');
    const right = humanoid.getNormalizedBoneNode('rightUpperArm');
    if (left) left.rotation.z = -this.forward * ARM_DROP_RADIANS;
    if (right) right.rotation.z = this.forward * ARM_DROP_RADIANS;
  }
}
