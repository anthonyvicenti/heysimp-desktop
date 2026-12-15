import type { Bitmap } from './stats.ts'

type Point = { x: number; y: number }

// Match only the artwork inside the portraits. The outer glow can mark the
// upcoming fight even while the player inspects a completely different hero.
const side = 13
const count = side * side
const radius = 15
const patch = () => ({ pixels: new Float32Array(count * 3), means: [0, 0, 0], norm: 0 })
type Patch = ReturnType<typeof patch>

function sample({ width, height, data }: Bitmap, x: number, y: number, scale: number, out: Patch) {
  const size = radius * scale
  if (x - size < 0 || y - size < 0 || x + size >= width - 1 || y + size >= height - 1) return false
  const { pixels, means } = out
  means.fill(0)
  const step = 2 * size / (side - 1)
  let k = 0
  // On a small capture even a half-pixel shift can hide the same artwork.
  for (let j = 0; j < side; j++) {
    const py = y - size + j * step
    const row = Math.floor(py)
    const fy = py - row
    for (let i = 0; i < side; i++) {
      const px = x - size + i * step
      const col = Math.floor(px)
      const fx = px - col
      const p = (row * width + col) * 4
      const q = p + width * 4
      for (let c = 0; c < 3; c++) {
        const top = (1 - fx) * data[p + c] + fx * data[p + c + 4]
        const bottom = (1 - fx) * data[q + c] + fx * data[q + c + 4]
        pixels[k] = (1 - fy) * top + fy * bottom
        means[c] += pixels[k++]
      }
    }
  }
  for (let c = 0; c < 3; c++) means[c] /= count
  let energy = 0
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] -= means[i % 3]
    energy += pixels[i] * pixels[i]
  }
  out.norm = Math.sqrt(energy)
  return energy > pixels.length * 15 ** 2
}

function hasDetail({ pixels, norm }: Patch) {
  // A smooth gradient can correlate strongly with many unrelated crops.
  let detail = 0
  const stride = side * 3
  for (let i = stride; i < pixels.length - stride; i++) {
    if (i % stride < 3 || i % stride >= stride - 3) continue
    const diff = 4 * pixels[i] - pixels[i - 3] - pixels[i + 3] - pixels[i - stride] - pixels[i + stride]
    detail += diff * diff
  }
  return detail >= norm * norm * .15
}

function compare(a: Patch, b: Patch) {
  // A matching silhouette in a different palette isn't enough.
  for (let i = 0; i < 3; i++) if (Math.abs(a.means[i] - b.means[i]) > 45) return 0
  let dot = 0
  for (let i = 0; i < a.pixels.length; i++) dot += a.pixels[i] * b.pixels[i]
  return dot / (a.norm * b.norm)
}

/** Returns the original zero-based solo sidebar slot, including self. The
 * caller verifies the profile panel and determines the living opponents. */
export function profileMatch(image: Bitmap, centers: readonly Point[], y: number): number | undefined {
  const { width, height, data } = image
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || height < 420 || width < height * 1.2
    || data.length !== width * height * 4 || centers.length !== 8 || !Number.isFinite(y)) return
  const scale = height / 823
  const slots: Patch[] = []
  for (const center of centers) {
    const small = patch()
    if (!Number.isFinite(center.x) || !Number.isFinite(center.y)
      || !sample(image, center.x, center.y, scale, small) || !hasDetail(small)) return
    slots.push(small)
  }
  const scores = new Float32Array(slots.length)
  const peaks: (Point & { zoom: number })[] = []
  const large = patch()
  // Sidebar crops zoom differently for each hero. Search a small range of
  // offsets and sizes around the panel center, retaining one score per hero.
  for (let zoom = 2; zoom <= 3.5; zoom += .25) {
    for (let dy = -28; dy <= 16; dy += 4) {
      for (let dx = -28; dx <= 12; dx += 4) {
        const x = width / 2 + (dx - 315) * scale
        const cy = y + dy * scale
        if (!sample(image, x, cy, scale * zoom, large)) continue
        for (let i = 0; i < slots.length; i++) {
          const score = compare(slots[i], large)
          if (score > scores[i]) {
            scores[i] = score
            if (score > .5) peaks[i] = { x, y: cy, zoom }
          }
        }
      }
    }
  }
  // Refine plausible candidates only, keeping the confidence cutoffs even
  // on low-resolution captures where the sidebar can be 20 pixels across.
  for (const [i, peak] of peaks.entries()) {
    if (!peak) continue
    for (const dz of [-.125, 0, .125]) {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (sample(image, peak.x + dx * scale, peak.y + dy * scale, scale * (peak.zoom + dz), large)) {
            scores[i] = Math.max(scores[i], compare(slots[i], large))
          }
        }
      }
    }
  }
  const best = Math.max(...scores)
  if (best < .72) return
  const index = scores.indexOf(best)
  scores[index] = 0
  if (best - Math.max(...scores) >= .12) return index
}
