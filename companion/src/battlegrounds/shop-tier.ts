import type { Bitmap, StatSlot } from './stats.ts'

// At shop size the stars are only a few pixels wide. Compression can join
// nearby stars or wash out the tips. Match the whole pattern on a purple
// flag and require light at every expected center.
const radius = 11, halfHeight = 12
const width = 2 * radius + 1, cells = width * (2 * halfHeight + 1)
const pair = (y: number) => [[-6, y], [6, y]]
const layouts = [
  [[0, 0]], pair(0), [...pair(-4), [0, 4]], [...pair(-4), ...pair(4)],
  [...pair(-8), [0, 0], ...pair(8)], [...pair(-8), ...pair(0), ...pair(8)],
]
const patterns = layouts.flatMap((layout, i) => [1, .88].map(size => {
  const points = layout.map(([x, y]) => [Math.round(x * size), Math.round(y * size)])
  const centers = points.map(([x, y]) => (halfHeight + y) * width + radius + x)
  const indices: number[] = [], weights: number[] = []
  let sum = 0, squares = 0
  for (let y = -halfHeight; y <= halfHeight; y++) {
    for (let x = -radius; x <= radius; x++) {
      const distance = Math.min(...points.map(([cx, cy]) => (cx - x) ** 2 + (cy - y) ** 2))
      const weight = Math.min(1, 1.3 - distance / 16)
      if (weight <= 0) continue
      indices.push((halfHeight + y) * width + radius + x)
      weights.push(weight)
      sum += weight
      squares += weight * weight
    }
  }
  return { tier: i + 1, centers, indices, weights, mean: sum / cells, norm: Math.sqrt(squares - sum * sum / cells) }
}))

export function shopTier(image: Bitmap, slot: StatSlot) {
  return flagTier(image, slot.x, slot.y - .069 * image.height)
}

export function flagTier(image: Bitmap, cx: number, cy: number) {
  const { data, height } = image
  const s = height / 823
  if (height < 420 || data.length !== image.width * height * 4 || cx < 17 * s || image.width - cx < 17 * s
    || cy < 19 * s || height - cy < 19 * s) return
  const stride = width + 6
  const patch = new Float32Array(stride * (2 * halfHeight + 8))
  let purple = 0, gold = 0, next = 0
  for (let y = -halfHeight - 4; y <= halfHeight + 3; ++y) {
    const row = Math.round(cy + y * s) * image.width
    for (let x = -radius - 3; x <= radius + 3; ++x) {
      const p = 4 * (row + Math.round(cx + x * s))
      const r = data[p + 2], g = data[p + 1], b = data[p]
      if (Math.abs(x) <= radius && Math.abs(y) <= halfHeight) {
        if (r > 64 && b > 54 && r - g > 28 && b - g > 22) purple++
        if (r > 125 && g > 85 && r - b > 38 && g - b > 15) gold++
      }
      patch[next++] = Math.max(0, Math.min(1, (g + .28 * (r - b) - 45) / 130))
    }
  }
  if (purple < 76 || gold < 6) return

  // The flag can move slightly relative to the portrait during Recruit.
  const samples = new Float32Array(cells)
  const scores = Array<number>(7).fill(0)
  let best = 0, dimmest = 0
  for (let dy = 0; dy <= 7; ++dy) {
    for (let dx = 0; dx <= 6; ++dx) {
      let sum = 0, squares = 0, n = 0
      for (let y = 0; y <= 2 * halfHeight; y++) {
        const row = stride * (dy + y) + dx
        for (let x = 0; x < width; x++) {
          const value = patch[row + x]
          samples[n++] = value
          sum += value
          squares += value * value
        }
      }
      const norm = Math.sqrt(squares - sum * sum / cells)
      if (norm < .13 * Math.sqrt(cells)) continue
      for (const { tier, mean, indices, weights, centers, norm: scale } of patterns) {
        let dot = -mean * sum
        for (let j = 0; j < indices.length; ++j) dot += weights[j] * samples[indices[j]]
        const score = dot / (norm * scale)
        if (score <= scores[tier]) continue
        scores[tier] = score
        if (score < scores[best]) continue
        best = tier
        dimmest = 1
        for (const at of centers) {
          let light = 0
          for (let y = -2; y <= 2; y++)
            for (let x = -2; x <= 2; x++) light += samples[at + y * width + x]
          dimmest = Math.min(dimmest, light / 25)
        }
      }
    }
  }
  if (scores[best] < .55 || dimmest < .42) return
  for (let i = 1; i <= 6; i++) if (i !== best && scores[best] - scores[i] < .105) return
  return best
}
