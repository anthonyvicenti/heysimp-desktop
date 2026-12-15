import minions from './portraits.json' with { type: 'json' }
import type { Bitmap, StatSlot } from './stats.ts'

// Normalized cross-correlation on the interior of the portrait. Keep the
// reference vectors packed until the first approved Battlegrounds reading.
const dimensions = 7 * 9 * 3
const matrices = new WeakMap<string[][], Float32Array>()
function references(portraits: string[][]) {
  const cached = matrices.get(portraits)
  if (cached) return cached
  const matrix = new Float32Array(portraits.length * dimensions)
  for (let i = 0; i < portraits.length; ++i) {
    const bytes = Buffer.from(portraits[i][1], 'base64')
    const row = matrix.subarray(i * dimensions, (i + 1) * dimensions)
    let energy = 0
    for (let j = 0; j < row.length; ++j) {
      const value = (j % 2 ? bytes[j >> 1] & 15 : bytes[j >> 1] >> 4) - 7
      row[j] = value
      energy += value * value
    }
    const norm = Math.sqrt(energy) || 1
    for (let j = 0; j < row.length; ++j) row[j] /= norm
  }
  matrices.set(portraits, matrix)
  return matrix
}

function fingerprint({ data, width, height }: Bitmap, x: number, y: number, size: number, angle: number,
  reduceGlare: boolean, visible?: number[]) {
  const rx = (angle ? .4 : .26) * size, ry = (angle ? .4 : .33) * size
  if (x < rx || x > width - rx || y < ry || y > height - ry) return
  const cos = Math.cos(angle), sin = Math.sin(angle)
  const radius = Math.floor(size / 30)
  const count = (2 * radius + 1) ** 2
  const means = [0, 0, 0]
  const glints = reduceGlare ? new Uint16Array(63) : undefined
  let v = new Float32Array(dimensions)
  let n = 0
  for (let j = -4; j <= 4; j++) {
    for (let i = -3; i <= 3; i++) {
      const cx = Math.floor(x + (i * cos - j * sin) * .07 * size)
      const cy = Math.floor(y + (i * sin + j * cos) * .07 * size)
      let r = 0, g = 0, b = 0, covered = 0
      for (let dy = -radius; dy <= radius; ++dy) {
        let p = ((cy + dy) * width + cx - radius) * 4
        for (let dx = -radius; dx <= radius; ++dx, p += 4) {
          if (glints || visible) {
            const red = data[p + 2], green = data[p + 1], blue = data[p]
            const blocked = visible
              ? (red >= 190 && green >= 190) || (green - red > 36 && green - blue > 40)
              : red > 200 && green > 200 && red - blue > 50 && green - blue > 35
            if (blocked) {
              covered++
              continue
            }
          }
          b += data[p]
          g += data[p + 1]
          r += data[p + 2]
        }
      }
      if (visible) {
        if (covered > count * .1) continue
        visible.push(((j + 4) * 7 + i + 3) * 3)
      }
      if (glints) glints[n / 3] = covered
      const pixels = visible ? count - covered : count
      v[n++] = r / pixels
      v[n++] = g / pixels
      v[n++] = b / pixels
      means[0] += r / pixels / 63
      means[1] += g / pixels / 63
      means[2] += b / pixels / 63
    }
  }
  if (visible) {
    // Require a majority of intact cells and substantial evidence of glare.
    if (visible.length < 32 || visible.length > 54) return
    v = v.subarray(0, n)
    for (let c = 0; c < 3; c++) means[c] *= 63 / visible.length
  }
  // A small spark can wash out a whole cell's average. On the second
  // pass replace only its yellow pixels with the visible portrait's mean.
  if (glints) {
    const pixels = count * glints.length
    const hidden = glints.reduce((a, b) => a + b, 0)
    if (hidden < pixels * .02 || hidden > pixels / 2) return
    for (let c = 0; c < 3; c++) means[c] *= pixels / (pixels - hidden)
    for (let i = 0; i < v.length; i++) v[i] += means[i % 3] * glints[Math.floor(i / 3)] / count
  }
  let energy = 0
  for (let i = 0; i < v.length; i++) {
    v[i] -= means[i % 3]
    energy += v[i] * v[i]
  }
  const deviation = Math.sqrt(energy / dimensions)
  if (deviation < 10) return
  // Clipping after centering would invalidate the zero mean assumed by
  // partialScores. The visible subset already excludes bright outliers.
  const clip = visible ? Infinity : Math.max(14, deviation) * 2
  energy = 0
  for (let i = 0; i < v.length; i++) {
    v[i] = Math.max(-clip, Math.min(clip, v[i]))
    energy += v[i] * v[i]
  }
  const norm = Math.sqrt(energy)
  for (let i = 0; i < v.length; i++) v[i] /= norm
  return v
}

// Compare only the cells clear of bright foil, white sparks and green stat
// ink. Recenter each reference on that same subset before normalizing.
function partialScores(scores: Float32Array, refs: Float32Array, sample: Float32Array, visible: number[]) {
  for (let i = 0; i < scores.length; ++i) {
    const start = i * dimensions
    let r = 0, g = 0, b = 0, energy = 0, dot = 0, k = 0
    for (const offset of visible) {
      const p = start + offset
      const x = refs[p], y = refs[p + 1], z = refs[p + 2]
      r += x
      g += y
      b += z
      energy += x * x + y * y + z * z
      dot += sample[k++] * x + sample[k++] * y + sample[k++] * z
    }
    const variance = energy - (r * r + g * g + b * b) / visible.length
    if (variance > .1) scores[i] = Math.max(scores[i], dot / Math.sqrt(variance))
  }
}

