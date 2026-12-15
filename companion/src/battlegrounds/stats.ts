import { tierBadge } from './layout.ts'
import { flagTier } from './shop-tier.ts'

/** Coordinates are in the original bitmap, including the centered board on wider displays. */
export interface Bitmap { width: number; height: number; data: Uint8Array }
export interface StatSlot {
  x: number
  y: number
  attack: number | null
  health: number | null
  tags?: string[]
  zoom?: number
}
export interface BoardStats {
  upper: StatSlot[]
  lower: StatSlot[]
  prices?: ReturnType<typeof priceLayout>
  hp?: number
  armor?: number
  opponentHp?: number
  gold?: number
}

// Work in board-height units. Only scan the number strips. Each 13×19 binary mask
// encodes one digit (0–9, top to bottom, low bit left), averaged over visible
// numerals in the supplied board. No portrait, player data or board values.
const digits = [
  '0000000003f007f80ffc0f8e0f8e1f0e1f0e1e1e1e1f1e1e0c3e0c3e0e7c07fc03f000000000',
  '00000000008000e000f800f000f000f000f000f000f000f000f000f000f000f001f800000000',
  '0000000003f00ff80f9c1f1e1f3e0f3e0f3e073c039801c000e000f00ff80ffc0ffc00000000',
  '0000000007f807fc07fc03fc01c003e007f00ff00fe00f800f000e08071c07fe03fc00f80000',
  '000000000300038003c003c003e003f003900388038407c60ffe07fc078007c007e000000000',
  '0000000003e003f003f800f8001801f803fc07fc0f980f000e000618077c03fc01fc00f00000',
  '0000000007e003f8011c000c000e03fe07fe0f9f0f1f0e1e0e3e0e3e067c07fc01f000000000',
  '0000000003fc07fc07fc038c0300038001c001c001e000e000f000f000f000f000f800200000',
  '0000000003f807fc079c071e073e03fc03fc07fc07fc078e0f0e061e063e03fe01fc00000000',
  '0000000001f003fc03ce078e0f8e0f0e1f1e1fbe1ffc0ff80f000600071003f801fc00700000',
  // Thin crossbar on an unbuffed white 4, easily confused with a 1.
  '0000000003c003c003c003e003f003c803cc03c403c603c607ff03c003c003c007e000000000',
  // A narrower upper stroke on a 5 can resemble a 3 under a bright buff.
  '0000000007f807fc03fc001c000c01fc07fc07fc078006000608060c07fc07fe03fc00000000',
].map((hex, index) => ({
  digit: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 4, 5][index],
  buffOnly: index === 11,
  mask: hex.match(/.{4}/g)!.map(row => parseInt(row, 16)),
}))

const boardHeight = 823
const pitch = 106.2

type Ink = 'green' | 'white' | 'red' | 'tinted'
interface Hit { x: number; y: number; ink: Ink; digit: number; score: number; next: number }

// Build the scale-specific template offsets once per strip width. Normalized
// cross-correlation tolerates tinted buffs, different contrast and JPEG ringing.
function templates(stride: number, scale: number) {
  const rx = Math.floor(6.5 * scale), ry = Math.floor(9.5 * scale)
  const size = (2 * rx + 1) * (2 * ry + 1)
  const glyphs = digits.map(({ mask, digit, buffOnly }) => {
    // Store each horizontal stroke as a pair of offsets into inclusive row
    // sums. The first points just before the ink and the second to its end.
    const runs: number[] = []
    let ink = 0
    for (let y = -ry; y <= ry; ++y) {
      const row = mask[9 + Math.round(y / scale)]
      for (let x = -rx; x <= rx; ++x) {
        if (!(row & (1 << (6 + Math.round(x / scale))))) continue
        const index = y * stride + x
        if (runs.at(-1) === index - 1) runs[runs.length - 1] = index
        else runs.push(index - 1, index)
        ink++
      }
    }
    const ratio = ink / size
    return { digit, buffOnly, runs, ratio, norm: 1 / Math.sqrt(ink * (1 - ratio)) }
  })
  return { rx, ry, size, glyphs }
}

const statsWidth = 840
const heroWidth = 88
const normal = [templates(statsWidth, 1), templates(statsWidth, 1.2)]
const liftedWidth = 176
const lifted = [templates(liftedWidth, 1.15), templates(liftedWidth, 1.2)]
const hero = [templates(heroWidth, 1.17), templates(heroWidth, 1.34)]
const shield = [templates(heroWidth, 1.21), templates(heroWidth, 1.24)]
const buttons = [templates(heroWidth, 1), templates(heroWidth, 1.12)]
const spellPrice = [templates(heroWidth, 0.92), templates(heroWidth, 1)]
const coins = [templates(heroWidth, 0.78), templates(heroWidth, 0.84)]
const choiceWidth = 104
const choice = [templates(choiceWidth, 2.1), templates(choiceWidth, 2.23)]
const raised = [templates(choiceWidth, 2.35), templates(choiceWidth, 2.5)]

