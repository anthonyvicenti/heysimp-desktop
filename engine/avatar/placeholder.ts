/**
 * Built-in stand-in character, drawn from a few shapes.
 *
 * It exists so the call screen works before a licensed VRM is supplied, and
 * so lip-sync, emotions and idle motion can be judged without any asset. It is
 * a test instrument, not launch art.
 */
import * as THREE from 'three';

import type { Emotion, StageState } from './protocol';
import type { SceneAvatar } from './scene';

const SKIN = 0xf2d3c0;
const HAIR = 0x3b2a4d;
const INK = 0x2a1f2e;
const SHIRT = 0x8a5cf0;
const BLUSH = 0xf08aa8;

const HEAD_Y = 1.52;
/** Half-sizes of the head, an ellipsoid. */
const SKULL = { x: 0.114, y: 0.127, z: 0.114 };
const BROW_Y = 0.05;
const MOUTH_Y = -0.046;
const BODY_WIDTH = 1.35;
const BODY_DEPTH = 0.8;

/**
 * Put a flat feature on the front of the head at (x, y), lying against the
 * curve of the face rather than floating in front of it or sinking into it.
 */
function placeOnFace(mesh: THREE.Mesh, x: number, y: number): void {
  const z = SKULL.z * Math.sqrt(Math.max(0, 1 - (x / SKULL.x) ** 2 - (y / SKULL.y) ** 2));
  const normal = new THREE.Vector3(x / SKULL.x ** 2, y / SKULL.y ** 2, z / SKULL.z ** 2).normalize();
  mesh.position.set(x, y, z).addScaledVector(normal, 0.0035);
  mesh.rotation.order = 'YXZ'; // Turn to face outward first; `rotation.z` then spins in place.
  mesh.rotation.y = Math.atan2(normal.x, normal.z);
  mesh.rotation.x = -Math.asin(normal.y);
}

interface Face {
  /** Vertical eye opening multiplier. */
  eyeOpen: number;
  /** Brow lift, metres. */
  browLift: number;
  /** Inner brow tilt, radians. Positive is worried, negative is cross. */
  browTilt: number;
  /** Closed-mouth curve: positive smiles, negative frowns. */
  smile: number;
  /** Mouth held open even when silent (surprise). */
  gape: number;
  blush: number;
}

const FACES: Record<Emotion, Face> = {
  neutral: { eyeOpen: 1, browLift: 0, browTilt: 0, smile: 0.25, gape: 0, blush: 0 },
  happy: { eyeOpen: 0.72, browLift: 0.006, browTilt: 0.08, smile: 1, gape: 0, blush: 0.8 },
  excited: { eyeOpen: 1.2, browLift: 0.012, browTilt: 0.08, smile: 1, gape: 0.3, blush: 0.8 },
  relaxed: { eyeOpen: 0.6, browLift: 0.002, browTilt: 0.05, smile: 0.6, gape: 0, blush: 0.3 },
  curious: { eyeOpen: 1.15, browLift: 0.01, browTilt: 0.05, smile: 0.2, gape: 0.1, blush: 0.1 },
  playful: { eyeOpen: 0.75, browLift: 0.004, browTilt: -0.1, smile: 0.9, gape: 0, blush: 0.4 },
  shy: { eyeOpen: 0.78, browLift: -0.002, browTilt: 0.2, smile: 0.5, gape: 0, blush: 1 },
  surprised: { eyeOpen: 1.3, browLift: 0.016, browTilt: 0.1, smile: 0, gape: 0.45, blush: 0.2 },
  concerned: { eyeOpen: 1.05, browLift: 0.004, browTilt: 0.45, smile: -0.4, gape: 0, blush: 0 },
  sad: { eyeOpen: 0.8, browLift: -0.002, browTilt: 0.42, smile: -0.8, gape: 0, blush: 0 },
  angry: { eyeOpen: 0.78, browLift: -0.008, browTilt: -0.45, smile: -0.55, gape: 0, blush: 0 },
};

function flat(color: number, opacity = 1): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    // The mouth line is flipped with a negative scale to frown, which would
    // otherwise turn it to face away and disappear.
    side: THREE.DoubleSide,
  });
}

function lit(color: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0 });
}

export class PlaceholderAvatar implements SceneAvatar {
  readonly kind = 'placeholder' as const;
  readonly root = new THREE.Group();

  private readonly head = new THREE.Group();
  private readonly body: THREE.Mesh;
  private readonly eyes: THREE.Mesh[] = [];
  private readonly brows: THREE.Mesh[] = [];
  private readonly cheeks: THREE.Mesh[] = [];
  private readonly mouthOpen: THREE.Mesh;
  private readonly mouthLine: THREE.Mesh;

  private face: Face = { ...FACES.neutral };
  private mouth = 0;
  private blink = 0;

