import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { forbidden, setup } from '../../fixtures/index.ts'
import {
  PackError, compareEditions, compileModule, encodeModule, moduleCompatibility, moduleDiagnostic, moduleSchema,
  packByteLimit, parseDocument, parsePack,
} from './index.ts'

const bytes = readFileSync(new URL('../../fixtures/modules/example.json', import.meta.url))
const plan = compileModule(bytes)
const doc = plan.document
const recipe = doc.recipe
const reader = recipe.reader
const rule = recipe.rules[0]
const step = doc.examples[0].steps[0]

function fails(input: unknown, field: string) {
  assert.throws(() => compileModule(input), (error: unknown) => {
    assert.ok(error instanceof PackError)
    const diagnostic = moduleDiagnostic(error)
    assert.equal(diagnostic.path, field)
    assert.ok(diagnostic.remedy.length > 0)
    return true
  })
}

test('dispatch preserves v1 and v2 boundaries and derives capabilities without invoking external services', t => {
  const guard = forbidden()
  t.mock.method(globalThis, 'fetch', () => guard.hit('remoteCalls'))
  t.mock.method(globalThis, 'setInterval', () => guard.hit('discoveryTimers'))
  assert.deepEqual(parseDocument(setup), setup)
  assert.deepEqual(parseDocument(bytes), doc)
  assert.throws(() => parsePack(bytes), /version/)
  assert.equal(plan.qualifiedId, 'example.studio.battlegrounds')
  assert.deepEqual(plan.access.rows, ['shop', 'warband', 'hand', 'opponent'])
  assert.deepEqual(moduleCompatibility(plan), { compatible: true, usable: ['sample'], missing: ['image', 'window'] })
  assert.deepEqual(guard.counts, { remoteCalls: 0, discoveryTimers: 0, microphoneStarts: 0, plays: 0 })
})

test('encoding detaches and freezes nested objects, sorts keys and preserves unknown slots and repeats', () => {
  assert.ok(Object.isFrozen(doc.examples[0].steps[0].rows?.warband))
  assert.ok(Object.isFrozen(moduleSchema))
  const source = { ...doc, examples: [{ name: 'Duplicate', steps: [{ ...step, rows: { warband: ['Oak', null, 'Oak'] } }] }] }
  const encoded = encodeModule(source)
  assert.deepEqual(encodeModule(Object.fromEntries(Object.entries(source).reverse())), encoded)
  assert.deepEqual(encodeModule(encoded), encoded)
  source.examples[0].steps[0].rows.warband[1] = 'Changed'
  assert.deepEqual(compileModule(encoded).document.examples[0].steps[0].rows?.warband, ['Oak', null, 'Oak'])
})

test('exact byte ceiling, duplicate keys, encoding, hooks, markup, addresses and accessors fail closed', () => {
  const padded = Buffer.alloc(packByteLimit, ' ')
  bytes.copy(padded)
  assert.equal(compileModule(padded).qualifiedId, plan.qualifiedId)
  fails(Buffer.concat([padded, Buffer.from(' ')]), '$')
  fails(Uint8Array.of(0xff), '$')
  fails(bytes.toString().replace('"hp": 5', '"h\\u0070": 9,"hp": 5'), 'hp')
  fails({ ...doc, get title(): never { throw Error('unexpected getter') } }, 'title')
  fails({ ...doc, recipe: { ...recipe, onStart: 'shell' } }, 'recipe.onStart')
  for (const title of ['<script>', 'https://invalid', '../asset', 'file:setup', 'x'.repeat(81)]) fails({ ...doc, title }, 'title')
  fails({ ...doc, version: 4, get recipe(): never { throw Error('unexpected getter') } }, 'version')
  fails({ ...doc, hostVersions: [3] }, 'hostVersions[0]')
  fails({ ...doc, moduleId: 'other.name' }, 'moduleId')
  fails({ ...doc, derivedFrom: { qualifiedId: plan.qualifiedId, edition: '1.0.0', credit: 'A' } }, 'derivedFrom.qualifiedId')
})

test('strict three-part editions compare as integers without losing precision', () => {
  assert.equal(compareEditions('1.10.0', '1.9.9'), 1)
  assert.equal(compareEditions('9007199254740992.1.0', '9007199254740993.0.0'), -1)
  for (const edition of ['0.1', '1.01.0', '1.0.1-alpha', '1.2.3.4']) fails({ ...doc, edition }, 'edition')
})