function scan(image: Bitmap, x0: number, y0: number, w: number, h: number, inks: Ink[], masks: typeof normal,
  threshold = 0.59) {
  const { data, width, height } = image
  // Keep the per-pixel operations local in the bundled reader.
  const { abs, floor, max, min, sqrt } = Math
  const scale = height / boardHeight
  const maps = inks.map(ink => ({ ink, map: new Float32Array(w * h) }))
  // Soft colour masks on a common grid. In particular a damaged minion can
  // have red health even when its attack is white or green.
  for (let y = 0; y < h; ++y) {
    const row = width * floor((y0 + y - h / 2 + 0.5) * scale)
    for (let x = 0; x < w; ++x) {
      const px = floor(width / 2 + (x0 + x - w / 2 + 0.5) * scale)
      const p = 4 * (row + px)
      const b = data[p], g = data[p + 1], r = data[p + 2]
      for (const { ink, map } of maps) {
        const value = ink === 'green' ? min((g - max(r, b) - 15) / 85, (g - 96) / 113)
          : ink === 'white' ? min((min(r, g) - 130) / 111, (b - 125) / 90)
          : ink === 'tinted' ? min((min(r, g) - 170) / 60, (b - 90) / 65, (r - b - 10) / 25)
          : (r - max(g, b) - 135) / 95
        if (value > 0) map[y * w + x] = min(1, value)
      }
    }
  }
  const hits: Hit[] = []
  // Integral images give the foreground mass and variance at each possible
  // translation in constant time. Skip empty strips and solid patches.
  const sum = new Float32Array(w * h), square = new Float32Array(w * h)
  // Use doubles so subtracting a long prefix preserves faint strokes.
  const prefix = new Float64Array(w * h)
  for (const { ink, map } of maps) {
    for (let y = 0; y < h; ++y) {
      let row = 0, rowSquare = 0
      for (let x = 0; x < w; ++x) {
        const p = y * w + x, v = map[p]
        row += v
        prefix[p] = row
        rowSquare += v * v
        sum[p] = row + (y > 0 ? sum[p - w] : 0)
        square[p] = rowSquare + (y > 0 ? square[p - w] : 0)
      }
    }
    for (const { rx, ry, size, glyphs } of masks) {
      for (let y = ry + 1; y < h - ry; ++y) {
        for (let x = rx + 1; x < w - rx; ++x) {
          const p = y * w + x
          const a = p + ry * w + rx, b = p - (ry + 1) * w + rx
          const c = a - 2 * rx - 1, d = b - 2 * rx - 1
          const mass = sum[a] - sum[b] - sum[c] + sum[d]
          if (mass < 0.105 * size || mass > 0.62 * size) continue
          const power = square[a] - square[b] - square[c] + square[d] - mass * mass / size
          if (power < size * 0.041) continue
          const norm = sqrt(power)
          let best = 0, next = 0, digit = 0
          for (const glyph of glyphs) {
            if (glyph.buffOnly && ink !== 'green') continue
            let dot = 0
            const runs = glyph.runs
            for (let i = 0; i < runs.length; i += 2)
              dot += prefix[p + runs[i + 1]] - prefix[p + runs[i]]
            const score = (dot - mass * glyph.ratio) * glyph.norm
            if (glyph.digit === digit) best = max(best, score)
            else if (score > best) {
              next = best
              best = score
              digit = glyph.digit
            } else if (score > next) next = score
          }
          if (best > threshold * norm) hits.push({
            x: x0 + x - w / 2, y: y0 + y - h / 2, ink, digit, score: best / norm, next: next / norm,
          })
        }
      }
    }
  }
  // Collapse overlapping translations, retaining the best *different* digit
  // as the runner-up so ambiguous readings can be withheld.
  const selected: Hit[] = []
  for (const h of hits.sort((a, b) => b.score - a.score)) {
    const other = selected.find(o => abs(o.x - h.x) < 8 && abs(o.y - h.y) < 10)
    if (!other) selected.push(h)
    else if (other.digit !== h.digit) other.next = max(other.next, h.score)
  }
  return selected.sort((a, b) => a.x - b.x)
}

function number(hits: Hit[], threshold = 0.66) {
  if (!hits.length || hits.length > 4 || (hits.length > 1 && hits[0].digit === 0)) return null
  if (hits.some(h => h.score < threshold || h.score - h.next < (h.digit === 1 ? 0.055 : 0.025))) return null
  return hits.reduce((value, h) => value * 10 + h.digit, 0)
}
const center = (hits: Hit[]) => (hits[0].x + hits[hits.length - 1].x) / 2