  constructor() {
    // Shoulders and torso, running off the bottom of the frame.
    this.body = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 0.5, 8, 24), lit(SHIRT));
    this.body.scale.set(BODY_WIDTH, 1, BODY_DEPTH);
    this.body.position.y = 1.0;
    this.root.add(this.body);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.046, 0.1, 16), lit(SKIN));
    neck.position.y = 1.385;
    this.root.add(neck);

    this.head.position.y = HEAD_Y;
    this.root.add(this.head);

    const skull = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 32), lit(SKIN));
    skull.scale.set(SKULL.x, SKULL.y, SKULL.z);
    this.head.add(skull);

    // Hair: a cap tipped back so the forehead and brows show.
    const hair = new THREE.Mesh(
      new THREE.SphereGeometry(1, 40, 32, 0, Math.PI * 2, 0, Math.PI * 0.5),
      lit(HAIR),
    );
    hair.scale.set(SKULL.x * 1.07, SKULL.y * 1.07, SKULL.z * 1.09);
    hair.position.set(0, 0.006, -0.008);
    hair.rotation.x = -0.52;
    this.head.add(hair);

    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.CircleGeometry(0.016, 24), flat(INK));
      placeOnFace(eye, side * 0.042, 0.012);
      eye.scale.set(1, 1.35, 1);
      this.head.add(eye);
      this.eyes.push(eye);

      const glint = new THREE.Mesh(new THREE.CircleGeometry(0.0045, 12), flat(0xffffff));
      glint.position.set(0.005, 0.006, 0.001);
      eye.add(glint);

      const brow = new THREE.Mesh(new THREE.PlaneGeometry(0.034, 0.007), flat(HAIR));
      placeOnFace(brow, side * 0.042, BROW_Y);
      brow.userData.side = side;
      this.head.add(brow);
      this.brows.push(brow);

      const cheek = new THREE.Mesh(new THREE.CircleGeometry(0.016, 20), flat(BLUSH, 0));
      placeOnFace(cheek, side * 0.062, -0.024);
      this.head.add(cheek);
      this.cheeks.push(cheek);
    }

    this.mouthOpen = new THREE.Mesh(new THREE.CircleGeometry(0.02, 28), flat(0x6b2a3a));
    placeOnFace(this.mouthOpen, 0, MOUTH_Y - 0.004);
    this.head.add(this.mouthOpen);

    // Closed mouth: half a thin ring. Its vertical scale bends it from a
    // frown, through a flat line, to a smile.
    this.mouthLine = new THREE.Mesh(
      new THREE.RingGeometry(0.018, 0.0235, 28, 1, Math.PI, Math.PI),
      flat(INK),
    );
    placeOnFace(this.mouthLine, 0, MOUTH_Y);
    this.head.add(this.mouthLine);

    this.applyFace();
  }

  setMouth(open: number): void {
    this.mouth = open;
    this.applyFace();
  }

  setEmotions(weights: Readonly<Record<Emotion, number>>): void {
    const mixed: Face = { eyeOpen: 0, browLift: 0, browTilt: 0, smile: 0, gape: 0, blush: 0 };
    let total = 0;
    for (const name of Object.keys(FACES) as Emotion[]) {
      const weight = weights[name] ?? 0;
      if (weight <= 0) continue;
      total += weight;
      const face = FACES[name];
      for (const key of Object.keys(mixed) as (keyof Face)[]) mixed[key] += face[key] * weight;
    }
    if (total <= 0) {
      this.face = { ...FACES.neutral };
    } else {
      for (const key of Object.keys(mixed) as (keyof Face)[]) mixed[key] /= total;
      this.face = mixed;
    }
    this.applyFace();
  }

  setBlink(closed: number): void {
    this.blink = closed;
    this.applyFace();
  }

  update(delta: number, time: number, state: StageState): void {
    // Breathing.
    const breath = Math.sin(time * 1.5);
    this.body.scale.set(BODY_WIDTH + breath * 0.008, 1, BODY_DEPTH + breath * 0.014);
    this.head.position.y = HEAD_Y + breath * 0.003;

    // Slow drift so the head is never perfectly still.
    let yaw = Math.sin(time * 0.43) * 0.05;
    let pitch = Math.sin(time * 0.31 + 1.3) * 0.025;
    let roll = Math.sin(time * 0.27 + 0.4) * 0.02;

    if (state === 'listening') {
      roll += 0.07; // Head tilted: attentive.
      pitch += 0.03;
    } else if (state === 'thinking') {
      yaw += 0.16; // Looking up and away.
      pitch -= 0.1;
    } else if (state === 'speaking') {
      pitch += Math.sin(time * 5.1) * 0.012 * (0.4 + this.mouth);
      yaw += Math.sin(time * 2.3) * 0.02;
    }

    const ease = 1 - Math.exp(-Math.max(0, delta) * 7);
    this.head.rotation.y += (yaw - this.head.rotation.y) * ease;
    this.head.rotation.x += (pitch - this.head.rotation.x) * ease;
    this.head.rotation.z += (roll - this.head.rotation.z) * ease;
  }

  framing(): { x: number; y: number; z: number; height: number } {
    return { x: 0, y: HEAD_Y - 0.16, z: 0, height: 0.74 };
  }

  dispose(): void {
    this.root.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        (object.material as THREE.Material).dispose();
      }
    });
    this.root.removeFromParent();
  }

  private applyFace(): void {
    const { face } = this;
    const lids = Math.max(0.06, face.eyeOpen * (1 - this.blink));
    for (const eye of this.eyes) eye.scale.y = 1.35 * lids;

    for (const brow of this.brows) {
      const side = brow.userData.side as number;
      brow.position.y = BROW_Y + face.browLift;
      brow.rotation.z = -side * face.browTilt;
    }

    for (const cheek of this.cheeks) {
      (cheek.material as THREE.MeshBasicMaterial).opacity = face.blush * 0.55;
    }

    const open = Math.min(1, Math.max(this.mouth, face.gape));
    const speaking = open > 0.04;
    this.mouthOpen.visible = speaking;
    this.mouthLine.visible = !speaking;
    if (speaking) {
      // Wider when smiling, rounder when surprised.
      const width = 0.75 + face.smile * 0.2 - face.gape * 0.35;
      this.mouthOpen.scale.set(width, 0.18 + open * 0.95, 1);
    } else {
      // Never fully flat, or the line vanishes edge-on.
      const curve = Math.abs(face.smile) < 0.12 ? 0.12 : face.smile;
      this.mouthLine.scale.set(1, curve, 1);
      // A frown is the smile flipped upward, so drop it back to the same spot.
      this.mouthLine.position.y = MOUTH_Y - (curve < 0 ? 0.014 : 0);
    }
  }
}
