import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import type { NativeImage } from 'electron'
import type { Rows } from '../contracts/modules.ts'
import { compileModule } from '../packs/module.ts'
import { parseReading, ollamaVision } from '../vision/index.ts'
import { supportsBoard } from './analysis.ts'
import { boardPrompt, combineReading, inspectBoard } from './vision.ts'
import { readBoard } from './reader.ts'
import { matchPortrait } from './portrait.ts'

const plan = compileModule(readFileSync('examples/match/battlegrounds.heymod'))
const spec = plan.document.recipe.reader
const source = { runId: 'r', sourceId: 's', generation: 1, sequence: 1, atMs: 10 }
function read(rows: object, facts: Record<string, string | number> = { phase: 'recruit' }) {
  const confidence = Object.fromEntries(Object.keys(facts).map(k => [k, 1]))
  return parseReading(source, spec, JSON.stringify({ rows, facts, confidence }), undefined, true)
}

test('only the matching visual recipe gets the host reader', () => {
  assert.equal(supportsBoard(plan), true)
  assert.equal(supportsBoard({ ...plan, qualifiedId: 'other.battlegrounds' }), false)
  assert.equal(supportsBoard({ ...plan, access: { ...plan.access, rows: ['warband'] } }), false)
})

test('an optional model cannot start, replace or clear the local Recruit clock', () => {
  const result = read({}, { phase: 'recruit', secondsLeft: 2 })
  assert.equal(combineReading(source, result)?.facts.secondsLeft, undefined)
  for (const secondsLeft of [0, 38]) {
    const local = { ...source, facts: { phase: 'recruit', secondsLeft } }
    assert.equal(combineReading(source, result, local)?.facts.secondsLeft, secondsLeft)
  }
})

test('an empty model row cannot turn an obscured combat into a win or loss', () => {
  const facts = { phase: 'combat' }
  const model = read({ warband: [], opponent: [] }, facts)
  const cases: Rows[] = [{ warband: ['Glim Guardian 24/6'] }, { opponent: ['Glim Guardian 24/6'] }]
  for (const rows of cases)
    assert.deepEqual(combineReading(source, model, { ...source, facts, rows })?.rows, rows)
  const correction = { warband: ['Glim Guardian 24/6'], opponent: [] }
  assert.deepEqual(combineReading(source, model, { ...source, facts, rows: correction })?.rows, correction)
})

test('a confirmed empty tray is visible during Discover only with approved hand access for this phase', () => {
  const width = 1460, height = 823
  const image = { width, height, data: new Uint8Array(width * height * 4) }
  for (const x of [435, 730, 1025]) {
    for (const dx of [-107, 107]) {
      for (let y = 260; y < 500; ++y) image.data[(y * width + x + dx) * 4 + 1] = 230
    }
  }
  for (let y = 764; y < 814; ++y) {
    const level = 19 + Math.floor((y - 764) / 2)
    image.data.fill(level, 4 * (width * y + 570), 4 * (width * y + 830))
  }
  const older = spec.rows!.map(row => row.id === 'hand' ? { ...row, when: 'recruit' } : row)
  const noHand = spec.rows!.filter(row => row.id !== 'hand')
  assert.deepEqual(readBoard(source, image, spec)?.rows?.hand, [])
  for (const rows of [older, noHand]) {
    const result = readBoard(source, image, { ...spec, rows })
    assert.equal(result?.facts.phase, 'choice')
    assert.equal(result?.rows?.hand, undefined)
  }
})

test('optional vision fills only aligned unknowns and cannot replace locally observed digits or tags', () => {
  const local = { ...source, facts: { phase: 'recruit', hp: 23 }, rows: {
    warband: ['Golden ? 3/2 [taunt]', '? 4/1', 'Bonker 4/5', null],
  } }
  const slots = [
    { name: 'Sewer Rat', center: .1, confidence: .99, attack: 3, health: 2 },
    { name: 'Bonker', center: .2, confidence: .97, attack: 6, health: 1 },
    { name: 'Sewer Rat', center: .3, confidence: 1, attack: 3, health: 2 },
    { name: 'Doubtful', center: .4, confidence: .83, attack: 2, health: 4 },
  ]
  const extra = read({ warband: slots }, { phase: 'recruit', hp: 2, strength: 'strong' })
  const merged = combineReading(source, extra, local)!
  assert.deepEqual(merged.rows?.warband, ['Golden Sewer Rat 3/2 [taunt]', '? 4/1', 'Bonker 4/5', '? 2/4'])
  assert.equal(merged.facts.hp, 23)
  assert.equal(merged.facts.strength, null)
  assert.equal(combineReading(source, read({ warband: slots.slice(1) }), local)?.rows?.warband, local.rows.warband)
  assert.equal(combineReading(source, read({}, { phase: 'combat' }), local), local)
})

