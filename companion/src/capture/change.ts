import { countersDiffer, sampleCounters } from './tavern.ts'

// Work on a tiny local sample. Never send the raw video or a stream of identical screenshots to a reader.
export const sampleWidth = 96
export const sampleHeight = 54
type Sample = { colors: Uint8ClampedArray; width: number; height: number; counters?: ReturnType<typeof sampleCounters> }

export function sampleVideo(rgba: Uint8ClampedArray, width: number, height: number, board: boolean): Sample {
  const colors = new Uint8ClampedArray(sampleWidth * sampleHeight * 4)
  for (let y = 0; y < sampleHeight; y++) {
    const row = Math.floor((y + .5) * height / sampleHeight) * width
    for (let x = 0; x < sampleWidth; x++) {
      const src = (row + Math.floor((x + .5) * width / sampleWidth)) * 4
      const dst = (y * sampleWidth + x) * 4
      colors[dst] = rgba[src]
      colors[dst + 1] = rgba[src + 1]
      colors[dst + 2] = rgba[src + 2]
    }
  }
  return { colors, width, height, counters: board ? sampleCounters(rgba, width, height) : undefined }
}

function different(a: Sample, b: Sample, threshold = 18) {
  if (a.width !== b.width || a.height !== b.height) return true
  let changes = 0
  // Ignore the top and bottom margins and isolated motion like a clock, cursor or highlight.
  for (let y = 4; y < sampleHeight - 3; y++) {
    for (let x = 2; x < sampleWidth - 2; x++) {
      const i = (y * sampleWidth + x) * 4
      const delta = Math.abs(a.colors[i] - b.colors[i]) + Math.abs(a.colors[i + 1] - b.colors[i + 1])
        + Math.abs(a.colors[i + 2] - b.colors[i + 2])
      if (delta > 60 && ++changes >= threshold) return true
    }
  }
  return false
}

function blank(colors: Uint8ClampedArray) {
  let high = 0
  let low = 765
  for (let i = 0; i < colors.length; i += 4) {
    const level = colors[i] + colors[i + 1] + colors[i + 2]
    high = Math.max(high, level)
    low = Math.min(low, level)
    if (high - low > 24) return false
  }
  return true
}

export function stableChange() {
  let last: Sample | undefined
  let pending: Sample | undefined
  let lastMs = -Infinity
  let since = 0
  function reset() {
    last = pending = undefined
    lastMs = -Infinity
    since = 0
  }
  function compare(frame: Sample, boardMs?: number) {
    if (blank(frame.colors)) {
      reset()
      return 'blank'
    }
    // Let a large popup through immediately. Give small counter changes
    // their own shorter interval, even when the general grid missed them.
    const elapsed = boardMs == null ? Infinity : boardMs - lastMs
    const small = last !== undefined && !different(last, frame, elapsed < 6000 ? 480 : 18)
    // Short-lived upgrade bubbles can arrive before the counter cooldown
    // ends. They still need two matching samples, like other small changes.
    if (small && (boardMs == null || !countersDiffer(last?.counters, frame.counters, elapsed < 750))) {
      pending = undefined
      return 'unchanged'
    }
    if (!pending || different(pending, frame, boardMs == null ? 18 : 360)
      || (small && countersDiffer(pending.counters, frame.counters))) {
      pending = frame
      since = boardMs ?? 0
      return 'settling'
    }
    if (boardMs != null && different(pending, frame, 110) && boardMs - since < 1000) {
      pending = frame
      return 'settling'
    }
    last = frame
    lastMs = boardMs ?? -Infinity
    pending = undefined
    return 'changed'
  }
  return { compare, reset }
}
