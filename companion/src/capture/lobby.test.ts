import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sampleVideo, stableChange } from './change.ts'

type Bubble = {
  row: number
  x?: number
  y?: number
  zoom?: number
  symbol?: 'pair' | 'triangle' | 'glint'
  missing?: 'left' | 'right' | 'purple' | 'gold'
}

// The picker sees RGBA. Use solid colors and geometric marks, including
// enough unrelated background contrast to distinguish a real blank frame.
function frame(bubbles: Bubble[], height = 823, board = true) {
  const width = Math.round(height * 16 / 9)
  const rgba = new Uint8ClampedArray(width * height * 4)
  const scale = height / 823
  function rect(cx: number, cy: number, w: number, h: number, rgb: number[]) {
    const left = Math.round(width / 2 + (cx - w / 2) * scale)
    const right = Math.round(width / 2 + (cx + w / 2) * scale)
    for (let y = Math.round((cy - h / 2) * scale); y < Math.round((cy + h / 2) * scale); y++) {
      for (let x = left; x < right; x++) rgba.set(rgb, (y * width + x) * 4)
    }
  }
  rect(0, 400, 100, 80, [115, 72, 41])
  for (const { row, x = -424, y = 157 + row * 72, zoom = 1, symbol, missing } of bubbles) {
    const cream = [235, 232, 221], gold = [228, 198, 37]
    const mark = (dx: number, dy: number, w: number, h: number, rgb: number[]) =>
      rect(x + dx * zoom, y + dy * zoom, w * zoom, h * zoom, rgb)
    if (missing !== 'left') mark(-30, 0, 21, 42, cream)
    if (missing !== 'right') mark(30, 0, 21, 42, cream)
    if (missing !== 'purple') mark(0, 0, 24, 26, [144, 25, 135])
    if (missing === 'gold') continue
    if (symbol === 'glint') mark(0, 0, 2, 2, gold)
    else {
      const dy = symbol === 'triangle' ? -4 : 0
      for (const dx of [-6, 6]) mark(dx, dy, 6, 5, gold)
      if (symbol === 'triangle') mark(0, 5, 6, 5, gold)
    }
  }
  const result = sampleVideo(rgba, width, height, board)
  rgba.fill(0)
  return result
}

test('a stable sidebar announcement refreshes on the next pair, even during the counter cooldown', () => {
  for (const height of [420, 671, 823, 1080, 1440]) {
    const filter = stableChange()
    const base = frame([], height)
    const pair = frame([{ row: 2 }], height)
    const next = frame([{ row: 2, symbol: 'triangle' }], height)
    assert.equal(filter.compare(base, 0), 'settling')
    assert.equal(filter.compare(base, 250), 'changed')
    assert.equal(filter.compare(pair, 500), 'settling')
    assert.equal(filter.compare(pair, 750), 'changed')
    assert.equal(filter.compare(next, 1000), 'settling')
    assert.equal(filter.compare(next, 1250), 'changed')
    assert.equal(filter.compare(next, 1500), 'unchanged')
    assert.equal(filter.compare(base, 1750), 'unchanged')
  }
})

test('a flash, slight movement and a fading neighbor do not cause another read', () => {
  const filter = stableChange()
  const base = frame([])
  const first = frame([{ row: 0, x: -460 }])
  const second = frame([{ row: 7, x: -412 }])
  const both = frame([{ row: 0, x: -460 }, { row: 7, x: -412 }])
  filter.compare(base, 0)
  filter.compare(base, 250)
  assert.equal(filter.compare(first, 500), 'settling')
  assert.equal(filter.compare(base, 750), 'unchanged')
  assert.equal(filter.compare(first, 1000), 'settling')
  assert.equal(filter.compare(second, 1250), 'settling')
  assert.equal(filter.compare(second, 1500), 'changed')
  assert.equal(filter.compare(frame([{ row: 7, x: -413, y: 662 }]), 1750), 'unchanged')
  assert.equal(filter.compare(both, 2000), 'settling')
  assert.equal(filter.compare(both, 2250), 'changed')
  assert.equal(filter.compare(first, 2500), 'unchanged')
})

test('a compact announcement in a shifted window still needs two flanks and a stable shield', () => {
  const height = 1587
  const bubble = { row: 3, x: -414, y: 388, zoom: .39 }
  const filter = stableChange()
  const base = frame([], height)
  filter.compare(base, 0)
  filter.compare(base, 250)
  for (const missing of ['left', 'right', 'purple', 'gold'] as const) {
    assert.equal(filter.compare(frame([{ ...bubble, missing }], height), 500), 'unchanged')
  }
  assert.equal(filter.compare(frame([{ ...bubble, symbol: 'glint' }], height), 500), 'unchanged')
  const compact = frame([bubble], height)
  assert.equal(filter.compare(compact, 500), 'settling')
  assert.equal(filter.compare(compact, 750), 'changed')
  assert.equal(filter.compare(frame([{ ...bubble, x: -413, y: 389 }], height), 1000), 'unchanged')
  const next = frame([{ ...bubble, symbol: 'triangle' }], height)
  assert.equal(filter.compare(next, 1250), 'settling')
  assert.equal(filter.compare(next, 1500), 'changed')
})

test('incomplete balloons, stray ink and non-board readers stay on the regular grid', () => {
  const filter = stableChange()
  const base = frame([])
  filter.compare(base, 0)
  filter.compare(base, 250)
  for (const missing of ['left', 'right', 'purple', 'gold'] as const) {
    assert.equal(filter.compare(frame([{ row: 2, missing }]), 1000), 'unchanged')
  }
  assert.equal(filter.compare(frame([{ row: 2, symbol: 'glint' }]), 1250), 'unchanged')
  assert.equal(filter.compare(frame([{ row: 2, x: -190 }]), 1500), 'unchanged')
  const other = frame([{ row: 2 }], 823, false)
  assert.equal(other.counters, undefined)
  assert.equal(filter.compare(other, 1750), 'unchanged')
  filter.reset()
  assert.equal(filter.compare(base, 2000), 'settling')
})
