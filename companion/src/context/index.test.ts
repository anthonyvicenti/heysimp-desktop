import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixtureBudget, type BoundWriter, type FreshWriter, type Scene, type Writer } from '../contracts/index.ts'
import { buildContext, isPreviewCurrent, previewSwitch } from './index.ts'

const fresh: FreshWriter = {
  mode: 'fresh', id: 'device', budget: fixtureBudget,
  route: { capability: 'writer', destination: { id: 'local', kind: 'device' }, categories: ['text', 'character'] },
  async reply() { throw Error('Preview and build must not call a writer') },
}
const bound: BoundWriter = {
  mode: 'bound', id: 'story',
  route: { capability: 'writer', destination: { id: 'south', kind: 'remote' }, categories: ['text'] },
  async reply() { throw Error('Preview and build must not call a session') },
}
const signal = new AbortController().signal
const text = '{🌊}\n\n*waves*'
const input = { signal, text, turnId: 'current' }
const persona = { name: 'Iris', role: 'Keeper', opening: 'Hello', description: 'A painter', personality: 'Witty' }
const turns = [
  { user: 'First', assistant: '1' }, { user: 'Second', assistant: '2' }, { user: 'Third', assistant: '3' },
]
const empty: Scene = {
  id: 'harbor', title: 'Evening', revision: 8, generation: 2, writer: null, draft: 'later', exchanges: [],
  character: { ...persona, id: 'private', archived: false, portrait: 'private art' },
  pins: [{ id: 'a', text: 'Turquoise', approved: true }, { id: 'b', text: 'private', approved: false }],
}
const scene: Scene = {
  ...empty, writer: previewSwitch(empty, fresh).binding,
  exchanges: turns.map((pair, i) => ({
    ...pair, writerId: fresh.id, turnId: String(i), sequence: i + 1, speaker: 'Iris',
  })),
}

test('an existing story receives the exact new line and signal alone, with the gap shown separately', () => {
  const resume = { ...scene, exchanges: scene.exchanges.map((e, i) => i ? e : { ...e, writerId: bound.id }) }
  const preview = previewSwitch(resume, bound)
  assert.equal(preview.missed, 2)
  assert.deepEqual(preview.history, [])
  const result = buildContext({ ...input, scene: { ...resume, writer: preview.binding }, writer: bound })
  assert.ok(result.ok && result.mode === 'bound')
  assert.deepEqual(result.request, { text, signal })
  assert.deepEqual(result.categories, ['text'])
  assert.throws(() => previewSwitch(scene, bound, { kind: 'recap', text: 'separate' }), /invalid-transfer/)
})

test('fresh budget reserves output and keeps newest complete exchanges in chronological order', () => {
  const character = { ...persona, pins: ['Turquoise'] }
  const run = (capacity: number) => buildContext({
    ...input, scene, writer: { ...fresh, budget: { ...fixtureBudget, reserve: 12, limit: capacity + 12 } },
  })
  for (const [capacity, units, history] of [
    [268, 268, turns], [267, 235, turns.slice(1)], [235, 235, turns.slice(1)], [200, 169, []],
  ] as const) {
    const result = run(capacity)
    assert.ok(result.ok && result.mode === 'fresh')
    assert.deepEqual(result.request, { character, history, text, signal })
    assert.equal(result.units, units)
    assert.deepEqual(result.categories, history.length ? ['text', 'character', 'pins', 'history'] : ['text', 'character', 'pins'])
  }
  assert.deepEqual(run(168), { ok: false, reason: 'over-budget' })
})

test('the current line appears once and incomplete or unrelated turns never enter the request', () => {
  const result = buildContext({
    ...input, writer: fresh,
    scene: {
      ...scene, exchanges: [
        { ...scene.exchanges[1], assistant: '' },
        { ...scene.exchanges[0], writerId: 'another' },
        { ...scene.exchanges[2], user: text, turnId: input.turnId },
      ],
    },
  })
  assert.ok(result.ok && result.mode === 'fresh')
  assert.equal(result.request.text, text)
  assert.deepEqual(result.request.history, [])
})

test('switch defaults to no history, a chosen range or recap is explicit, and range excludes future pairs', () => {
  const other = { ...fresh, id: 'other' }
  const noTransfer = previewSwitch(scene, other)
  const selected = previewSwitch(scene, other, { kind: 'range', from: 2, to: 2 })
  const recap = previewSwitch(scene, other, { kind: 'recap', text: 'Reviewed' })
  assert.deepEqual(noTransfer.history, [])
  assert.deepEqual(selected.history, [turns[1]])
  assert.throws(() => previewSwitch(scene, other, { kind: 'range', from: 1, to: 4 }), /invalid-transfer/)
  for (const preview of [noTransfer, selected, recap]) {
    const result = buildContext({ ...input, writer: other, scene: { ...scene, writer: preview.binding } })
    assert.ok(result.ok && result.mode === 'fresh')
    assert.deepEqual(result.request.history, preview.history)
    assert.equal(result.request.character.recap, preview === recap ? 'Reviewed' : undefined)
    assert.deepEqual(result.categories, preview.categories)
  }
})

test('an edit or a destination change invalidates the preview, mismatched and unknown modes fail closed', () => {
  const preview = previewSwitch(scene, fresh)
  assert.ok(isPreviewCurrent(preview, scene, fresh))
  assert.ok(!isPreviewCurrent(preview, { ...scene, revision: 9 }, fresh))
  assert.ok(!isPreviewCurrent(preview, { ...scene, id: 'other' }, fresh))
  const moved: Writer = { ...fresh, route: { ...fresh.route, destination: { id: 'local', kind: 'remote' } } }
  const unknown = { ...fresh, mode: 'other' } as unknown as Writer
  for (const writer of [bound, moved, unknown]) {
    assert.ok(!isPreviewCurrent(preview, scene, writer))
    assert.deepEqual(buildContext({ ...input, scene, writer }), { ok: false, reason: 'invalid-binding' })
  }
  assert.throws(() => previewSwitch(scene, unknown), /invalid-binding/)
})