// Read badges separately from the portrait. Never infer a live Shield or
// Taunt merely because the base card has one. Sample areas, not single pixels.
function badges(image: Bitmap, slot: StatSlot, stretch: number) {
  const scale = image.height / boardHeight * (slot.zoom ?? 1)
  const { data, width } = image
  type Measure = (r: number, g: number, b: number) => number
  const pixel = (x: number, y: number, measure: Measure) => {
    const p = 4 * (Math.round(slot.x + scale * stretch * x) + width * Math.round(slot.y + scale * y))
    return measure(data[p + 2], data[p + 1], data[p])
  }
  function mean(x: number, y: number, w: number, h: number, measure: Measure) {
    let total = 0
    for (let j = y; j < y + h; ++j) {
      for (let i = x; i < x + w; ++i) total += pixel(i, j, measure)
    }
    return total / (w * h)
  }
  const yellow: Measure = (r, g, b) => Number(r > 155 && g > 135 && r - b > 42 && g - b > 17 && g > r * 0.67)
  const halo: Measure = (r, g, b) => g > 150 ? yellow(r, g, b) : 0
  const silver: Measure = (r, g, b) => Number(Math.abs(r - b) < 40 && g > 45 && g < 95)
  const bronze: Measure = (r, g, b) => Number(b < 77 && g - b > 45 && r - b > 80 && g > 80)
  const brightness: Measure = (r, g, b) => 0.21 * r + 0.72 * g + 0.07 * b
  const tags = []
  // A nearby effect can light the entire area behind a minion. When
  // the light extends well beyond the ring, check that it also lifts
  // the shadows inside the portrait, as a real Divine Shield does.
  let glow = 0, outside = 0
  for (let i = 0; i <= 24; ++i) {
    const angle = i * Math.PI / 24
    const x = Math.cos(angle), y = -Math.sin(angle)
    glow += pixel(53 * x, 65 * y, halo)
    outside += pixel(61 * x, 73 * y, halo)
  }
  const shadow: Measure = (r, g, b) => Number(brightness(r, g, b) < 55)
  const shielded = glow >= 20 && mean(-24, -22, 48, 44, yellow) < 0.55 &&
    (outside < 10 || mean(-24, -22, 48, 44, shadow) < 0.1)
  // A shield lights up both outer corners even on ordinary cards. The
  // gilded curls reach farther inward below the stats, on both sides.
  // Without a shield, a pair of distinct curls can survive compression
  // even when the narrow gold arc across the top vanishes.
  const leftCurl = mean(-24, 47, 9, 9, yellow), rightCurl = mean(16, 47, 9, 9, yellow)
  const rim = mean(-42, -18, 7, 30, yellow)
  const gilded = shielded
    ? leftCurl > .4 && rightCurl > .4 && rim > .25
    : (rim > .25 && leftCurl > .24 && rightCurl > .20)
      || (rim > .32 && mean(-33, 47, 19, 11, yellow) > .17 && mean(15, 47, 19, 11, yellow) > .17 &&
        mean(-26, 48, 9, 6, yellow) > .2 && mean(-16, -53, 32, 6, yellow) > .02)
  if (gilded) tags.push('golden')
  if (shielded) tags.push('divine shield')
  // Shield tint can hide the steel color. Look for two straight upper
  // edges and a pointed frame interrupting the bright lower arc.
  function straightEdge(side: number) {
    for (let offset = 47; offset <= 54; offset++) {
      const x = side * offset
      let light = 0, dark = 0
      for (let y = -49; y <= -39; y++) {
        const near = (pixel(x - 3, y, brightness) + pixel(x + 3, y, brightness)) / 2
        const contrast = pixel(x, y, brightness) - near
        if (contrast >= 18) light++
        if (contrast <= -18) dark++
      }
      if (light >= 7 || dark >= 7) return true
    }
    return false
  }
  const shieldTaunt = shielded && !gilded && mean(-6, 61, 12, 9, halo) < 0.3 &&
    straightEdge(-1) && straightEdge(1)
  // Check both upper corners on a golden frame. A neighboring golden
  // minion's wings can extend over just the left corner of a round frame.
  // A shield can light both, so require some darker bronze underneath.
  const shaded: Measure = (r, g, b) => g < 186 ? bronze(r, g, b) : 0
  const goldenTaunt = gilded && mean(-46, -49, 13, 8, bronze) > .28 &&
    mean(40, -48, 8, 9, bronze) > .15 && (!shielded ||
      mean(-46, -49, 13, 8, shaded) > .1 || mean(40, -48, 8, 9, shaded) > .1)
  if (shieldTaunt || goldenTaunt || (mean(-42, -49, 8, 7, silver) > 0.55 &&
      Math.abs(mean(-43, -56, 6, 4, brightness) - mean(-43, -45, 6, 4, brightness)) > 13)) tags.push('taunt')
  // The skull's bright forehead, dark eye sockets and pale lower jaw.
  const forehead = mean(-4, 50, 8, 4, brightness)
  const eyes = mean(-7, 57, 15, 4, brightness)
  if (forehead > 145 && forehead - mean(-4, 44, 8, 4, brightness) > 60 &&
      forehead - eyes > 30 && mean(-4, 63, 8, 4, brightness) > eyes + 12) tags.push('deathrattle')
  return tags
}

type Layout = { origin: number; stretch: number; refresh?: { y: number } }

// A Tavern spell takes up a full slot but has no attack/health. Fit the row
// to the small tier flags above *all* offers so a spell, animation, or tooltip
// at either end cannot silently shift the remaining indices.
function shopEdge(image: Bitmap, { origin, stretch, refresh }: Layout) {
  if (!refresh) return
  const scale = image.height / boardHeight
  const flags: number[] = []
  const y = (refresh.y + 132) * scale
  for (let index = -6; index <= 6; index++) {
    const x = image.width / 2 + (origin + index * pitch * stretch / 2) * scale
    // A single pale star can lose its yellow center after compression.
    // Its flag still anchors the outer position next to a statless spell.
    if (tierBadge(image, x, y, 22 * scale) || flagTier(image, x, y)) flags.push(index)
  }
  if (flags.length < 2 || flags.some(index => (index - flags[0]) % 2 !== 0)) return
  const edge = Math.max(...flags.map(Math.abs))
  if (flags.length * 3 >= (edge + 1) * 2) return edge
}