// A runner-up with the same English name is another print of the same card.
// Two *different* names sharing art are ambiguous, even at high correlation.
export function matchPortrait(image: Bitmap, x: number, y: number, sizes: number[], offsets: number[][],
  ordinaryOffer = false, portraits = minions, angle = 0, reduceGlare: boolean | 'visible' = false) {
  const refs = references(portraits)
  const scores = new Float32Array(portraits.length)
  for (const size of sizes) {
    for (const [dx, dy] of offsets) {
      const visible: number[] | undefined = reduceGlare === 'visible' ? [] : undefined
      const sample = fingerprint(image, x + dx, y + dy, size, angle, reduceGlare === true, visible)
      if (!sample) continue
      if (visible) {
        partialScores(scores, refs, sample, visible)
        continue
      }
      let k = 0
      for (let i = 0; i < portraits.length; ++i) {
        let dot = 0
        // Keep the bound local. The packaged host otherwise reads a global
        // for each component of every candidate at every alignment.
        for (let j = 0; j < sample.length; ++j) dot += sample[j] * refs[k++]
        if (dot > scores[i]) scores[i] = dot
      }
    }
  }
  function rank(regular: boolean) {
    // A regular Tavern badge disambiguates alternate Timewarped prints.
    if (regular) {
      for (let i = 0; i < scores.length; i++) if (portraits[i][0].startsWith('Timewarped ')) scores[i] = 0
    }
    let best = 0
    for (let i = 1; i < scores.length; ++i) if (scores[i] > scores[best]) best = i
    const name = portraits[best][0]
    let other = 0
    for (let i = 0; i < scores.length; ++i) if (scores[i] > other && portraits[i][0] !== name) other = scores[i]
    return { name, score: scores[best], margin: scores[best] - other }
  }
  const match = rank(ordinaryOffer)
  // Shared art alone cannot identify a card. Preserve a possible ordinary
  // name only when removing Timewarped prints breaks a near-exact tie.
  let shared: string | undefined
  if (!ordinaryOffer && portraits === minions && match.score >= .84 && match.margin < .04) {
    const regular = rank(true)
    if (regular.score >= .84 && match.score - regular.score < .04 && regular.margin >= .15)
      shared = regular.name
  }
  // Keep only close candidates for an extra check on streaked golden art.
  let close: string[] | undefined
  if (portraits === minions && !reduceGlare && match.score >= .45 && match.score <= .65 && match.margin <= .06) {
    close = []
    for (let i = 0; i < scores.length; i++) {
      if (scores[i] >= match.score - .06) close.push(portraits[i][0])
    }
  }
  return { ...match, shared, close }
}

export function identifyMinion(image: Bitmap, slot: StatSlot, ordinaryOffer = false, verified?: ReadonlySet<string>) {
  const scale = image.height / 823 * (slot.zoom ?? 1)
  const offsets = [-2, 0, 2].flatMap(dx => [0, 3, 6].map(dy => [dx * scale, dy * scale]))
  const sizes = [110 * scale, 118 * scale]
  const match = matchPortrait(image, slot.x, slot.y, sizes, offsets, ordinaryOffer)
  // With neither corner visible the slot comes from the row grid. A minion
  // can slide slightly as the row closes up. Stay inside its own slot and
  // require a clear improvement, even over a plausible centered guess.
  const gridOnly = slot.attack == null && slot.health == null
  if (gridOnly && !slot.tags?.length && match.score < .84) {
    const shifts = [-12, -8, 8, 12].flatMap(dx => [0, 3, 6].map(dy => [dx * scale, dy * scale]))
    const aligned = matchPortrait(image, slot.x, slot.y, sizes, shifts, ordinaryOffer)
    if (aligned.score >= .84 && aligned.score > match.score + .10)
      return aligned.margin >= .15 ? aligned.name : null
  }
  // Demand a wider lead for an inferred position or when foil glare has
  // obscured even the numbers at the edge of the portrait.
  const obscuredFoil = slot.tags?.includes('golden') && (slot.attack == null || slot.health == null)
  if (match.score >= .56 && match.margin >= (gridOnly || obscuredFoil ? .10 : .075)) return match.name
  if (match.shared && verified?.has(match.shared)) return match.shared
  if (match.score >= .50 && match.margin >= .04
    && slot.tags?.some(tag => tag === 'golden' || tag === 'divine shield')) {
    const clean = matchPortrait(image, slot.x, slot.y, sizes, offsets, ordinaryOffer, minions, 0, true)
    const lead = match.score < .60 ? .15 : .10
    if (clean.name === match.name && clean.score >= .68 && clean.score > match.score && clean.margin >= lead)
      return clean.name
  }
  // Temporary sparks can obscure ordinary minions too. With two legible
  // corners and a narrow lead, require the same winner on the clear cells.
  // Only confirmed golden foil may change which close candidate wins.
  const sparks = slot.attack != null && slot.health != null && match.score >= .56 && match.margin >= .04
  const foil = slot.tags?.includes('golden') && match.close
  if (!sparks && !foil) return null
  const clear = matchPortrait(image, slot.x, slot.y, sizes, offsets, ordinaryOffer, minions, 0, 'visible')
  if (clear.margin < .13) return null
  if (sparks && clear.score >= .90 && clear.name === match.name) return clear.name
  return foil && clear.score >= .70 && foil.includes(clear.name) ? clear.name : null
}