test('reader, references, rule fields and values must match the host schema', () => {
  const withReader = (change: object) => ({ ...doc, recipe: { ...recipe, reader: { ...reader, ...change } } })
  const withRule = (change: object) => ({ ...doc, recipe: { ...recipe, rules: [{ ...rule, ...change }] } })
  fails(withReader({ version: 2 }), 'recipe.reader.version')
  fails(withReader({ inputs: ['sample', 'connector'] }), 'recipe.reader.inputs')
  fails(withReader({ fields: { players: { type: 'integer', min: 8, max: 1 } } }), 'recipe.reader.fields.players')
  fails(withReader({ rows: [{ id: 'items', hint: 'upper', when: 'other' }] }), 'recipe.reader.rows[0].when')
  fails({ ...doc, recipe: { ...recipe, references: ['unknown'] } }, 'recipe.references[0]')
  fails(withRule({ ttlMs: 30001 }), 'recipe.rules[0].ttlMs')
  fails(withRule({ all: [{ field: 'players', op: 'eq', value: 'one' }] }), 'recipe.rules[0].all[0].value')
  fails(withRule({ all: [{ field: 'outside', op: 'changed' }] }), 'recipe.rules[0].all[0].field')
  fails({ ...doc, recipe: { ...recipe, rules: [rule, rule] } }, 'recipe.rules[1].id')
})

test('check every sample against available fields, phase, slots, rule identities and total steps', () => {
  const sample = (...steps: unknown[]) => ({ ...doc, examples: [{ name: 'Test', steps }] })
  fails(sample({ ...step, facts: { phase: 'combat' } }), 'examples[0].steps[0].rows.warband')
  fails(sample({ ...step, rows: { warband: Array(17).fill(null) } }), 'examples[0].steps[0].rows.warband')
  fails(sample({ ...step, expect: ['unknown'] }), 'examples[0].steps[0].expect[0]')
  fails(sample({ ...step, facts: { players: 9 } }), 'examples[0].steps[0].facts.players')
  fails(sample(step, step), 'examples[0].steps[1].atMs')
  const many = sample(...Array.from({ length: 256 }, (_, atMs) => ({ ...step, atMs })))
  assert.ok(compileModule(many))
  fails({ ...many, examples: [...many.examples, ...doc.examples] }, 'examples[1].steps')
})

test('plain-text allows normal prose colons while blocking URI schemes with offending token details', () => {
  const ok = compileModule({
    ...doc,
    title: 'Coach for your profile: tips',
    summary: 'Reads live game data: health, mana, gold and objectives cleanly.',
  })
  assert.equal(ok.document.title, 'Coach for your profile: tips')
  for (const bad of ['data:text/html,hi', 'javascript:alert(1)', 'file:setup', 'file:///etc/passwd']) {
    assert.throws(() => compileModule({ ...doc, summary: bad }), (error: unknown) => {
      assert.ok(error instanceof PackError)
      assert.match(error.message, /disallowed token/i)
      return true
    })
  }
})

test('generic namespaced references, connector settings, sessionMinutes, minAppVersion, and extended rule operators validate cleanly', () => {
  const extended = compileModule({
    ...doc,
    minAppVersion: '0.5.25',
    recipe: {
      ...recipe,
      references: ['league.items', 'studio.guide'],
      sessionMinutes: 120,
      reader: {
        ...reader,
        inputs: ['sample', 'image', 'window', 'connector'],
        settings: [
          { id: 'autoConfigure', type: 'boolean', label: 'Enable game logs', default: false },
          { id: 'region', type: 'choice', label: 'Region', values: ['na', 'eu'], default: 'na' },
        ],
      },
      rules: [
        {
          id: 'low-hp',
          all: [{ field: 'hp', op: 'crossBelow', value: 30 }],
          any: [
            { field: 'armor', op: 'lte', value: 5 },
            { field: 'players', op: 'neq', value: 8 },
          ],
          frequency: 'perOccurrence',
          cooldownMs: 5000,
          ttlMs: 4000,
          sampleLine: 'Watch your health!',
        },
      ],
    },
    examples: [{
      name: 'Drop below threshold',
      steps: [
        { atMs: 0, facts: { phase: 'recruit', players: 6, hp: 45, armor: 0 }, expect: [] },
        { atMs: 1000, facts: { phase: 'recruit', players: 6, hp: 22, armor: 0 }, expect: ['low-hp'] },
      ],
    }],
  })
  assert.equal(extended.document.recipe.sessionMinutes, 120)
  assert.deepEqual(extended.access.references, ['league.items', 'studio.guide'])
  assert.equal(extended.document.recipe.reader.settings?.length, 2)

  // Unsupported future minAppVersion fails cleanly with 'unsupported' diagnostic code.
  assert.throws(() => compileModule({ ...doc, minAppVersion: '99.0.0' }), (error: unknown) => {
    assert.ok(error instanceof PackError)
    assert.equal(moduleDiagnostic(error).code, 'unsupported')
    return true
  })

  // Rule with neither all nor any fails; settings without connector input fails.
  fails({ ...doc, recipe: { ...recipe, rules: [{ id: 'empty', frequency: 'oncePerRun', ttlMs: 3000, sampleLine: 'Hi' }] } }, 'recipe.rules[0]')
  fails({
    ...doc,
    recipe: { ...recipe, reader: { ...reader, settings: [{ id: 'flag', type: 'boolean', label: 'Flag' }] } },
  }, 'recipe.reader.settings')
})