// Dragging a warband minion raises and enlarges both stat corners. Search
// just above their usual strip, requiring matching height and enlarged spacing.
function liftedPair(image: Bitmap, expectedX: number, baseline: number, stretch: number) {
  const zoom = 1.2
  const hits = scan(image, Math.round(expectedX), Math.round(baseline + 10), liftedWidth, 44,
    ['white', 'green'], lifted)
  if (!hits.length || hits.some(h => Math.abs(h.y - hits[0].y) > 2)) return
  const left = hits.filter(h => h.x < expectedX), right = hits.filter(h => h.x >= expectedX)
  function corner(group: Hit[]) {
    if (group.some((h, i) => h.ink !== group[0].ink ||
        (i > 0 && Math.abs(h.x - group[i - 1].x - 16 * stretch) > 4))) return null
    return number(group, 0.76)
  }
  const attack = corner(left), health = corner(right)
  if (attack == null || !health) return
  const x = (center(left) + center(right)) / 2
  if (Math.abs(x - expectedX) > 10 || Math.abs((center(right) - center(left)) / stretch - 58 * zoom) > 3) return
  return { x, y: (left[0].y + right[0].y) / 2 - 37 * zoom, zoom, attack, health }
}

// The x-sorted scan can put a bright fleck of artwork between two digits.
// Reuse those hits only if both numbers agree with the settled row and
// the intervening mark is well off its baseline. If the two outer digits
// look like a zoomed pair, an uncertain split still rules out that reading.
function splitStats(hits: Hit[], x: number, y: number, stretch: number) {
  let split = false, crowded = false
  function corner(cx: number) {
    const nearby = hits.filter(h => Math.abs(h.x - cx) < 24 * stretch)
    const digits = nearby.filter(h => Math.abs(h.y - y) <= 2)
    if (!digits.length || Math.abs(center(digits) - cx) > 3 || digits[0].ink === 'red') return null
    if (digits.some((h, i) => h.ink !== digits[0].ink ||
        (i > 0 && Math.abs(h.x - digits[i - 1].x - 13.5 * stretch) > 3))) return null
    for (const h of nearby) {
      if (Math.abs(h.y - y) <= 2) continue
      if (Math.abs(h.y - y) < 14) crowded = true
      if (h.x > digits[0].x && h.x < digits[digits.length - 1].x) split = true
    }
    return digits
  }
  const left = corner(x - 29 * stretch), right = corner(x + 29 * stretch)
  if (!split || !left || !right) return
  if (crowded) return null
  // Three strong digits and both centered corners can corroborate one
  // fainter stroke. Exclude 1, which is easily mistaken for a clipped digit.
  const faint = [...left, ...right].filter(h => h.score < .8)
  const supported = left.length === 2 && right.length === 2 && faint.length === 1 &&
    faint[0].digit !== 1 && faint[0].score - faint[0].next >= .09
  const threshold = supported ? .7 : .75
  const attack = number(left, threshold), health = number(right, threshold)
  return attack != null && health ? { attack, health } : null
}

// A narrow 4 can score like a 1 when the tilted stroke falls
// between pixels. Require a wide continuous crossbar, an opening above
// it and a stem below it. A wide foot at the bottom of a 1 is too low.
function thinDigit(image: Bitmap, hit: Hit, value: number | null) {
  if (hit.digit !== 4 && hit.digit !== 1 || value === 4) return value
  const { width, height, data } = image
  const scale = height / boardHeight
  function ink(x: number, y: number, minimum = 158) {
    const column = Math.floor(width / 2 + (hit.x + x + .5) * scale)
    const row = Math.floor((hit.y + y + .5) * scale)
    const p = 4 * (row * width + column)
    if (hit.ink === 'green') return data[p + 1] >= minimum && data[p + 1] - Math.max(data[p], data[p + 2]) > 50
    return Math.min(data[p], data[p + 1], data[p + 2]) >= minimum
  }
  if (value === 1) {
    // Shield glare can fill the opening in a 4. Reject a marginal 1 if
    // the middle of its stem extends well beyond a single downstroke.
    if (hit.score >= .86) return value
    let wide = 0
    for (let y = -1; y <= 3; y++) {
      let count = 0
      for (let x = -6; x <= 0; x++) if (ink(x, y, 137)) count++
      if (count >= 6) wide++
    }
    return wide >= 3 ? null : value
  }
  if (hit.score < .77) return null
  for (let y = 3; y <= 5; y++) {
    let left = 0, right = 0
    while (left >= -10 && ink(left, y)) left--
    while (right <= 8 && ink(right, y)) right++
    if (right - left < 11 || right - left > 16 || left > -6 || right < 2) continue
    const middle = left + 5
    if (!ink(middle, y - 2) && !ink(middle, y - 3) && !ink(middle, y + 2)
      && (ink(left + 1, y - 2) || ink(left + 2, y - 2) || ink(left + 3, y - 2))
      && ink(right - 3, y - 2) && ink(right - 3, y + 2)) return 4
  }
  return null
}

