/**
 * Where the window sits, and which parts of it catch the mouse.
 *
 * The window is a transparent rectangle bigger than the character. Clicks
 * fall through it to whatever is underneath, except over the "hot" rectangles
 * the window reports: the character and whatever bubbles are showing.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

/** More rectangles than the window could ever have things to click. */
export const MAX_HOT_RECTS = 40;
const MAX_COORDINATE = 10_000;

function isRect(value: unknown): value is Rect {
  if (typeof value !== 'object' || value === null) return false;
  const { x, y, width, height } = value as Record<string, unknown>;
  return [x, y, width, height].every(
    (n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= MAX_COORDINATE,
  );
}

/** The hot rectangles a window reported, with anything malformed or empty left out. */
export function cleanRects(data: unknown): Rect[] {
  if (!Array.isArray(data)) return [];
  const rects: Rect[] = [];
  for (const entry of data) {
    if (rects.length === MAX_HOT_RECTS) break;
    if (!isRect(entry) || entry.width <= 0 || entry.height <= 0) continue;
    rects.push({ x: entry.x, y: entry.y, width: entry.width, height: entry.height });
  }
  return rects;
}

export function pointInRects(point: Point, rects: readonly Rect[]): boolean {
  return rects.some(
    (rect) =>
      point.x >= rect.x &&
      point.x < rect.x + rect.width &&
      point.y >= rect.y &&
      point.y < rect.y + rect.height,
  );
}

function overlap(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/** Prefer the monitor that holds most of the window before fitting it. */
export function workAreaFor(wanted: Rect, workAreas: readonly Rect[]): Rect | undefined {
  let best: Rect | undefined;
  let most = 0;
  for (const area of workAreas) {
    const shared = overlap(wanted, area);
    if (shared > most) {
      most = shared;
      best = area;
    }
  }
  return best;
}

/**
 * Where to put the window.
 *
 * The remembered place if it is still on a screen (a monitor may have been
 * unplugged since), nudged fully into view. Otherwise the bottom-right corner
 * of the main screen.
 */
export function placeWindow(
  saved: unknown,
  size: Size,
  workAreas: readonly Rect[],
  margin = 16,
): Point {
  const main = workAreas[0];
  if (!main) return { x: 0, y: 0 };
  const corner: Point = {
    x: Math.round(main.x + main.width - size.width - margin),
    y: Math.round(main.y + main.height - size.height),
  };
  if (typeof saved !== 'object' || saved === null) return corner;
  const { x, y } = saved as Record<string, unknown>;
  if (typeof x !== 'number' || typeof y !== 'number') return corner;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return corner;

  const best = workAreaFor({ x, y, width: size.width, height: size.height }, workAreas);
  if (!best) return corner;
  // She may hang off the bottom of the screen a little; never off the sides or top.
  const maxX = Math.max(best.x, best.x + best.width - size.width);
  const maxY = Math.max(best.y, best.y + best.height - size.height);
  return {
    x: Math.round(Math.min(Math.max(x, best.x), maxX)),
    y: Math.round(Math.min(Math.max(y, best.y), maxY)),
  };
}

/** Where the window goes while it is being dragged, from where the drag began. */
export function draggedTo(windowAtStart: Point, pointerAtStart: Point, pointerNow: Point): Point {
  return {
    x: Math.round(windowAtStart.x + pointerNow.x - pointerAtStart.x),
    y: Math.round(windowAtStart.y + pointerNow.y - pointerAtStart.y),
  };
}

/**
 * Center a window of `desired` size inside the matching monitor's work area
 * (falling back to the primary monitor), clamping dimensions so it never
 * overflows smaller or scaled displays.
 */
export function centerWindowBounds(
  desired: Size,
  workAreas: readonly Rect[],
  anchor?: Point | Rect,
): Rect {
  const probe: Rect | undefined = anchor
    ? ('width' in anchor ? anchor : { ...anchor, ...desired })
    : undefined;
  const area = (probe && workAreaFor(probe, workAreas)) ?? workAreas[0];
  if (!area) {
    return { x: 0, y: 0, width: Math.round(desired.width), height: Math.round(desired.height) };
  }
  const width = Math.max(1, Math.min(Math.round(desired.width), Math.round(area.width)));
  const height = Math.max(1, Math.min(Math.round(desired.height), Math.round(area.height)));
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
  };
}
