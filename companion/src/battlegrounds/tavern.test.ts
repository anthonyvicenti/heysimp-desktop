import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBoard } from './reader.ts'
import { readStats } from './stats.ts'
import { shopTier } from './shop-tier.ts'
import { readTavern } from './tavern.ts'
import portraits from './portraits.json' with { type: 'json' }

// Small geometric substitutes for the price numerals and two-tone controls.
function toolbar() {
  const image = { width: 1460, height: 823, data: new Uint8Array(1460 * 823 * 4) }
  const gold = [23, 189, 234, 255]
  const purple = [148, 22, 137, 255]
  const white = [237, 243, 255, 255]
  function rect(x: number, y: number, w: number, h: number, ink: number[]) {
    for (let i = 0; i < h; ++i) {
      for (let j = 0; j < w; ++j) {
        image.data.set(ink, ((y + i) * image.width + 730 + x + j) * 4)
      }
    }
  }
  function control(x: number, y: number) {
    rect(x - 25, y - 25, 51, 51, purple)
    rect(x - 11, y - 11, 23, 23, gold)
  }
  function one(x: number, y = 116, ink = white) {
    rect(x - 2, y - 7, 4, 15, ink)
    rect(x - 3, y + 7, 6, 1, ink)
    rect(x - 3, y - 5, 5, 1, ink)
  }
  function star(x: number, y: number) {
    rect(-59 + x - 4, 171 + y - 3, 9, 7, gold)
  }
  control(128, 159)
  one(128)
  rect(-77, 153, 36, 36, purple)
  function flag(x: number) {
    rect(x - 10, 238, 21, 21, purple)
    rect(x - 3, 245, 7, 7, gold)
  }
  return { image, control, one, star, flag, rect, gold, purple, white }
}

function market() {
  const { image, rect, gold, purple, control, star, one, white } = toolbar()
  control(213, 135)
  star(0, 0)
  const positions = [
    [], [[0,0]], [[-6,0],[6,0]], [[-6,-4],[6,-4],[0,4]], [[-6,-4],[6,-4],[-6,4],[6,4]],
    [[-6,-7],[6,-7],[0,0],[-6,7],[6,7]], [[-6,-7],[6,-7],[-6,0],[6,0],[-6,7],[6,7]],
  ]
  function badge(x: number, tier: number) {
    rect(x - 12, 236, 25, 25, purple)
    for (const [dx, dy] of positions[tier]) rect(x + dx - 2, 246 + dy, 5, 5, gold)
  }
  // Paint only the low-resolution fingerprint, with no game artwork.
  function portrait(name: string, cx: number, cy: number, step = 7.7) {
    const bytes = Buffer.from(portraits.find(row => row[0] === name)![1], 'base64')
    const channel = (n: number) => 115 + ((n % 2 ? bytes[n >> 1] & 15 : bytes[n >> 1] >> 4) - 7) * 11
    for (let y = -4; y <= 4; y++) {
      for (let x = -3; x <= 3; x++) {
        const i = ((y + 4) * 7 + x + 3) * 3
        rect(Math.round(cx + (x - .5) * step), Math.round(cy + (y - .5) * step),
          Math.ceil(step), Math.ceil(step), [channel(i + 2), channel(i + 1), channel(i), 255])
      }
    }
  }
  function minion(name: string, x: number, tier?: number) {
    portrait(name, x, tier ? 308 : 451)
    if (tier) badge(x, tier)
    one(x - 29, tier ? 342 : 485)
    one(x + 29, tier ? 342 : 485)
  }
  function held(name: string) {
    rect(-65, 748, 72, 68, [81, 90, 124, 255])
    rect(-45, 783, 32, 4, white)
    rect(-77, 713, 20, 20, purple)
    rect(-71, 719, 8, 8, gold)
    portrait(name, -29, 750, 84 * .07)
  }
  return { image, badge, rect, minion, held }
}

test('shop flags require a complete star layout on a purple backing', () => {
  const { image, badge, rect } = market()
  const slot = { attack: 1, health: 1, x: 730, y: 306 }
  for (let tier = 1; tier <= 6; tier++) {
    badge(0, tier)
    assert.equal(shopTier(image, slot), tier)
  }
  rect(-11, 236, 12, 26, [24, 24, 24, 255])
  assert.equal(shopTier(image, slot), undefined)
  assert.equal(shopTier(image, { ...slot, x: 3 }), undefined)
})

