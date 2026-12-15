import type { SourceFrame } from '../contracts/modules.ts'
import { minNoticeScale, noticeSizes } from './announcement.ts'
import type { Bitmap } from './stats.ts'
import { countStars } from './tavern.ts'

type Center = { x: number; y: number }
type Sidebar = { self: number; living: number[]; centers: Center[] }

// The notification is a white, left-pointing balloon around a small purple
// banner. It can overlap a Discover card. Look only alongside an identified
// living rival, never inside the portrait, its rank disc or the shop.
export function announcedTier({ data, width, height }: Bitmap, center: Center) {
  const scale = height / 823
  // As a notice animates it shrinks toward the play area. Keep the speech
  // tail, white margins and banner at the same scale throughout the read.
  for (const zoom of noticeSizes) {
    if (zoom * scale < minNoticeScale) break
    const cx = center.x + scale * (58 + (1 - zoom) * 40)
    const cy = center.y + scale * (2 + (1 - zoom) * 7)
    const value = balloon(data, (dx, dy) => 4 * (Math.round(cy + zoom * scale * dy) * width
      + Math.round(cx + zoom * scale * (dx - 58))))
    if (value) return value
  }
}

function balloon(data: Uint8Array, at: (dx: number, dy: number) => number) {
  const white = (dx: number, dy: number) => {
    const p = at(dx, dy)
    const r = data[p + 2], g = data[p + 1], b = data[p]
    return r > 177 && g > 170 && b > 142 && r - b < 62 && b - r < 42
  }
  // Test both margins before doing the more expensive star count. Allow a
  // little motion between the balloon and the portrait as it animates.
  if (!white(30, 0) || !white(87, 0)) return
  let left = 0, right = 0, tail = 0
  for (let y = -14; y <= 14; y += 2) {
    for (let x = 25; x <= 35; x += 2) {
      if (white(58 - x, y)) left++
      if (white(58 + x, y)) right++
    }
    if (white(12, y)) tail++
  }
  if (left < 64 || right < 64 || tail < 2 || tail > 11) return
  // Find the purple core first. A shifted crop that cuts off a row of stars
  // could otherwise make a high-tier banner look like a lower one.
  let n = 0, sumX = 0, sumY = 0
  for (let dy = -17; dy <= 17; ++dy) {
    for (let dx = 42; dx <= 74; ++dx) {
      const p = at(dx, dy)
      const r = data[p + 2], g = data[p + 1], b = data[p]
      if (r > 64 && b > 58 && r - g > 34 && b - g > 25) {
        sumX += dx
        sumY += dy
        n++
      }
    }
  }
  if (n < 120 || n > 760) return
  const cx = sumX / n, cy = sumY / n
  if (Math.abs(cx - 58) > 6 || Math.abs(cy) > 6) return
  let tier: number | undefined
  let agreements = 0
  for (const size of [.64, .68, .72]) {
    const value = countStars((x, y, test) => {
      const p = at(cx + x * size, cy + y * size)
      return test(data[p + 2], data[p + 1], data[p])
    })
    if (value == null) continue
    if (value < 2 || tier && value !== tier) return
    tier = value
    agreements++
  }
  if (agreements >= 2) return tier
}

// A live window can show several upgrades seconds apart. Only keep a
// one-way contrast signature for checking that a portrait is still in the
// same place. Neither the signature nor any pixels leave this reader.
function signature({ data, width, height }: Bitmap, center: Center) {
  const scale = height / 823
  const values = []
  for (let y = -12; y <= 12; y += 8) {
    // Keep clear of the balloon tip when it slides over the right edge.
    for (let x = -15; x <= 3; x += 6) {
      let light = 0, color = 0
      for (let j = -2; j <= 2; j += 2) {
        for (let i = -2; i <= 2; i += 2) {
          const p = 4 * (Math.round(center.y + (y + j) * scale) * width + Math.round(center.x + (x + i) * scale))
          light += (data[p] + data[p + 2] + 2 * data[p + 1]) / 36
          color += (data[p + 2] - data[p]) / 9
        }
      }
      values.push({ light, color })
    }
  }
  const mean = values.reduce((sum, point) => sum + point.light, 0) / values.length
  if (values.filter(p => Math.abs(p.light - mean) > 12).length < 5) return
  let bits = 0
  for (const point of values) bits = bits << 2 | Number(point.light > mean) << 1 | Number(point.color > 0)
  return bits
}

function same(a?: number, b?: number) {
  if (a == null || b == null) return false
  let difference = a ^ b
  for (let i = 0; i < 4; ++i) difference &= difference - 1
  return difference === 0
}

export function lobbyReader() {
  type Notice = { tier: number; seen: number; portrait: number }
  const notices = new Map<number, Notice>()
  let last: { frame: SourceFrame; order: string; self?: number } | undefined
  function clear() {
    notices.clear()
    last = undefined
  }
  function read(frame: SourceFrame, image: Bitmap, sidebar?: Sidebar, profile?: { index: number; tier: number }) {
    if (!sidebar) {
      clear()
      return
    }
    const { centers, living, self } = sidebar
    const order = self + '/' + living.join(',')
    const ours = signature(image, centers[self])
    if (!last || frame.runId !== last.frame.runId || frame.sourceId !== last.frame.sourceId
      || frame.generation !== last.frame.generation || frame.sequence <= last.frame.sequence
      || frame.atMs < last.frame.atMs || order !== last.order || !same(ours, last.self)) clear()
    last = { frame, order, self: ours }
    const row = living.filter(index => index !== self).map(index => {
      const tier = profile?.index === index ? profile.tier : announcedTier(image, centers[index])
      const prior = notices.get(index)
      if (!tier && !prior) return null
      const portrait = signature(image, centers[index])
      if (tier == null && prior && frame.atMs - prior.seen <= 20000 && same(prior.portrait, portrait))
        return String(prior.tier)
      if (tier && portrait != null) notices.set(index, { tier, seen: frame.atMs, portrait })
      else notices.delete(index)
      return tier ? String(tier) : null
    })
    return row.some(Boolean) ? row : undefined
  }
  return { read, clear }
}