// A combat damage number is white over a gold burst. It covers the
// portrait, while the actual Attack and Health stay at the bottom.
function damageBurst({ width, height, data }: Bitmap, x: number, y: number) {
  const scale = height / boardHeight
  let white = 0, gold = 0, left = 0, right = 0
  for (let dy = -23; dy <= 23; dy += 2) {
    const row = width * Math.floor((y + dy + .5) * scale)
    for (let dx = -23; dx <= 23; dx += 2) {
      const p = 4 * (row + Math.floor(width / 2 + (x + dx + .5) * scale))
      const r = data[p + 2], g = data[p + 1], b = data[p]
      if (Math.abs(dy) < 13 && Math.abs(dx) < 18 && Math.min(r, g, b) > 195) white++
      if (r > 210 && g > 130 && r - b > 65 && g - b > 35) {
        gold++
        if (dx < -12) left++
        if (dx > 12) right++
      }
    }
  }
  return white >= 17 && gold >= 230 && left >= 35 && right >= 35
}

// A shield's yellow tint can leave only the upright stroke of a white 4.
// Recheck the entire socket to avoid reading the last digit of a larger
// number. Require the 4 to win clearly on the tinted mask.
function tintedHealth(image: Bitmap, group: Hit[], x: number) {
  const end = group[group.length - 1]
  if (group.length > 2 || end.ink !== 'white' || end.digit !== 1 && end.digit !== 4 ||
      end.score < .68 || end.score > .86) return
  const hits = scan(image, Math.round(x), end.y, heroWidth, 28, ['tinted'], buttons)
    .filter(h => Math.abs(h.x - x) < 21 && Math.abs(h.y - end.y) <= 2)
  if (hits.length < group.length || hits.length > 2 || Math.abs(center(hits) - x) > 3) return
  const last = hits[hits.length - 1]
  if (last.digit !== 4 || last.score < .72 || last.score - last.next < .05 ||
      Math.abs(last.x - end.x) > 3) return
  if (hits.length === 2 && (Math.abs(last.x - hits[0].x - 14) > 3 ||
      group.length === 2 && hits[0].digit !== group[0].digit)) return
  if (number(hits, .67) != null) return hits
}

