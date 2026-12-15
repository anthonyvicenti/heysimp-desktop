import type { Bitmap } from './stats.ts'

// The two vertical green edges of a selectable card persist across most
// animations. A lit portrait in the shop is much smaller. Locate every
// selectable frame independently so a missing identity never shifts a pick.
export function choiceCenters({ width, height, data }: Bitmap) {
  const edges: number[][] = []
  const green = (x: number, y: number) => {
    const p = (Math.floor(height * y) * width + x) * 4
    return data[p + 1] > 170 && data[p + 1] - data[p + 2] > 42 && data[p + 1] - data[p] > 55
  }
  for (let x = 0; x < width; x++) {
    let lit = 0
    for (let j = 0; j < 25; j++) if (green(x, .34 + j * .01)) lit++
    if (lit < 14 || green(x, .2) && green(x, .8)) continue
    const last = edges.at(-1)
    if (last && last[1] + height * .008 >= x) last[1] = x
    else edges.push([x, x])
  }
  const peaks = edges.map(([a, b]) => (a + b) / 2)
  // Look near each expected border. A vertical streak inside the artwork
  // should not break the pair. With two complete frames, a single obscured
  // border on a third card can be recovered from its opposite edge.
  const border = (x: number) => peaks.find(p => Math.abs(p - x) < height * .024)
  for (const count of [4, 3, 2]) {
    const centers: number[] = []
    let missing = 0
    for (let i = 0; i < count; i++) {
      const x = width / 2 + (i - (count - 1) / 2) * .359 * height
      const left = border(x - .13 * height), right = border(x + .13 * height)
      if (left != null && right != null) {
        if (Math.abs((right - left) / height - .26) < .024) centers.push((left + right) / 2)
      } else if (left != null) {
        centers.push(left + .13 * height)
        missing++
      } else if (right != null) {
        centers.push(right - .13 * height)
        missing++
      }
    }
    if (centers.length === count) return missing === 0 || count > 2 && missing === 1 ? centers : undefined
    if (count === 4 && centers.length === 3 && !missing) return
  }
}

export function tierBadge({ width, height, data }: Bitmap, cx: number, cy: number, size: number) {
  let purple = 0, yellow = 0, pale = 0
  for (let j = -4; j <= 4; j++) {
    for (let i = -4; i <= 4; i++) {
      const p = (Math.round(cy + size * j / 9) * width + Math.round(cx + size * i / 9)) * 4
      const r = data[p + 2], g = data[p + 1], b = data[p]
      if (r > 64 && b > 58 && r - g > 34 && b - g > 25) purple++
      if (r > 130 && g > 90 && r - b > 72 && g - b > 40 && r - g < 80) yellow++
      if (r > 130 && g > 90 && r - b > 25 && g - b > 10 && r - g < 80) pale++
    }
  }
  // A tiny, compressed star can be only two pale pixels across.
  return (purple > 16 && yellow > 1) || (size < 16 && purple > 35 && pale >= 2)
}

