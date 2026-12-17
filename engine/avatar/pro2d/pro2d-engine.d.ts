/**
 * Type declarations for the subset of the Pro2D WebGL2 renderer engine used by
 * the avatar stage (`pro2d-engine.js`).
 */
export interface Pro2dParameter {
  id: string;
  min: number;
  default: number;
  max: number;
}

export interface Pro2dLoadModelOptions {
  signal?: AbortSignal | null;
  portraitParams?: Readonly<Record<string, number>> | null;
}

export function selectPortraitAssets(
  modelJson: unknown,
  portraitParams?: Readonly<Record<string, number>> | null,
): {
  activeMeshes: unknown[];
  uniqueTexPaths: Set<string>;
  activeViewByMesh: Map<unknown, Set<number>>;
};

export class Pro2DEngine {
  constructor(canvas: HTMLCanvasElement, options?: { bgColor?: [number, number, number, number] });

  readonly gl: WebGL2RenderingContext;
  /**
   * The size, in model units, of the area drawn across the whole canvas at
   * zoom 1. Set from the model when it loads.
   */
  canvasWidth: number;
  canvasHeight: number;
  physicsEnabled: boolean;
  /** Multiplies the spring chains in the "breast" group (default 1). */
  breastBounceScale: number;
  readonly paramDefs: Map<string, Pro2dParameter>;

  /** `textureMap` gives an image (or its URL) for each texture path in the model. */
  loadModel(
    model: unknown,
    textureBaseUrl?: string,
    textureMap?: Readonly<Record<string, string | TexImageSource>> | null,
    textureQuery?: string,
    options?: Pro2dLoadModelOptions | null,
  ): Promise<void>;

  /** Values are clamped to the parameter's range. */
  setParam(id: string, value: number): void;
  getParam(id: string): number;
  resetParams(): void;
  /** Centre of the view in model units, and magnification. */
  setCamera(x: number, y: number, zoom: number): void;
  /** Run physics and deform every mesh. Call once a frame, before `render`. */
  update(deltaSeconds?: number): void;
  render(): void;
}
