import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { ModuleV2 } from './index.ts'

test('the design fixture uses v2 fields, ordered slots and stable rule identifiers', () => {
  const doc: ModuleV2 = JSON.parse(readFileSync(new URL('../../fixtures/modules/example.json', import.meta.url), 'utf8'))
  assert.equal(doc.version, 2)
  assert.equal(doc.recipe.reader.kind, 'visual')
  assert.deepEqual(doc.recipe.rules[0].all?.[0], { field: 'players', op: 'crossDownTo', value: 2 })
  assert.deepEqual(doc.examples[0].steps[2].expect, [doc.recipe.rules[0].id])
  assert.deepEqual(doc.examples[0].steps[2].rows?.warband, ['Elm', null, 'Oak'])
})