function readRow(image: Bitmap, y: number, layout: Layout, combat: boolean): StatSlot[] {
  const { origin, stretch } = layout
  const shop = y === 342 ? shopEdge(image, layout) : undefined
  if (image.height < 540 && shop == null) return []
  const hits = scan(image, 0, y, statsWidth, 68, ['green', 'white', 'red'], normal)
  const groups: Hit[][] = []
  for (const hit of hits) {
    const previous = groups.at(-1)?.at(-1)
    if (previous && hit.ink === previous.ink && hit.x - previous.x <= 18 && Math.abs(hit.y - previous.y) <= 3) {
      groups[groups.length - 1].push(hit)
    } else groups.push([hit])
  }

  // Two four-digit buffs can run together. Split only eight evenly spaced
  // digits whose two halves are legible and centered a full stat pair apart.
  for (let i = 0; i < groups.length; ++i) {
    const group = groups[i]
    if (group.length !== 8 || group[0].ink !== 'green' ||
        group.some((hit, j) => Math.abs(hit.y - group[0].y) > 2 ||
          (j > 0 && j !== 4 && Math.abs(hit.x - group[j - 1].x - 14 * stretch) > 3))) continue
    const left = group.slice(0, 4), right = group.slice(4)
    if (Math.abs(center(right) - center(left) - 58 * stretch) <= 3 &&
        number(left, .72) && number(right, .72)) groups.splice(i, 1, left, right)
  }

  function cornerValue(group: Hit[], threshold = .66) {
    const value = number(group, threshold)
    if (group.length === 1 && group[0].ink === 'white' && group[0].score >= threshold) {
      return thinDigit(image, group[0], value)
    }
    if (combat && value === null && group.length === 2 && group[1].ink === 'green' &&
        threshold === .66 && Math.abs(group[1].x - group[0].x - 14) <= 3) {
      const first = number([group[0]], .72)
      if (first && thinDigit(image, group[1], null) === 4) return first * 10 + 4
    }
    return value
  }

  // Attack and health move together. Fit pairs to both possible lattices
  // (odd rows have a central minion, even rows straddle the centre).
  const pairs: { index: number; x: number; y: number; attack: number | null; health: number | null; zoom: number }[] = []
  const shifted: typeof pairs = []
  for (const left of groups) {
    if (left[0].ink === 'red') continue
    for (let right of groups) {
      if (Math.abs(left[0].y - right[0].y) > 3) continue
      if (combat && Math.abs(center(right) - center(left) - 58) < 11 && number(left, .7) != null) {
        right = tintedHealth(image, right, center(left) + 58) ?? right
      }
      const gap = (center(right) - center(left)) / stretch
      const zoom = gap > 63 && !layout.refresh ? 1.2 : 1
      if (Math.abs(gap - 58 * zoom) > 3.5) continue
      const x = (center(right) + center(left)) / 2
      const index = Math.round(2 * (x - origin) / (pitch * stretch))
      const offset = Math.abs(x - origin - index * pitch * stretch / 2)
      if (Math.abs(index) > 6 || offset > (zoom === 1 ? 7 : 14)) continue
      // Survivors can slide slightly as a combat row closes up. Only use
      // both clearly legible corners to fill a gap in an established row.
      const drift = zoom === 1 && offset > 5
      if (drift && layout.refresh) continue
      const threshold = drift ? 0.79 : undefined
      const attack = cornerValue(left, threshold), health = cornerValue(right, threshold)
      if (attack === null && health === null) continue
      if (drift && (attack === null || health === null)) continue
      const candidates = drift ? shifted : pairs
      candidates.push({ index, x, y: (left[0].y + right[0].y) / 2 - 37 * zoom, zoom, attack, health })
    }
  }
  const odd = pairs.filter(pair => pair.index % 2 === 0)
  const even = pairs.filter(pair => pair.index % 2 !== 0)
  if (shop == null && odd.length === even.length) return []
  const useOdd = shop == null ? odd.length > even.length : shop % 2 === 0
  const best = useOdd ? odd : even
  let edge = Math.max(shop ?? 0, ...best.map(pair => Math.abs(pair.index)))
  if (shop == null && best.length * 2 < edge + 1) return []
  const baseline = best.map(pair => pair.y).sort((a, b) => a - b)[Math.floor(best.length / 2)] ?? y - 37
  const bursts = new Set<number>()
  if (combat) {
    // Look one position beyond the detected row. Two struck outer
    // minions can both lose their Health digits in the same animation.
    const limit = edge > 4 ? edge : edge + 2
    for (let i = -limit; i <= limit; i += 2) {
      if (damageBurst(image, i * pitch / 2, baseline)) bursts.add(i)
    }
    if (bursts.has(-edge - 2) && bursts.has(edge + 2)) edge += 2
  }
  // Of the edge + 1 slots, edge - 1 are interior. Only search for a drag
  // when exactly one interior position is missing between two legible pairs.
  const oneGap = y === 485 && layout.refresh && edge >= 2 &&
    best.filter(pair => Math.abs(pair.index) < edge).length === edge - 2 &&
    new Set(best.map(pair => pair.index)).size === best.length
  const scale = image.height / boardHeight
  const result: StatSlot[] = []
  for (let index = -edge; index <= edge; index += 2) {
    let matches = best.filter(pair => pair.index === index)
    if (!matches.length && shifted.length) {
      matches = shifted.filter(pair => pair.index === index && Math.abs(pair.y - baseline) <= 6)
    }
    const expectedX = origin + index * pitch * stretch / 2
    const drag = oneGap && !matches.length && Math.abs(index) < edge &&
      best.filter(p => Math.abs(p.index - index) === 2 && p.attack != null && p.health).length === 2
      ? liftedPair(image, expectedX, baseline, stretch) : undefined
    let pair = matches.length === 1 ? matches[0] : drag
    const recheckCombat = combat && !bursts.has(index) && (!pair || pair.zoom === 1.2)
    const warbandGap = y === 485 && layout.refresh && !pair && !matches.length
    if (best.length >= 2 && (recheckCombat || warbandGap)) {
      const recovered = splitStats(hits, expectedX, baseline + 37, stretch)
      if (recovered === null) pair = undefined
      else if (recovered) pair = { ...recovered, x: expectedX, y: baseline, zoom: 1 }
    }
    const slot: StatSlot = {
      x: Math.round(image.width / 2 + (pair?.x ?? expectedX) * scale),
      y: Math.round((pair?.y ?? baseline) * scale),
      attack: pair?.attack ?? null, health: pair?.health ?? null, zoom: pair?.zoom ?? 1,
    }
    // For small captures a single corner may survive downsampling. Require
    // a corroborated shop grid and the digit to sit in its own socket.
    if (!pair && (shop != null || bursts.has(index))) {
      const corner = (offset: number) => {
        const candidates = groups.filter(group => Math.abs(center(group) - expectedX - offset * stretch) < 3 &&
          Math.abs(group[0].y - baseline - 37) < 3 && (offset > 0 || group[0].ink !== 'red'))
        return candidates.length === 1 ? cornerValue(candidates[0], 0.645) : null
      }
      slot.attack = corner(-29)
      slot.health = corner(29)
    }
    if (bursts.has(index)) slot.tags = ['taking damage']
    else if (pair || slot.attack != null || slot.health != null) slot.tags = badges(image, slot, stretch)
    result.push(slot)
  }
  return result
}

// Resampling a narrow numeral can drop its crossbar. Retry at fractional
// pixel offsets only when there was ink but no usable reading. Disagreement
// means the number stays unknown. This never combines different frames.
function retryNumber(read: (dx: number, dy: number) => Hit[], parse: (hits: Hit[]) => number | undefined) {
  const initial = read(0, 0)
  if (!initial.length) return
  const first = parse(initial)
  if (first != null) return { value: first, y: initial[0].y }
  let result, votes = 0
  for (const dx of [-.38, 0, .38]) {
    for (const dy of [-.38, 0, .38]) {
      if (!dx && !dy) continue
      const hits = read(dx, dy)
      const value = parse(hits)
      if (value == null) continue
      if (result && (value !== result.value || Math.abs(hits[0].y - result.y) > 3)) return
      result = { value, y: hits[0].y }
      votes++
    }
  }
  if (votes >= 3) return result
}

