import type { Bitmap } from './stats.ts'
import { countStars } from './tavern.ts'

// The classic expanded portrait covers the warbands. Its parchment shows
// a purple Tavern flag, a blue stack of cards and a red streak counter.
// Only the flag supplies a tier. A glowing sidebar rim can belong to a
// different hero, so the caller must also match the large portrait.
export function profileTier({ width, height, data }: Bitmap, centers: { y: number }[]) {
  const scale = (centers[7].y - centers[0].y) / (7 * 71.6)
  const top = centers[0].y - 156 * scale
  if (scale < .45 || scale > height / 710) return
  const at = (x: number, y: number) => 4 * (Math.round(top + scale * y) * width + Math.round(width / 2 + scale * x))
  // Both blurred Tavern controls remain visible above the profile. Refuse
  // to classify a combat view or a hidden toolbar as a Recruit turn.
  for (const [x, y] of [[-128, 159], [128, 149]]) {
    let middle = 0, edges = 0
    for (let j = -5; j <= 5; j += 5) {
      for (const i of [-24, -4, 4, 24]) {
        const p = at(x + i, y + j)
        if (Math.abs(data[p] - data[p + 2]) > 12 || Math.abs(data[p + 1] - data[p + 2]) > 12) return
        if (Math.abs(i) === 24) edges += data[p + 1]
        else middle += data[p + 1]
      }
    }
    if (middle - edges < 150) return
  }
  let first = 0, last = 0, rows = 0
  for (let y = 55; y <= 590; y++) {
    let purple = 0
    for (let x = 85; x <= 115; x++) {
      const p = at(x, y)
      const r = data[p + 2], g = data[p + 1], b = data[p]
      if (r > 64 && b > 58 && r - g > 34 && b - g > 25) purple++
    }
    if (purple >= 9) {
      if (!first) first = y
      last = y
      rows++
    }
  }
  if (last - first < 29 || last - first > 40 || rows < 15) return
  const cy = (first + last) / 2
  let paper = 0, blue = 0, red = 0
  for (let i = 65; i <= 285; i += 5) {
    for (const dy of [-45, 39]) {
      const p = at(i, cy + dy)
      const r = data[p + 2], g = data[p + 1], b = data[p]
      if (r > 110 && r - g > 12 && r - g < 53 && g - b > 12 && g - b < 50) paper++
    }
  }
  for (let j = -22; j <= 22; j += 2) {
    for (let i = -22; i <= 22; i += 2) {
      const arrow = at(194 + i, cy + j), flame = at(260 + i, cy + j)
      if (data[arrow] > 125 && data[arrow] - data[arrow + 2] > 64) blue++
      if (data[flame + 2] > 128 && data[flame + 2] - data[flame + 1] > 75) red++
    }
  }
  if (paper < 72 || red < 80 || blue < 43) return
  const read = (size: number) => countStars((x, y, test) => {
    const p = at(100 + x * size, cy + y * size)
    return test(data[p + 2], data[p + 1], data[p])
  })
  const tiers = [.86, .92, .98].map(read).filter(t => t != null)
  if (tiers.length >= 2 && tiers.every(t => t === tiers[0])) return { tier: tiers[0], y: top + scale * (cy + 100) }
}
