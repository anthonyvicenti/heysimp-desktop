import { placeWindow, type Point, type Rect, workAreaFor } from './geometry';

/** The avatar stage's existing camera presets. Size is independent of the camera. */
export const FRAMES = [
  { level: 'full', label: 'Full body' },
  { level: 'half', label: 'Waist up' },
  { level: 'face', label: 'Head only' },
] as const;
export const SIZES = [50, 75, 100, 125, 150] as const;
export interface Appearance {
  frame: (typeof FRAMES)[number]['level'];
  size: (typeof SIZES)[number];
}

export function readAppearance(value?: Partial<Appearance> | null): Appearance {
  return {
    frame: FRAMES.find(({ level }) => level === value?.frame)?.level ?? 'full',
    size: SIZES.find((size) => size === value?.size) ?? 100,
  };
}

// Keep the original 380 × 400 stage at 100%. Text and controls stay at normal size.
const STAGE_HEIGHT = 400;
const PANEL_HEIGHT = 240;
export const STAGE_ASPECT = 380 / STAGE_HEIGHT;

export function characterHeight(windowHeight: number): number {
  return Math.min(windowHeight, Math.max(STAGE_HEIGHT / 2, windowHeight - PANEL_HEIGHT));
}

/** Restore at the saved top left. For a resize or drag, keep the bottom
 * centre anchored on the current display, including displays left of primary. */
export function overlayBounds(size: Appearance['size'], areas: readonly Rect[], at?: Point | Rect): Rect {
  const height = STAGE_HEIGHT * size / 100;
  const desired = { width: Math.max(380, Math.round(height * STAGE_ASPECT)), height: height + PANEL_HEIGHT };
  const previous = at && 'width' in at ? at : undefined;
  const area = (at && workAreaFor(previous ?? { ...at, ...desired }, areas)) ?? areas[0];
  if (!area) return { ...desired, x: 0, y: 0 };
  const fitted = {
    width: Math.min(desired.width, area.width),
    height: Math.min(desired.height, area.height),
  };
  const anchor = previous ? {
    x: previous.x + (previous.width - fitted.width) / 2,
    y: previous.y + previous.height - fitted.height,
  } : at;
  return { ...fitted, ...placeWindow(anchor, fitted, [area], Math.min(16, area.width - fitted.width)) };
}
