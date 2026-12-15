import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lookupCard } from './cards.ts'
import { matchPortrait } from './portrait.ts'
import { identifySpell } from './spell.ts'
import spells from './spells.json' with { type: 'json' }
import type { StatSlot } from './stats.ts'

const slot: StatSlot = { x: 700, y: 305, attack: null, health: null }

// Synthetic color cells exercise the matcher without storing a screenshot.
function fixture(name: string, badge = true) {
  const width = 1460, height = 823
  const data = new Uint8Array(width * height * 4)
  const bytes = Buffer.from(spells.find(row => row[0] === name)![1], 'base64')
  const channel = (n: number) => 128 + ((n % 2 ? bytes[n >> 1] & 15 : bytes[n >> 1] >> 4) - 7) * 12
  for (let y = -76; y < 42; y++) {
    for (let x = -35; x < 35; x++) {
      const p = ((slot.y + y) * width + slot.x + x) * 4
      if (badge && y < -40) {
        data.set(Math.abs(x) < 3 ? [0, 169, 207] : [125, 28, 155], p)
      } else if (y >= -35) {
        const i = 3 + Math.round(x / 7.28)
        const j = 4 + Math.round((y - 1) / 7.28)
        if (i < 0 || i > 6 || j < 0 || j > 8) continue
        const k = (j * 7 + i) * 3
        data.set([channel(k + 2), channel(k + 1), channel(k)], p)
      }
    }
  }
  return { width, height, data }
}

test('spell references resolve only to spells and keep Timewarped art ties until a regular badge is seen', () => {
  for (const [name] of spells) assert.equal(lookupCard(name)?.kind, 'spell', name)
  const image = fixture('Recruit a Trainee')
  const raw = matchPortrait(image, slot.x, slot.y, [104], [[0, 1]], false, spells)
  assert.equal(raw.margin, 0)
  assert.equal(identifySpell(image, slot, 2), 'Recruit a Trainee')
  assert.equal(identifySpell(fixture('Recruit a Trainee', false), slot, 2), null)
})

test('a price needs a clear spell portrait, a tier badge and no minion stats', () => {
  const image = fixture('Pointy Arrow')
  assert.equal(identifySpell(image, slot, 1), 'Pointy Arrow')
  assert.equal(identifySpell(image, slot, undefined), null)
  assert.equal(identifySpell(image, { ...slot, attack: 0 }, 1), null)
  assert.equal(identifySpell(image, { ...slot, health: 1 }, 1), null)
  assert.equal(identifySpell(fixture("Defender's Rites"), slot, 3), "Defender's Rites")
  image.data.fill(110, (slot.y - 38) * image.width * 4)
  assert.equal(identifySpell(image, slot, 1), null)
})