test('confidence, invalid lobby claims and untrusted model labels cannot turn into numbers or badges', () => {
  const rows = {
    warband: [{ name: 'Unseen 900/400 [taunt]', center: .5, confidence: 1 },
      { name: 'Wrong', center: .7, confidence: .5, attack: 8, health: 9 }],
    lobby: [{ name: '4', center: .1, confidence: .98 }, { name: '8', center: .2, confidence: .99 }],
  }
  const result = combineReading(source, read(rows, { phase: 'recruit', players: 3 }))!
  assert.deepEqual(result.rows?.warband, [null, null])
  assert.deepEqual(result.rows?.lobby, ['4', null])
  assert.equal(combineReading(source, read(rows, { phase: 'recruit', players: 2 }))?.rows?.lobby, undefined)
  assert.throws(() => parseReading(source, spec, JSON.stringify({
    facts: { phase: 'recruit', gold: 9 }, confidence: { phase: 1 }, rows: {},
  }), undefined, true))
})

test('an optional reader cannot change a local rival tier, invent a combat lobby or reveal a combat hand', () => {
  const lobby = [{ center: .2, name: '4', confidence: .98 }, { center: .6, name: '5', confidence: .98 }]
  const local = { ...source, facts: { phase: 'recruit', players: 3 }, rows: { lobby: ['2', null] } }
  assert.deepEqual(combineReading(source, read({ lobby }), local)?.rows?.lobby, ['2', '5'])
  const combat = read({ lobby, hand: [{ center: .3, name: 'Bonker', confidence: .98 }] }, { phase: 'combat' })
  assert.deepEqual(combineReading(source, combat)?.rows, {})
})

test('a blank frame never becomes a minion, highlights or a combat', () => {
  const blank = { width: 960, height: 540, data: Buffer.alloc(960 * 540 * 4, 220) }
  assert.equal(readBoard(source, blank), undefined)
  assert.equal(matchPortrait(blank, 440, 240, [86], [[0, 0]]).score, 0)
  assert.equal(readBoard(source, { ...blank, height: 800 }), undefined)
})

test('the optional sparse reader receives only approved pixels and returns actual model slots', async () => {
  const pixels = Buffer.alloc(64, 119)
  const jpeg = Buffer.from('test-only')
  const picture = {
    getSize: () => ({ width: 4, height: 4 }), crop: () => picture, isEmpty: () => false,
    toBitmap: () => pixels, toJPEG: () => jpeg,
  } as unknown as NativeImage
  let calls = 0
  const reader = ollamaVision({ source, allowed: () => true, model: 'vision', fastPrompt: boardPrompt,
    transport: async request => {
      calls++
      const body = JSON.parse(String(request.body))
      assert.equal(body.think, false)
      assert.deepEqual(body.format.properties.facts.required, ['phase'])
      assert.equal(body.format.properties.facts.properties.strength, undefined)
      assert.equal(body.format.properties.facts.properties.secondsLeft, undefined)
      assert.equal(body.messages[0].images.length, 1)
      const content = JSON.stringify({ facts: { phase: 'choice' }, confidence: { phase: .99 },
        rows: { choices: [{ center: .5, confidence: .95, name: 'Sewer Rat', attack: 3, health: 2 }] } })
      return { status: 200, bytes: Buffer.from(JSON.stringify({ done: true, message: { role: 'assistant', content } })) }
    } })
  const abort = new AbortController()
  const candidate = await inspectBoard(source, picture, spec, abort.signal, reader)
  assert.deepEqual(candidate?.rows?.choices, ['Sewer Rat 3/2'])
  assert.ok(jpeg.every(b => !b) && pixels.every(b => !b))
  abort.abort()
  await assert.rejects(inspectBoard(source, picture, spec, abort.signal, reader))
  assert.equal(calls, 1)
})
