import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handCenters } from './hand-layout.ts'
import { readHand } from './hand.ts'
import portraits from './portraits.json' with { type: 'json' }

// Geometry only. The card bodies, lettering, flags and coins are swatches.
function fixture(width = 1460, height = 823) {
  const image = { width, height, data: new Uint8Array(width * height * 4) }
  const scale = height / 823
  const center = (x: number) => width / 2 + x * scale
  const purple = [148, 22, 137]
  const gold = [23, 189, 234]
  const white = [241, 242, 250]
  const green = [15, 215, 25]
  function rect(x: number, y: number, w: number, h: number, color: number[]) {
    for (let j = Math.floor(y * scale); j < (y + h) * scale; ++j) {
      for (let i = Math.floor(center(x)); i < center(x + w); ++i)
        image.data.set(color, (j * width + i) * 4)
    }
  }
  function flag(x: number, y = 723, size = 20) {
    rect(x - size / 2, y - size / 2, size, size, purple)
    const star = Math.round(size / 5)
    rect(x - star, y - star, 2 * star, 2 * star, gold)
  }
  function coin(x: number, y: number) {
    for (let j = -12; j <= 12; ++j) {
      for (let i = -12; i <= 12; ++i) {
        if (Math.hypot(i, j) <= 12) rect(x + i, y + j, 1, 1, gold)
      }
    }
    rect(x - 2, y - 6, 5, 13, white)
  }
  function body(x: number) {
    rect(x - 36, 748, 72, 68, [81, 90, 124])
    rect(x - 16, 783, 32, 4, white)
  }
  return { image, center, rect, flag, coin, body, white, green }
}

test('only confirms empty with the tray gradient, never on black, a flat crop or invalid input', () => {
  const { image, rect } = fixture()
  assert.equal(handCenters(image), undefined)
  rect(-160, 764, 260, 50, [24, 24, 24])
  assert.equal(handCenters(image), undefined)
  for (let y = 764; y < 814; y++) {
    const level = 19 + Math.floor((y - 764) / 2)
    rect(-160, y, 260, 1, [level, level, level])
  }
  assert.deepEqual(handCenters(image), [])
  assert.equal(handCenters({ ...image, data: image.data.subarray(0, 8) }), undefined)
  assert.equal(handCenters(fixture(640, 360).image), undefined)
})

test('keeps one, two and three held positions in order on centered and wider boards', () => {
  for (const row of [[-29], [-79, 21], [-129, -29, 71]]) {
    for (const { image, center, body, flag, coin } of [fixture(), fixture(2300, 1080)]) {
      for (const x of row) {
        body(x)
        if (x === row.at(-1)) flag(x - 38)
        else coin(x - 40, 723)
      }
      assert.deepEqual(handCenters(image), row.map(center))
    }
  }
})

test('small held portraits keep the unreadable middle card and never borrow printed stats', () => {
  const { image, body, flag, rect } = fixture()
  for (const x of [-129, -29, 71]) {
    body(x)
    flag(x - 38)
  }
  assert.deepEqual(readHand(image), [null, null, null])
  const step = 84 * .07
  // Scourfin and Timewarped Scourfin share a portrait. The tiny marker in
  // hand does not distinguish their effects.
  for (const [x, name] of [[-129, 'Sewer Rat'], [-29, 'Scourfin'], [71, 'Living Azerite']] as const) {
    const bytes = Buffer.from(portraits.find(row => row[0] === name)![1], 'base64')
    const value = (n: number) => 128 + ((n % 2 ? bytes[n >> 1] & 15 : bytes[n >> 1] >> 4) - 7) * 12
    for (let j = -4; j <= 4; ++j) {
      for (let i = -3; i <= 3; ++i) {
        const k = 3 * ((j + 4) * 7 + i + 3)
        rect(x + (i - .5) * step, 750 + (j - .5) * step, step, step, [value(k + 2), value(k + 1), value(k)])
      }
    }
  }
  assert.deepEqual(readHand(image), ['Sewer Rat', null, 'Living Azerite'])
})

test('a bright popup, incomplete title or extra card alongside a single is not a confirmed hand', () => {
  const { image, body, flag, rect, white } = fixture()
  body(-29)
  assert.equal(handCenters(image), undefined)
  flag(-67)
  rect(-45, 783, 32, 4, [90, 90, 90])
  assert.equal(handCenters(image), undefined)
  body(-29)
  body(71)
  assert.equal(handCenters(image), undefined)
  rect(-155, 500, 250, 310, white)
  assert.equal(handCenters(image), undefined)
})

test('a raised rightmost minion requires a distinct fourth title and border below it', () => {
  const { image, center, body, flag, coin, rect, green, white } = fixture()
  const row = [-197, -113, -29, 55]
  for (const x of row) body(x)
  coin(-244, 756)
  coin(-158, 736)
  flag(-67)
  flag(31, 452, 58)
  rect(2, 482, 12, 160, green)
  rect(233, 482, 12, 160, green)
  assert.equal(handCenters(image), undefined)
  rect(30, 795, 28, 4, white)
  assert.equal(handCenters(image), undefined)
  rect(-9, 788, 9, 30, green)
  assert.deepEqual(handCenters(image), [...row, 125].map(center))
  rect(-171, 723, 27, 27, [12, 12, 12])
  assert.equal(handCenters(image), undefined)
})
