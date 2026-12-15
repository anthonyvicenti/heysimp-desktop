import assert from 'node:assert/strict'
import { test } from 'node:test'
import { announcedTier, lobbyReader } from './lobby.ts'
import { profileTier } from './profile.ts'
import { readBoard } from './reader.ts'

const frame = { runId: 'run', generation: 1, sourceId: 's', sequence: 1, atMs: 100 }

// Geometry-only stand-ins, with contrasting bands in place of hero art.
function fixture() {
  const width = 1460, height = 823
  const image = { width, height, data: new Uint8Array(width * height * 4) }
  const centers = Array.from({ length: 8 }, (_, i) => ({ x: 226 - 2 * i, y: 156 + i * 72 }))
  const sidebar = { self: 3, living: [0,1,3,4,5,7], centers }
  const white = [204, 221, 233], purple = [151, 30, 173], yellow = [3, 175, 244], dark = [20, 20, 20]
  const rect = (x: number, y: number, w: number, h: number, color: number[]) => {
    for (let j = Math.round(y); j < Math.round(y + h); ++j) {
      for (let i = Math.round(x); i < Math.round(x + w); ++i) image.data.set(color, (j * width + i) * 4)
    }
  }
  function hero(index: number, swap = false) {
    const { x, y } = centers[index]
    rect(x - 17, y - 16, 34, 32, swap ? white : dark)
    rect(x - 17, y - 16, 16, 32, swap ? dark : white)
  }
  for (let i = 0; i < 8; i++) hero(i)
  function notice(index: number, tier: number, tail = true, zoom = 1) {
    const { x, y } = centers[index]
    const block = (dx: number, dy: number, w: number, h: number, color: number[]) =>
      rect(x + 58 + (1 - zoom) * 40 + dx * zoom, y + 2 + (1 - zoom) * 7 + dy * zoom, w * zoom, h * zoom, color)
    if (tail) block(-51, -3, 14, 8, white)
    block(-40, -25, 81, 51, white)
    block(-17, -20, 35, 41, dark)
    block(-12, -14, 25, 29, purple)
    const star = (cx: number, cy: number) => block(cx - 2, cy - 2, 5, 5, yellow)
    if (tier === 1 || tier === 5) star(0, 0)
    if (tier === 3) star(0, 5)
    for (const side of [-6, 6]) {
      if (tier === 2 || tier === 6) star(side, 0)
      if (tier === 3 || tier === 4) star(side, -5)
      if (tier === 4) star(side, 5)
      if (tier >= 5) {
        star(side, -9)
        star(side, 9)
      }
    }
  }
  return { image, sidebar, hero, notice, rect, dark, white, purple, yellow }
}

test('the white callout needs a tail, a purple flag and a complete arrangement of upgrade stars', () => {
  for (const tier of [2, 3, 4, 5, 6]) {
    const { image, sidebar, notice } = fixture()
    notice(1, tier, false)
    assert.equal(announcedTier(image, sidebar.centers[1]), undefined)
    notice(1, tier)
    assert.equal(announcedTier(image, sidebar.centers[1]), tier)
  }
  const { image, sidebar, notice } = fixture()
  notice(1, 1)
  assert.equal(announcedTier(image, sidebar.centers[1]), undefined)
  notice(2, 2, true, .66)
  assert.equal(announcedTier(image, sidebar.centers[2]), 2)
})

test('skip the player and the eliminated rivals while retaining each unreadable living slot', () => {
  const { image, sidebar, notice } = fixture()
  for (const i of [1, 2, 3, 4, 6, 7]) notice(i, 4)
  assert.deepEqual(lobbyReader().read(frame, image, sidebar), [null, '4', '4', null, '4'])
})

test('successive announcements update the same slot once and expire separately after 20 seconds', () => {
  const reader = lobbyReader()
  const next = (sequence: number, atMs: number) => ({ ...frame, sequence, atMs })
  const a = fixture(), b = fixture(), c = fixture(), empty = fixture()
  a.notice(0, 2)
  b.notice(1, 3)
  c.notice(0, 4)
  assert.deepEqual(reader.read(frame, a.image, a.sidebar), ['2', null, null, null, null])
  assert.deepEqual(reader.read(next(2, 500), b.image, b.sidebar), ['2', '3', null, null, null])
  assert.deepEqual(reader.read(next(3, 700), c.image, c.sidebar), ['4', '3', null, null, null])
  assert.deepEqual(reader.read(next(4, 20600), empty.image, empty.sidebar), ['4', null, null, null, null])
  assert.equal(reader.read(next(5, 20701), empty.image, empty.sidebar), undefined)
})

test('profile tiers never follow a different hero, a reordered list, a blank frame or another run', () => {
  const reader = lobbyReader()
  const { image, sidebar } = fixture()
  const start = () => assert.deepEqual(reader.read(frame, image, sidebar, { index: 1, tier: 4 }),
    [null, '4', null, null, null])
  const next = { ...frame, sequence: 2, atMs: 400 }
  for (const change of [{ generation: 2 }, { runId: 'x' }, { sourceId: 'y' }, { sequence: 1 }, { atMs: 50 }]) {
    start()
    assert.equal(reader.read({ ...next, ...change }, image, sidebar), undefined)
  }
  for (const i of [1, sidebar.self]) {
    start()
    const swapped = fixture()
    swapped.hero(i, true)
    assert.equal(reader.read(next, swapped.image, swapped.sidebar), undefined)
  }
  start()
  assert.equal(reader.read(next, image, { ...sidebar, living: [0,1,3,4,5] }), undefined)
  start()
  readBoard(next, fixture().image, undefined, reader)
  assert.equal(reader.read({ ...next, sequence: 3 }, image, sidebar), undefined)
  start()
  reader.clear()
  assert.equal(reader.read(next, image, sidebar), undefined)
})

test('the profile reader counts only the stars, with a gray Tavern toolbar, parchment, arrow and flame', () => {
  const { image, sidebar, rect, purple, yellow, dark } = fixture()
  for (const [x, y] of [[-128, 159], [128, 149]]) rect(730 + x - 10, y - 10, 21, 21, [100, 100, 100])
  rect(790, 350, 245, 100, [92, 123, 157])
  rect(815, 383, 31, 35, purple)
  for (const x of [822, 838]) for (const y of [394, 406]) rect(x - 3, y - 3, 7, 7, yellow)
  assert.equal(profileTier(image, sidebar.centers), undefined)
  rect(914, 385, 20, 30, [190, 110, 30])
  rect(972, 385, 32, 30, [12, 48, 195])
  assert.equal(profileTier(image, sidebar.centers)?.tier, 4)
  rect(590, 145, 35, 34, dark)
  assert.equal(profileTier(image, sidebar.centers), undefined)
})