function heroHp(image: Bitmap, y: number, { origin, stretch }: Layout) {
  const x = Math.round(origin + 54 * stretch)
  const result = retryNumber((dx, dy) => scan(image, x + dx, y + dy, heroWidth, 72, ['white', 'red'], hero)
    .filter(hit => Math.abs(hit.y - y) <= 18 && Math.abs(hit.x - x) < 24), hits => {
    if (!hits.length || hits.length > 3 || Math.abs(center(hits) - x) > 4 ||
        hits.some(hit => hit.ink !== hits[0].ink || Math.abs(hit.y - hits[0].y) > 3)) return
    return number(hits, 0.63) ?? undefined
  })
  if (result) return { hp: result.value, x, y: Math.round(result.y) }
}

// An armor count sits one crest above the HP gem. Require both the silver
// backing and the centered white digits. An absent crest is not a read of 0.
function readArmor({ width, height, data }: Bitmap, x: number, hpY: number) {
  const y = hpY - 39, scale = height / boardHeight
  let silver = 0
  for (let j = -17; j <= 17; j++) {
    for (let i = -17; i <= 17; i++) {
      const p = 4 * (Math.floor(width / 2 + (x + i + .5) * scale) + Math.floor((y + j + .5) * scale) * width)
      const b = data[p], g = data[p + 1], r = data[p + 2]
      if (g > 40 && g < 210 && Math.max(r, g, b) - Math.min(r, g, b) < 32) silver++
    }
  }
  if (silver < 550) return
  const hits = scan({ width, height, data }, x, y, heroWidth, 42, ['white'], shield)
    .filter(h => Math.abs(h.y - y) < 5 && Math.abs(h.x - x) < 23)
  if (!hits.length || hits.length > 3 || Math.abs(center(hits) - x) > 3 ||
    hits.some(hit => Math.abs(hit.y - hits[0].y) > 2)) return
  return number(hits, 0.68) ?? undefined
}

function readButton(image: Bitmap, kind: 'refresh' | 'level') {
  const x = kind === 'refresh' ? 130 : -130
  const hits = scan(image, x, 110, heroWidth, 80, ['white', 'green', 'red'], buttons)
    .filter(hit => Math.abs(hit.x - x) < 25 && Math.abs(hit.y - 110) <= 20)
  const value = number(hits)
  if (value === null || hits.length > 2 || hits.some(hit => Math.abs(hit.y - hits[0].y) > 2)) return
  if (hits.length === 2 && Math.abs(hits[1].x - hits[0].x - 15) > 3) return
  return { x: center(hits), y: hits[0].y, value }
}

// Estimate horizontal stretch from the spacing of the buttons on wide UI
// layouts. Confirm the actual button symbols before calling a frame Recruit.
export function priceLayout(image: Bitmap) {
  const refresh = readButton(image, 'refresh')
  if (!refresh || refresh.value > 9) return
  const level = readButton(image, 'level')
  const upgrade = level && Math.abs(level.y - refresh.y) < 4 ? level : undefined
  const stretch = upgrade ? (refresh.x - upgrade.x) / 258 : refresh.x / 128
  if (stretch < 0.91 || stretch > 1.17) return
  return { refresh, upgrade, stretch, origin: refresh.x - 128 * stretch }
}

export function readGold(image: Bitmap, x = 229, stretch = 1) {
  return retryNumber((dx, dy) => scan(image, Math.round(x) + dx, 762 + dy, heroWidth, 70, ['white'], coins)
    .filter(hit => Math.abs(hit.y - 762) <= 23 && Math.abs(hit.x - x) <= 30),
  hits => goldValue(image, hits, x, stretch))?.value
}

function goldValue(image: Bitmap, hits: Hit[], x: number, stretch: number) {
  // Recognize both operands of current / maximum. Never read the denominator as spendable gold.
  if (hits.length < 2 || hits.length > 5 || Math.abs(center(hits) - x) > 5 ||
      hits.some(hit => Math.abs(hit.y - hits[0].y) > 2)) return
  const slash = hits.findIndex((hit, i) => i > 0 && hit.x - hits[i - 1].x >= 14)
  if (slash < 1 || slash > 3 || hits.length - slash > 2 || hits[slash].x - hits[slash - 1].x > 23) return
  const left = hits.slice(0, slash), right = hits.slice(slash)
  const maximum = number(right, 0.62), available = number(left, 0.62)
  if (!maximum || available == null || right.length === 2 && right[1].x - right[0].x >= 14) return

  // A fanned hand can hide just the bottom of a leading digit. Reject
  // a fragment in that socket instead of spending 27 from a clipped 127.
  const { width, height, data } = image
  const scale = height / boardHeight
  function pixel(cx: number, cy: number) {
    const col = Math.floor(width / 2 + (cx + .5) * scale)
    if (col < 0 || col >= width) return -4
    return 4 * (Math.floor((cy + .5) * scale) * width + col)
  }
  const first = left[0]
  let strokes = 0
  for (let y = -5; y <= 5; ++y) {
    for (let dx = -14; dx <= -7; ++dx) {
      const p = pixel(first.x + dx, first.y + y)
      if (p < 0 || Math.min(data[p], data[p + 1], data[p + 2]) < 148) continue
      strokes++
      break
    }
  }
  if (strokes >= 4) return

  // On a small screen a softened 3 may look like 5. Cross-check only
  // uncertain reads with the lit coins. The bar alone cannot set a price
  // or cap a balance above ten.
  if (left.some(h => h.score < .70 || h.score - h.next < .055)) {
    if (available > 10 || available > maximum) return
    for (let i = 0; i < Math.min(maximum, available + 1, 10); i++) {
      let lit = 0
      for (let dy = -6; dy <= 6; dy++) {
        for (let dx = -6; dx <= 6; dx++) {
          const p = pixel(x + (53 + i * 26.4) * stretch + dx, first.y + dy)
          if (p < 0) continue
          if (data[p + 2] > 186 && data[p + 1] > 114 && data[p + 2] - data[p] > 67) lit++
        }
      }
      if (i < available ? lit < 45 : lit > 24) return
    }
  }
  return available
}