// The numbers beside portraits are places. Only health bars and skulls
// establish who is still playing. A recently eliminated player may still
// be in the middle of the list before the next sorting animation.
export function soloSidebar({ width, height, data }: Bitmap) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || height < 420 ||
    width < height * 1.2 || data.length !== width * height * 4) return
  const { abs, floor, max, min, round, sign } = Math
  const scale = height / 823
  const pixel = (x: number, y: number) =>
    4 * (floor((y + .5) * scale) * width + floor(width / 2 + (x + .5) * scale))
  function rim(x: number, y: number) {
    const p = pixel(x, y)
    const b = data[p], g = data[p + 1], r = data[p + 2]
    if (r > 65 && r - g > 39 && r - b > 25 && g < 95) return 1
    if (b > 75 && b - r > 45 && g - r > 24 && b >= g) return -1
    return 0
  }
  function borders(x: number, radius: number, y: number) {
    let red = 0, blue = 0, coveredRed = 0, coveredBlue = 0
    function white(x: number, y: number) {
      const p = pixel(x, y)
      const b = data[p], g = data[p + 1], r = data[p + 2]
      return min(r, g, b) > 160 && max(r, g, b) - min(r, g, b) < 54
    }
    for (let dy = -34; dy <= -12; dy += 5) {
      const left = rim(x - radius, y + dy), right = rim(x + radius, y + dy)
      red += Number(left === 1) + Number(right === 1)
      blue += Number(left === -1) + Number(right === -1)
      // A full-size upgrade notice covers the right border even when the
      // portrait stays put. Require both white margins of the balloon.
      if (left && !right && white(x + radius, y + dy) && white(x + 87, y + dy)) {
        if (left === 1) coveredRed++
        else coveredBlue++
      }
    }
    if (coveredRed >= 3) red += coveredRed
    if (coveredBlue >= 3) blue += coveredBlue
    return blue > red ? -blue : red
  }

  // Fit the same two vertical borders to the eight inclined solo slots.
  // The highlighted opponent slides right. Duos has paired portraits,
  // two blue frames and a different pitch.
  const nominal = (i: number) => 181 + i * 71.4
  const adjusted = (i: number, inset: number) => nominal(i) + inset * (7 - i) / 7
  let best = 0, left = 0, radius = 0, inset = 0
  // A short window title bar can push the top portrait lower while the
  // last stays nearly fixed. Only retry when the plain board does not fit.
  for (const offset of [0, 16]) {
    for (let x = max(-575, floor(-width / scale / 2 + 50)); x <= -476; x++) {
      for (let r = 27; r <= 34; r++) {
        let score = 0
        for (let i = 0; i < 8; i++) score += max(0, abs(borders(x - i * 1.7, r, adjusted(i, offset))) - 5)
        if (score > best) {
          best = score
          left = x
          radius = r
          inset = offset
        }
      }
    }
    if (best >= 31) break
  }
  if (best < 31) return
  const stretch = radius / 29
  function skull(x: number, y: number) {
    const bone = (dx: number, dy: number) => {
      const p = pixel(x + dx * stretch, y + dy)
      const b = data[p], g = data[p + 1], r = data[p + 2]
      return r > 185 && g > 140 && b > 105 && r - b > 40 && r - b < 116 && r - g > 10 && r - g < 72
    }
    return bone(0, -7) && bone(-7, -6) && bone(7, -6) && !bone(-6, 0) && !bone(6, 0)
      && bone(0, 0) && bone(-3, 6) && bone(3, 6) && !bone(0, -15) && !bone(0, 16)
  }
  // Positive scores are bars. A skull (negative) must have two dark eye
  // sockets and a separate jaw. At one HP the opponent's red fill can be
  // only a pixel wide, so check the dark trough inside the glowing rim.
  function status(x: number, y: number, self: boolean, shifted: boolean) {
    for (let dx = -4; dx <= 4; dx++) if (skull(x + dx, y + 2)) return -42
    let edge = 0, red = 0, dark = 0, silver = 0
    let troughLow = 255, troughHigh = 0
    for (let j = -20; j <= 20; j += 4) {
      const cx = x + j * stretch
      if (rim(cx, y + 9) === (self ? -1 : 1)) edge++
      for (let dy = -1; dy <= 1; dy += 2) {
        const p = pixel(cx, y + dy)
        const b = data[p], g = data[p + 1], r = data[p + 2]
        const hi = max(r, g, b), lo = min(r, g, b)
        if (r > 90 && r - g > 47 && r - b > 40 && g < 137) red++
        else if (hi < 72 && hi - lo < 33) {
          dark++
          troughLow = min(troughLow, r + g + b)
          troughHigh = max(troughHigh, r + g + b)
        } else if (lo > 75 && hi - lo < 46) silver++
      }
    }
    const total = red + dark + silver
    const sliver = shifted && dark >= 17 && troughHigh - troughLow > 40
    if (edge < 3 || total < 16 || (red < 2 && !sliver)) return 0
    return total + edge + min(red, 5)
  }

  let self = -1, moved = false
  const rows = []
  for (let i = 0; i < 8; i++) {
    let x = left - i * 1.7
    const y = adjusted(i, inset)
    const color = borders(x, radius, y)
    const shifted = abs(color) < 7
    if (shifted) {
      x += 25 * stretch
      if (moved || borders(x, radius, y) < 5) return
      moved = true
    } else if (color < 0) {
      if (self !== -1 || color > -8) return
      self = i
    }
    const top = round(nominal(i)) - 28
    const scores = Array.from({ length: 57 }, (_, j) => status(x, top + j, i === self, shifted))
    rows.push({ x, top, scores })
  }
  if (self === -1) return

  // Window crops alter the start and spacing of the list. Require a single
  // fit explaining every row, with up to two pixels of local rounding.
  let confidence = 0
  let result
  for (let first = 154; first <= 201; first++) {
    for (let last = 673; last <= 704; last++) {
      const pitch = (last - first) / 7
      if (pitch < 68 || pitch > 76) continue
      let score = 0
      const living: number[] = []
      for (let i = 0; i < rows.length; i++) {
        const { top, scores } = rows[i]
        const index = round(first + i * pitch) - top
        let value = scores[index] ?? 0
        for (let d = -2; d <= 2; d++) {
          const next = scores[index + d]
          if (abs(next) > abs(value) + abs(d)) value = next - sign(next) * abs(d)
        }
        if (!value || (i === self && value < 0)) {
          score = 0
          break
        }
        if (value > 0) living.push(i)
        score += abs(value)
      }
      if (score <= confidence) continue
      confidence = score
      const centers = rows.map(({ x }, i) => ({
        x: width / 2 + x * scale, y: (first + i * pitch - 24) * scale,
      }))
      result = { players: living.length, self, living, centers }
    }
  }
  // A blocked portrait can leave its frame and health strip visible. The
  // caller may compare identities between turns, so require interior detail.
  if (!result) return
  for (const { x, y } of result.centers) {
    let low = 1020, high = 0
    for (let dy = -14; dy <= 10; dy += 4) {
      for (let dx = -14; dx <= 14; dx += 4) {
        const p = 4 * (floor(y + (dy + .5) * scale) * width + floor(x + (dx + .5) * scale))
        const value = data[p] + 2 * data[p + 1] + data[p + 2]
        low = min(low, value)
        high = max(high, value)
      }
    }
    if (high - low < 120) return
  }
  return result
}

export function playersLeft(image: Bitmap) {
  return soloSidebar(image)?.players ?? null
}
