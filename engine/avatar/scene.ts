/**
 * The 3D scene: one three.js canvas, camera and lights, for the characters
 * that are 3D objects (a VRM, the stand-in).
 *
 * Made only when such a character is shown. A 2D character draws on a canvas
 * of its own and never needs it.
 */
import * as THREE from 'three';

import type { AvatarRenderer, AvatarZoom } from './protocol';

/** A character that lives in the 3D scene. */
export interface SceneAvatar extends AvatarRenderer {
  readonly root: THREE.Object3D;
  /** Where the camera should look, and how tall the framed area is (metres). */
  framing(): { x: number; y: number; z: number; height: number };
}

const CAMERA_FOV = 24;
/** Never frame narrower than this (metres), so shoulders stay in on tall screens. */
const MIN_FRAME_WIDTH = 0.5;

export class SceneView {
  readonly canvas = document.createElement('canvas');
  readonly camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.05, 20);

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private avatar: SceneAvatar | null = null;
  private readonly bounds = new THREE.Box3();
  private disposed = false;
  private zoom: AvatarZoom = 'full';

  constructor(onContextLost: () => void, options?: { preserveDrawingBuffer?: boolean }) {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: options?.preserveDrawingBuffer ?? false,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene.add(this.camera);
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(0.6, 1.2, 1.4);
    this.scene.add(key, new THREE.AmbientLight(0xffffff, 1.1));

    this.canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault(); // Lets the browser restore the context later.
      if (!this.disposed) onContextLost();
    });
  }

  /** Put a character in the scene. The one before it is the caller's to dispose. */
  show(avatar: SceneAvatar): void {
    this.avatar = avatar;
    this.scene.add(avatar.root);
    this.bounds.setFromObject(avatar.root, true);
    this.frameCamera();
  }

  resize(width: number, height: number, pixelRatio: number, zoom: AvatarZoom): void {
    this.zoom = zoom;
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.frameCamera();
  }

  draw(): void {
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.disposed = true;
    this.canvas.remove();
    this.renderer.dispose();
    this.renderer.forceContextLoss(); // Frees the GPU memory now, not at the next collection.
  }

  private frameCamera(): void {
    if (!this.avatar) return;
    const frame = this.avatar.framing();
    const { min, max } = this.bounds;
    const fullHeight = this.bounds.isEmpty() ? frame.height : (max.y - min.y) * 1.08;
    const top = this.zoom === 'face' || this.bounds.isEmpty()
      ? frame.y + frame.height / 2
      : max.y + fullHeight * 0.04;
    const targetHeight = this.zoom === 'full' ? fullHeight : this.zoom === 'half' ? fullHeight * 0.57 : frame.height * 0.63;
    const minWidth = this.zoom === 'full' ? Math.max(MIN_FRAME_WIDTH, (max.x - min.x) * 1.06)
      : this.zoom === 'half' ? MIN_FRAME_WIDTH : frame.height * 0.38;
    // Tall, narrow screens would crop the shoulders: frame taller instead, and
    // keep the top of the head where it was.
    const height = Math.max(targetHeight, minWidth / this.camera.aspect);
    const centreY = top - height / 2;
    const distance = height / 2 / Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV / 2));
    const front = this.bounds.isEmpty() ? frame.z : Math.max(frame.z, max.z);
    this.camera.position.set(frame.x, centreY, front + distance);
    this.camera.lookAt(frame.x, centreY, frame.z);
  }
}
