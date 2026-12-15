import { priceLayout, type Bitmap } from './stats.ts'

// The clock uses a different size and spacing from minion stats. Each
// 12 × 16 mask is the majority shape of a digit (0–9) or the final "s"
// in visible timer labels. Three hex digits encode each row, low bit left.
const glyphs = [
  '0f03fc7ee7c67c6f87f8ff0ff0ff0fe1f63e63e7fe3f80f0',
  '3f03f83ff3fe3fe3fc3fc3fc3fc3fc3fc3fc3fc3fcffeffe',
  '3f03fcfcef8ff8ffbf7bf79f3cc1c00e0c78ffcffeffeffc',
  '3fc7fe3ff1e71c01f07f87f8fc0f80f00e0470f7ff1ff0f8',
  '3807c07e07f07f07f87cc7cc7c67c7ffffff7c07c0fe0fe0',
  '7fc7fc3fc01c00e1fe7fe7fef80e00e00e1cffe7ff1fe0f8',
  '3e03f819c00e00e3ef3ff7fff9ff1fe1fe3ee3e67e3fc1f0',
  '7feffe7ff6073003c01c01e01f01f01f81f81f81f81f80f8',
  '1f87fc78e70f61f3fe3fc3fc7eefc7f07e1fe3f7ff3fe1f8',
  '0f83fe7ee7c7f87f8ff8ff9fffeffef7c7003983fc1fe07c',
  '1f87fc7de31e03e07e1fe3fe7f8ff0fc0f86f1f7ff3ff1fc',
].map(hex => hex.match(/.../g)!.map(s => parseInt(s, 16)))

const stride = 80
const lines = 47
const suffix = 10
type Span = { start: number; end: number }

// The label sits on a dark plaque. Project the bright ink onto each axis
// to find the text line first, then the individual characters within it.
function spans(counts: Uint8Array, minimum: number, gap = 0) {
  const result: Span[] = []
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] < minimum) continue
    const prev = result.at(-1)
    if (prev && i - prev.end <= gap + 1) prev.end = i
    else result.push({ start: i, end: i })
  }
  return result
}

function recognize(ink: Uint8Array, x: number, y: number, w: number, h: number) {
  const sample = new Uint16Array(16)
  for (let j = 0; j < 16; j++) {
    const offset = (y + Math.floor((j + 0.5) * h / 16)) * stride + x
    for (let i = 0; i < 12; i++) {
      sample[j] |= ink[offset + Math.floor((i + 0.5) * w / 12)] << i
    }
  }
  // Downsampling can move a narrow top stroke one row. Compare all
  // translations of the same glyph before looking for the runner-up.
  let best = 192, second = 192, symbol = -1
  for (let i = 0; i < glyphs.length; i++) {
    const shape = glyphs[i]
    let score = 192
    for (let dy = -1; dy <= 1; dy++) {
      let errors = dy ? 4 : 0
      for (let j = 0; j < 16; j++) {
        let bits = shape[j] ^ (sample[j + dy] ?? 0)
        while (bits) {
          bits &= bits - 1
          errors++
        }
      }
      score = Math.min(score, errors)
    }
    if (score < best) {
      second = best
      best = score
      symbol = i
    } else second = Math.min(second, score)
  }
  if (best > 38 || second - best < 8 || (symbol === 1 ? w > 11 : w < 11)) return
  return symbol
}

function label(ink: Uint8Array, rows: Uint8Array) {
  const bands = spans(rows, 5, 1).filter(s => s.end - s.start >= 13)
  if (bands.length !== 1 || bands[0].end - bands[0].start > 26) return
  const { start, end } = bands[0]
  const columns = new Uint8Array(stride)
  for (let y = start; y <= end; y++) {
    for (let x = 0; x < stride; x++) columns[x] += ink[y * stride + x]
  }
  const letters = []
  for (const span of spans(columns, 2)) {
    const w = span.end - span.start + 1
    if (w < 5) continue
    let top = end, bottom = start
    for (let y = start; y <= end; y++) {
      let count = 0
      for (let x = span.start; x <= span.end; x++) count += ink[y * stride + x]
      if (count >= 2) {
        top = Math.min(top, y)
        bottom = y
      }
    }
    const h = bottom - top + 1
    if (h < 12) continue
    if (h > 24 || w > 19) return
    const symbol = recognize(ink, span.start, top, w, h)
    if (symbol == null) return
    letters.push({ symbol, center: (span.start + span.end) / 2 - stride / 2, bottom, h })
  }
  // A missing leading digit must not shorten the apparent clock. Check
  // centering, spacing, baseline and the actual seconds suffix together.
  if (letters.length < 2 || letters.length > 4 || letters.at(-1)?.symbol !== suffix) return
  let value = 0
  for (let i = 0; i < letters.length; i++) {
    const { symbol, center, bottom, h } = letters[i]
    if (Math.abs(center - 18 * (i - (letters.length - 1) / 2)) > 5 ||
        Math.abs(bottom - letters[0].bottom) > 3) return
    if (i > 0) {
      const previous = letters[i - 1]
      const gap = center - previous.center
      // A covered 4 can leave just its right stem. Unlike a real 1 it
      // sits too close to the next digit or the narrower suffix.
      if (Math.abs(gap - 18) > 2 || (previous.symbol === 1 && gap < (symbol === suffix ? 16.5 : 17))) return
    }
    if (i === letters.length - 1) return value
    if (h < 16 || Math.abs(h - letters[0].h) > 3 || symbol === suffix ||
        (i === 0 && !symbol && letters.length > 2)) return
    value = value * 10 + symbol
  }
}

function readInk({ width, height, data }: Bitmap, origin: number, stretch: number, faint: boolean) {
  const scale = height / 823
  const white = new Uint8Array(stride * lines), red = new Uint8Array(stride * lines)
  const whiteRows = new Uint8Array(lines), redRows = new Uint8Array(lines)
  const brightness = faint ? 132 : 154
  const saturation = faint ? 63 : 95
  for (let y = 0; y < lines; y++) {
    const row = width * Math.floor((348 + y + 0.5) * scale)
    for (let x = 0; x < stride; x++) {
      const px = Math.floor(width / 2 + (origin + (453 + x - stride / 2 + 0.5) * stretch) * scale)
      if (px >= width) return
      const p = 4 * (row + px)
      const r = data[p + 2], g = data[p + 1], b = data[p]
      if (Math.min(r, g, b) > brightness) {
        white[y * stride + x] = 1
        whiteRows[y]++
      } else if (r > 130 && r - Math.max(g, b) > saturation) {
        red[y * stride + x] = 1
        redRows[y]++
      }
    }
  }
  return [label(white, whiteRows), label(red, redRows)]
}

/** Read visible remaining seconds only. No estimate from turn number,
 * capture time, rope progress or the color of the text. */
export function recruitSeconds(image: Bitmap, prices?: ReturnType<typeof priceLayout>): number | undefined {
  const { width, height, data } = image
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || height < 420 ||
      width < height * 1.2 || data.length !== width * height * 4) return
  const layout = prices ?? priceLayout(image)
  if (!layout) return
  // Compression can fade the narrow strokes. Keep the same shape checks
  // for both thresholds and never choose between contradictory readings.
  let seconds: number | undefined
  for (const faint of [false, true]) {
    const results = readInk(image, layout.origin, layout.stretch, faint)
    if (!results) return
    for (const n of results) {
      if (n == null) continue
      if (seconds != null && seconds !== n) return
      seconds = n
    }
  }
  return seconds
}
