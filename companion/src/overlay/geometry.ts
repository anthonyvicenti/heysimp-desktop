import type { Point, Rectangle } from 'electron'

// Like the V3 overlay, all placement and drag offsets are in Electron DIPs.
// This retains the anchor when a display with a different scale factor takes over.
export function position(areas: readonly Rectangle[], at?: Point): Rectangle {
  const size = { width: 388, height: 268 }
  if (!areas.length) return { ...size, x: 0, y: 0 }
  let best = areas[0]
  let overlap = 0
  if (at) {
    for (const area of areas) {
      const dx = Math.min(area.x + area.width, at.x + size.width) - Math.max(area.x, at.x)
      const dy = Math.min(area.y + area.height, at.y + size.height) - Math.max(area.y, at.y)
      if (dx > 0 && dy > 0 && dx * dy > overlap) {
        best = area
        overlap = dx * dy
      }
    }
  }
  const width = Math.min(size.width, best.width)
  const height = Math.min(size.height, best.height)
  const right = best.x + best.width - width
  const bottom = best.y + best.height - height
  const x = overlap && at ? at.x : right - 8
  const y = overlap && at ? at.y : bottom - 8
  return {
    x: Math.round(Math.max(best.x, Math.min(x, right))),
    y: Math.round(Math.max(best.y, Math.min(y, bottom))),
    width, height,
  }
}

export function drag(from: Point, cursor: Point, now: Point): Point {
  return { x: Math.round(from.x + now.x - cursor.x), y: Math.round(from.y + now.y - cursor.y) }
}

// The renderer can report only rectangles relative to its own window.
export function hotAreas(value: unknown): Rectangle[] {
  if (!Array.isArray(value) || value.length > 16) return []
  const result: Rectangle[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const { x, y, width, height } = entry as Rectangle
    if ([x, y, width, height].every(n => Number.isFinite(n) && Math.abs(n) <= 4096)
        && width > 0 && height > 0) result.push({ x, y, width, height })
  }
  return result
}

export function hits(cursor: Point, origin: Point, areas: readonly Rectangle[]) {
  const x = cursor.x - origin.x
  const y = cursor.y - origin.y
  return areas.some(r => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height)
}
