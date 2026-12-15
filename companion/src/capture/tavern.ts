import { minNoticeScale, noticeSizes } from '../battlegrounds/announcement.ts'

// A gold digit can fall entirely between two points on the general motion
// grid. Keep small ink masks inside the picker. Only the approved reader
// interprets a number or decides whether a board is actually present.
type Mask = { ink: Uint8Array; visible: boolean }
type Counters = { gold: Mask; upgrade: Mask; tier: Mask; lobby: Mask }
const side = 24
const area = side * side

export function sampleCounters(rgba: Uint8ClampedArray, width: number, height: number): Counters | undefined {
  if (height < 420 || width < 1.2 * height || rgba.length !== width * height * 4) return
  const scale = height / 823
  function mask(kind: keyof Counters, left: number, top: number, w: number, h: number, zoom = 1): Mask {
    const ink = new Uint8Array(w * h)
    let count = 0, purple = 0
    for (let y = 0; y < h; y++) {
      const row = Math.floor((top + (y + .5) * zoom) * scale) * width
      for (let x = 0; x < w; x++) {
        const i = 4 * (row + Math.floor(width / 2 + (left + (x + .5) * zoom) * scale))
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2]
        // Leave a neutral band on antialiased edges to ignore brightness jitter.
        let strength: number
        if (kind === 'tier' || kind === 'lobby') {
          if (r > 64 && b > 58 && r - g > 34 && b - g > 25) purple++
          strength = Math.min(r - 130, g - 90, r - b - 72, g - b - 40, 80 - (r - g))
        } else {
          // A discounted or increased upgrade can be green or red.
          const low = Math.min(r, g, b)
          const white = Math.min(low - 165, 85 - (Math.max(r, g, b) - low))
          strength = kind === 'gold' ? white : Math.max(white,
            Math.min(g - 121, g - r - 48, g - b - 35), Math.min(r - 153, r - g - 100, r - b - 105))
        }
        const mark = strength >= (kind === 'lobby' ? 10 : 15) ? 2 : strength <= -15 ? 0 : 1
        ink[y * w + x] = mark
        if (mark === 2) count++
      }
    }
    if (kind === 'lobby') return { ink, visible: purple >= 150 && count >= 12 }
    return { ink, visible: kind === 'tier' ? purple >= 300 : count >= 40 && count <= 500 }
  }
  // A sidebar announcement can sit further right on a highlighted row.
  // Locate both white flanks before sampling a small shield between them.
  function white(x: number, y: number) {
    const col = Math.floor(width / 2 + x * scale)
    if (col < 0) return false
    const p = 4 * (Math.floor(y * scale) * width + col)
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2]
    const low = Math.min(r, g, b)
    return low > 174 && Math.max(r, g, b) - low < 53
  }
  function flank(x: number, y: number, zoom: number) {
    let count = 0
    for (let dy = -12; dy <= 12; dy += 6) {
      for (let dx = -4; dx <= 4; dx += 4) {
        if (white(x + dx * zoom, y + dy * zoom)) count++
      }
    }
    return count >= 11
  }
  // Notices shrink toward the board and can shift down in a window.
  // Match the reader's scale range and normalize the shield before diffing.
  function announcement(row: number) {
    for (const zoom of noticeSizes) {
      if (zoom * scale < minNoticeScale) break
      const radius = 30 * zoom
      const stepX = zoom < .5 ? 1 : 2
      const stepY = zoom < .5 ? 1 : 4
      let sumX = 0, sumY = 0, hits = 0
      for (let dy = -8; dy <= 24; dy += stepY) {
        const y = row + dy
        for (let x = -464; x <= -386; x += stepX) {
          if (!white(x - radius, y) || !white(x + radius, y) || white(x, y)) continue
          if (!flank(x - radius, y, zoom) || !flank(x + radius, y, zoom)) continue
          sumX += x
          sumY += y
          hits++
        }
      }
      if (hits) {
        const pos = side * zoom / 2
        const shield = mask('lobby', sumX / hits - pos, sumY / hits - pos, side, side, zoom)
        if (shield.visible) return shield
      }
    }
  }
  const lobby = { ink: new Uint8Array(8 * area), visible: false }
  for (let i = 0; i < 8; i++) {
    const shield = announcement(157 + 72 * i)
    if (!shield) continue
    // Keep a neutral border around gold ink. A slight shift of the bubble
    // should not look like a different announcement.
    lobby.visible = true
    for (let j = 0; j < side; j++) {
      for (let k = 0; k < side; k++) {
        if (shield.ink[j * side + k] !== 2) continue
        for (let v = Math.max(0, j - 2); v <= Math.min(side - 1, j + 2); v++) {
          for (let u = Math.max(0, k - 2); u <= Math.min(side - 1, k + 2); u++) {
            if (!shield.ink[v * side + u]) shield.ink[v * side + u] = 1
          }
        }
      }
    }
    lobby.ink.set(shield.ink, i * area)
  }
  return {
    gold: mask('gold', 196, 745, 78, 52),
    upgrade: mask('upgrade', -173, 75, 82, 62),
    tier: mask('tier', -85, 132, 57, 59),
    lobby,
  }
}

function changed(a: Mask, b: Mask, minimum: number) {
  if (!a.visible || !b.visible) return false
  let count = 0
  for (let i = 0; i < a.ink.length; i++) {
    if (Math.abs(a.ink[i] - b.ink[i]) === 2 && ++count >= minimum) return true
  }
  return false
}

function newAnnouncement(a: Mask, b: Mask) {
  if (!b.visible) return false
  if (!a.visible) return true
  for (let start = 0; start < b.ink.length; start += area) {
    let present = false, changes = 0
    for (let i = start; i < start + area; i++) {
      if (b.ink[i] === 2) present = true
      if (Math.abs(a.ink[i] - b.ink[i]) === 2) changes++
    }
    if (present && changes >= 12) return true
  }
  return false
}

export function countersDiffer(a?: Counters, b?: Counters, announcementsOnly = false) {
  return !!a && !!b && (newAnnouncement(a.lobby, b.lobby)
    || !announcementsOnly && (changed(a.gold, b.gold, 12) || changed(a.upgrade, b.upgrade, 32)
      || changed(a.tier, b.tier, 80)))
}