test('faded stars keep a four-slot shop aligned around an unreadable left edge and a spell', () => {
  const { image, rect, minion } = market()
  minion('Alleycat', -53, 1)
  minion('Sellemental', 53, 1)
  for (const x of [-159, -53, 53, 159]) {
    rect(x - 12, 236, 25, 25, [148, 22, 137, 255])
    rect(x - 3, 245, 7, 7, [105, 142, 168, 255])
  }
  const result = readBoard({ runId: 'a', sourceId: 'b', sequence: 1, generation: 1, atMs: 0 }, image)
  assert.deepEqual(result?.rows?.shop, [null, 'Alleycat 1/1 [tier 1]', 'Sellemental 1/1 [tier 1]', null])
})

test('shared portraits only resolve for a verified matching shop print in an independently dated Tavern', () => {
  const { image, minion, held, badge } = market()
  const wolf = 'Goldrinn, the Great Wolf'
  const frame = { runId: 'a', sourceId: 'b', sequence: 1, generation: 1, atMs: 0 }
  const read = () => readBoard(frame, image)?.rows
  minion(wolf, -106, 5)
  minion('Voidlord', 0, 6)
  minion('Selfless Hero', 106, 1)
  minion(wolf, 0)
  held(wolf)
  const known = read()
  assert.equal(known?.shop?.[0], wolf + ' 1/1 [tier 5]')
  assert.equal(known?.warband?.[0], wolf + ' 1/1')
  assert.deepEqual(known?.hand, [wolf])
  badge(-106, 6)
  assert.deepEqual(read()?.hand, [null])
  assert.equal(read()?.warband?.[0], '? 1/1')
  minion('Dire Wolf Alpha', -106, 1)
  assert.deepEqual(read()?.hand, [null])
  assert.equal(read()?.warband?.[0], '? 1/1')
})

test('counts the tier badge separately from a two-digit upgrade price and ignores obscured gold', () => {
  const { image, control, one, star } = toolbar()
  control(213, 135)
  control(-130, 159)
  one(-137)
  one(-123)
  star(-9, -6)
  star(9, -6)
  star(0, 7)
  assert.deepEqual(readTavern(image), { tier: 3, levelCost: 11, refreshCost: 1, gold: undefined })
  const stats = readStats(image)
  assert.deepEqual(readTavern(image, stats), readTavern(image))
  assert.equal(readTavern(image, { ...stats, prices: undefined }), undefined)
  assert.equal(readTavern(image, { ...stats, gold: 0 })?.gold, 0)
})

test('requires both visible shop controls and withholds an incomplete star pattern or missing price', () => {
  const { image, control, star } = toolbar()
  star(-9, 0)
  assert.equal(readTavern(image), undefined)
  control(213, 135)
  assert.deepEqual(readTavern(image), { tier: undefined, levelCost: undefined, refreshCost: 1, gold: undefined })
  star(9, 0)
  assert.equal(readTavern(image)?.tier, 2)
  assert.equal(readTavern({ ...image, data: new Uint8Array(12) }), undefined)
})

test('keeps a four-slot shop aligned with a covered minion and a spell on the right', () => {
  const { image, control, one, star, flag } = toolbar()
  control(213, 135)
  control(-130, 159)
  one(-130, 116, [0, 0, 250, 255])
  star(0, 0)
  for (const x of [-159, -53, 53, 159]) flag(x)
  // Only the middle two minions show digits, and one corner is hidden.
  one(-53 - 29, 342)
  one(-53 + 29, 342)
  one(53 + 29, 342)
  one(159 - 39, 265)
  const result = readBoard({ runId: 'a', sourceId: 'b', sequence: 1, generation: 1, atMs: 0 }, image)
  assert.equal(result?.facts.phase, 'recruit')
  assert.equal(result?.facts.levelCost, 1)
  assert.deepEqual(result?.rows?.shop, [null, '? 1/1', '? ?/1', null])
})