// A single number in a round gold coin at the upper-left of a statless
// shop offer. Never use a nearby tier flag or the popup's enlarged price.
export function readSpellCost(image: Bitmap, slot: StatSlot) {
  const { width, height, data } = image
  if (slot.attack != null || slot.health != null || height < 420 || data.length !== width * height * 4) return
  const scale = height / boardHeight
  const x = Math.round((slot.x - width / 2) / scale - 39), y = Math.round(slot.y / scale - 40)
  if (!Number.isFinite(x + y) || Math.abs(x) > 405 || Math.abs(y - 265) > 20) return
  const small = height < 540
  const hits = scan(image, x, y, heroWidth, 42, ['white', 'green', 'red'], spellPrice, small ? 0.58 : 0.64)
    .filter(h => Math.abs(h.x - x) <= 4 && Math.abs(h.y - y) <= 4)
  if (hits.length !== 1 || hits[0].score - hits[0].next < (small ? 0.13 : 0.05)) return
  const hit = hits[0]
  const gold = (radius: number) => {
    let count = 0
    for (let i = 0; i < 32; i++) {
      const angle = i * Math.PI / 16
      const px = Math.floor(width / 2 + (hit.x + 0.5 + radius * Math.cos(angle)) * scale)
      const py = Math.floor((hit.y + 0.5 + radius * Math.sin(angle)) * scale)
      const p = 4 * (py * width + px)
      const r = data[p + 2], g = data[p + 1], b = data[p]
      if (r > 145 && g > 74 && r - b > 55 && g - b > 15) count++
    }
    return count
  }
  const ring = gold(9)
  if (ring >= (small ? 12 : 17) && ring - gold(14) >= 10) return hit.digit
}

/** The host already located the card frame. Held minions can show buffs
 * and are larger and lower than Discover options. */
function readCorners(image: Bitmap, centerX: number, held: boolean) {
  const { width, height, data } = image
  const x = (centerX - width / 2) * boardHeight / height
  const y = held ? 762 : 530
  function corner(offset: number) {
    if (!Number.isFinite(x) || height < 420 || data.length !== width * height * 4 ||
        centerX < 0.18 * height || width - centerX < 0.18 * height) return null
    const hits = scan(image, x + offset, y, choiceWidth, 70, held ? ['white', 'green'] : ['white'], held ? raised : choice)
      .filter(hit => Math.abs(hit.y - y) <= 6)
    if (!hits.length || hits.length > 2 || Math.abs(center(hits) - x - offset) > 11) return null
    if (hits.length === 2 && (hits[1].ink !== hits[0].ink || Math.abs(hits[1].x - hits[0].x - (held ? 34 : 29)) > 6)) return null
    return number(hits, 0.7)
  }
  return { attack: corner(held ? -103 : -88), health: corner(held ? 106 : 88) }
}

export function readChoiceStats(image: Bitmap, centerX: number) {
  return readCorners(image, centerX, false)
}

export function readHeldStats(image: Bitmap, centerX: number) {
  return readCorners(image, centerX, true)
}

export function readStats(image: Bitmap, visible: 'board' | 'choice' | 'combat' = 'board'): BoardStats {
  const { width, height, data } = image
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || height < 420 ||
      width < 1.2 * height || data.length !== width * height * 4) return { upper: [], lower: [] }
  const prices = visible === 'combat' ? undefined : priceLayout(image)
  const layout = prices ?? { origin: 0, stretch: 1 }
  const player = heroHp(image, 685, layout)
  return {
    // Discover covers the ordinary rows. Never spend a full row scan trying
    // to match parts of the pop-up as minions in the background.
    upper: visible === 'choice' ? [] : readRow(image, 342, layout, visible === 'combat'),
    lower: visible === 'choice' ? [] : readRow(image, 485, layout, visible === 'combat'),
    prices,
    hp: player?.hp, armor: player && readArmor(image, player.x, player.y),
    opponentHp: visible === 'choice' ? undefined : heroHp(image, 202, layout)?.hp,
    gold: readGold(image, layout.origin + 229 * layout.stretch, layout.stretch),
  }
}
