import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileModule, encodeModule } from '../packs/index.ts'
import {
  addDropExample, checkDraft, editCopy, exportDraft, newDraft, remixDraft, renameField, saveCandidate,
} from './index.ts'

const parent = compileModule(readFileSync('examples/match/battlegrounds.heymod')).document
test('both starting points and credited remixes have independent identities and no private state', () => {
  for (const kind of ['window', 'blank'] as const) {
    const draft = newDraft(kind, kind)
    assert.equal(checkDraft(draft.document).ready, true)
    assert.deepEqual(exportDraft(draft.document), encodeModule(draft.document))
  }
  const child = remixDraft(parent, 'digest', 'draft')
  assert.notEqual(child.document.moduleId, parent.moduleId)
  assert.equal(child.document.derivedFrom?.qualifiedId, parent.publisherId + '.' + parent.moduleId)
  assert.throws(() => remixDraft(child.document, 'd', 'new'), /not enabled/)
  assert.throws(() => saveCandidate(child, { ...child, document: { ...child.document, derivedFrom: undefined } }))
  assert.throws(() => saveCandidate(child, { ...child, revision: 3 }), /changed/)
  assert.throws(() => saveCandidate(child, { ...child, document: { ...child.document, marker: 'private' } }))
})

test('top four drop gets one reaction, explains mismatches and stays quiet on unknowns and repeats', () => {
  const draft = remixDraft(parent, 'digest', 'copy')
  const work = editCopy(draft.document)
  const rule = work.recipe.rules[0]
  rule.all = [{ field: 'players', op: 'crossDownTo', value: 4 }]
  rule.sampleLine = 'Top four!'
  addDropExample(work, 0, 0)
  const sample = work.examples.at(-1)!
  assert.deepEqual(sample.steps.map(step => step.facts.players), [5, 4, 4])
  sample.steps.push({ atMs: 3000, facts: { players: null }, expect: [] })
  const result = checkDraft(work)
  assert.equal(result.ready, false)
  assert.throws(() => exportDraft(work), /expected reaction/)
  assert.deepEqual(result.timeline.slice(-4).map(s => s.caption), [undefined, 'Top four!', undefined, undefined])
  for (const row of result.timeline) work.examples[row.example].steps[row.step].expect = row.matched
  const saved = saveCandidate(draft, { ...draft, document: work })
  assert.deepEqual(exportDraft(saved.document), encodeModule(work))
  assert.notEqual(parent.recipe.rules[0].sampleLine, rule.sampleLine)
})

test('renaming a field migrates conditions and examples and invalid values point to the offending step', () => {
  const work = editCopy(newDraft('window', 'new').document)
  renameField(work, 'step', 'stage')
  assert.equal(checkDraft(work).ready, true)
  assert.equal(work.recipe.rules[0].all[0].field, 'stage')
  assert.equal(work.examples[0].steps[1].facts.stage, 2)
  assert.throws(() => renameField(work, 'stage', 'constructor'))
  work.examples[0].steps[1].facts.stage = 101
  assert.equal(checkDraft(work).error?.path, 'examples[0].steps[1].facts.stage')
})
