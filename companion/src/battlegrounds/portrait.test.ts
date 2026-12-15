import assert from 'node:assert/strict'
import { test } from 'node:test'
import { identifyMinion } from './portrait.ts'
import portraits from './portraits.json' with { type: 'json' }
import type { StatSlot } from './stats.ts'

const slot: StatSlot = { x: 180, y: 192, attack: null, health: null }

// Paint the coarse reference cells and superimpose golden flares or sparks.
function fixture(name: string, columns: number[], radius: number, sparks = false) {
  const width = 352, height = 823
  const data = new Uint8Array(width * height * 4)
  const bytes = Buffer.from(portraits.find(row => row[0] === name)![1], 'base64')
  const channel = (n: number) => 128 + ((n % 2 ? bytes[n >> 1] & 15 : bytes[n >> 1] >> 4) - 7) * 12
  for (let y = -42; y <= 42; y++) {
    for (let x = -38; x <= 38; x++) {
      const i = Math.max(0, Math.min(6, 3 + Math.round(x / 7.7)))
      const j = Math.max(0, Math.min(8, 4 + Math.round(y / 7.7)))
      const k = (j * 7 + i) * 3
      const glare = sparks
        ? columns.some(cx => [-18, 0, 18].some(cy => Math.abs(x - cx) + Math.abs(y - cy) < radius))
        : columns.some(cx => Math.abs(cx - x) <= radius) && Math.abs(y) < 23
      const p = 4 * ((slot.y + 3 + y) * width + slot.x + x)
      const light = sparks ? [120, 240, 255] : [156, 255, 255]
      data.set(glare ? light : [channel(k + 2), channel(k + 1), channel(k)], p)
    }
  }
  return { width, height, data }
}

test('a known glow can recover an obscured portrait without stat hints', () => {
  const guardian = fixture('Cobalt Guardian', [-16, 0, 16], 5)
  assert.equal(identifyMinion(guardian, slot), null)
  assert.equal(identifyMinion(guardian, { ...slot, tags: ['golden', 'divine shield'] }), 'Cobalt Guardian')
  const golem = fixture('Harvest Golem', [-16, 8], 5)
  assert.equal(identifyMinion(golem, slot), null)
  assert.equal(identifyMinion(golem, { ...slot, tags: ['golden'] }), 'Harvest Golem')
  const demon = fixture('Voidlord', [-24, 8], 3)
  assert.equal(identifyMinion(demon, { ...slot, tags: ['divine shield'] }), 'Voidlord')
})

test('scattered sparks leave enough of each cell to compare two different golden portraits', () => {
  const golden = { ...slot, tags: ['golden'] }
  const wolf = fixture('Kindly Grandmother', [-22, 2, 20], 9, true)
  const mech = fixture('Micro Machine', [-24, 8], 9, true)
  assert.equal(identifyMinion(wolf, slot), null)
  assert.equal(identifyMinion(mech, slot), null)
  assert.equal(identifyMinion(wolf, golden), 'Kindly Grandmother')
  assert.equal(identifyMinion(mech, golden), 'Micro Machine')
  assert.equal(identifyMinion(fixture('Kindly Grandmother', [-16, 0, 16], 18, true), golden), null)
})

test('glow cannot override a shared portrait or too little visible detail', () => {
  const glowing = { ...slot, tags: ['golden', 'divine shield'] }
  const shared = fixture('Annoy-o-Tron', [-16, 16], 3)
  assert.equal(identifyMinion(shared, glowing), null)
  assert.equal(identifyMinion(shared, glowing, true), 'Annoy-o-Tron')
  const covered = fixture('Cobalt Guardian', [-8, 8], 10)
  assert.equal(identifyMinion(covered, glowing), null)
  covered.data.fill(200)
  assert.equal(identifyMinion(covered, glowing), null)
})

test('comparing the same uncovered cells resolves close calls only on golden cards', () => {
  const golden = { ...slot, tags: ['golden'] }
  const shield = { ...slot, tags: ['divine shield'] }
  const hunter = fixture('Rockpool Hunter', [-16, 0, 16], 3)
  const machine = fixture('Micro Machine', [-24, 0, 24], 4)
  assert.equal(identifyMinion(hunter, slot), null)
  assert.equal(identifyMinion(machine, shield), null)
  assert.equal(identifyMinion(hunter, golden), 'Rockpool Hunter')
  assert.equal(identifyMinion(machine, golden), 'Micro Machine')
  assert.equal(identifyMinion(fixture('Wrath Weaver', [-24, 8], 5), golden), 'Wrath Weaver')
})

test('uncovered cells must still distinguish shared prints and show most of the portrait', () => {
  const golden = { ...slot, tags: ['golden'] }
  const shared = fixture('Iron Sensei', [-24, 8], 5)
  const hidden = fixture('Micro Machine', [-24, -8, 8, 24], 7)
  assert.equal(identifyMinion(shared, golden), null)
  assert.equal(identifyMinion(hidden, golden), null)
})

test('a sliding portrait without readable stats can be re-centered within its own slot', () => {
  const pup = fixture('Pupbot', [], 0)
  const right = { ...slot, x: slot.x + 12 }
  const left = { ...slot, x: slot.x - 12 }
  assert.equal(identifyMinion(pup, right), 'Pupbot')
  assert.equal(identifyMinion(fixture('Micro Machine', [], 0), left), 'Micro Machine')
  assert.equal(identifyMinion(pup, { ...right, attack: 2, health: 1 }), null)
  assert.equal(identifyMinion(pup, { ...slot, x: slot.x + 106 }), null)
  assert.equal(identifyMinion(fixture('Annoy-o-Tron', [], 0), left), null)
})

test('a missing stat and a weak portrait lead cannot turn glare into a different minion', () => {
  const covered = fixture('Micro Machine', [-24, 8], 10)
  assert.equal(identifyMinion(covered, { ...slot, attack: 5, tags: ['golden'] }), null)
  assert.equal(identifyMinion(covered, slot), null)
})

test('temporary glare on ordinary cards requires agreement on the clear cells and both corners', () => {
  const anchored = { ...slot, attack: 4, health: 3 }
  const golem = fixture('Harvest Golem', [-12, 12], 6)
  assert.equal(identifyMinion(golem, anchored), 'Harvest Golem')
  assert.equal(identifyMinion(golem, { ...slot, health: 3 }), null)
  assert.equal(identifyMinion(fixture('Micro Machine', [-24, 0, 24], 3), anchored), 'Micro Machine')
  assert.equal(identifyMinion(fixture('Annoy-o-Tron', [-12, 12], 6), anchored), null)
})
