import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import type { ModuleDraft } from '../../contracts/index.ts'
import { compileModule, encodeModule } from '../../packs/index.ts'
import { exportDraft, remixDraft, saveCandidate } from '../../studio/index.ts'
import { Studio } from './index.ts'

function mount(t: TestContext) {
  const { window } = new JSDOM('<main></main>')
  const doc = window.document
  const root = doc.querySelector('main')!
  const pending: ModuleDraft[] = []
  const commands: string[] = []
  let current = { ...remixDraft(compileModule(readFileSync('examples/match/match.heymod')).document,
    'digest', 'fresh'), revision: 1 }
  const studio = Studio(root, { save(draft) { pending.push(draft) },
    command(kind, draft) { assert.deepEqual(draft, current); commands.push(kind) } })
  studio.update(current)
  function acknowledge() {
    const first = pending.shift()
    assert.ok(first)
    current = { ...saveCandidate(current, first), revision: current.revision + 1 }
    studio.update(current)
  }
  function button(name: string, index = 0) {
    const item = [...root.querySelectorAll('button')].filter(b => b.textContent === name)[index]
    assert.ok(item, name)
    return item
  }
  function input(path: string) {
    const target = [...root.querySelectorAll<HTMLInputElement>('[data-focus]')].find(item => item.dataset.focus === path)
    assert.ok(target, path)
    return target
  }
  function type(path: string, text: string, event = 'input') {
    const target = input(path)
    target.focus()
    target.value = text
    target.dispatchEvent(new window.Event(event))
  }
  t.after(() => { studio.dispose(); window.close() })
  return { root, doc, studio, input, type, button, acknowledge, pending, commands, current: () => current }
}

test('edit the threshold and caption, test a new drop, accept the new outcomes and export only public fields', t => {
  const { root, button, type, acknowledge, commands, current } = mount(t)
  button('Observations').click()
  type('notes', 'private calibration marker')
  button('Rules').click()
  type('recipe.rules[0].all[0].value', '4')
  button('Remove condition', 1).click()
  type('recipe.rules[0].sampleLine', 'Top four!')
  button('Add a test drop').click()
  assert.match(root.textContent!, /players drops to 4/)
  button('Try a replay').click()
  assert.match(root.textContent!, /Top four!/)
  assert.match(root.textContent!, /Same reading/)
  assert.equal(button('Export file').disabled, true)
  button('Use observed outcomes').click()
  assert.equal(button('Export file').disabled, false)
  button('Export file').click()
  assert.deepEqual(commands, [])
  acknowledge()
  assert.deepEqual(commands, ['export'])
  assert.deepEqual(exportDraft(current().document), encodeModule(current().document))
  assert.doesNotMatch(new TextDecoder().decode(exportDraft(current().document)), /private calibration marker/)
})

test('an in-flight save preserves later typing, cursor and the next save revision', t => {
  const { pending, acknowledge, current, input, type, button, doc } = mount(t)
  type('title', 'First')
  button('Save privately').click()
  type('title', 'First and second')
  input('title').setSelectionRange(3, 7)
  button('Save privately').click()
  assert.equal(pending.length, 1)
  acknowledge()
  assert.equal(current().document.title, 'First')
  assert.equal(input('title').value, 'First and second')
  assert.equal(input('title'), doc.activeElement)
  assert.equal(input('title').selectionStart, 3)
  assert.equal(pending[0].revision, 2)
  acknowledge()
  assert.equal(current().document.title, 'First and second')
  assert.equal(current().revision, 3)
})

test('an invalid value cannot overwrite the saved draft, and the repair link finds the exact control', t => {
  const { button, doc, input, type, pending, current, commands } = mount(t)
  button('Rules').click()
  type('recipe.rules[0].all[0].value', '999')
  button('Save privately').click()
  button('Examples').click()
  button('Fix in Rules').click()
  assert.equal(doc.activeElement, input('recipe.rules[0].all[0].value'))
  assert.equal(pending.length, 0)
  assert.equal(current().revision, 1)
  button('Export file').click()
  assert.deepEqual(commands, [])
  button('Discard unsaved changes').click()
  assert.equal(input('recipe.rules[0].all[0].value').value, '2')
})

test('opening Rules on a valid any-only rule preserves validity and keeps Export enabled without edits', t => {
  const { window } = new JSDOM('<main></main>')
  const doc = window.document
  const root = doc.querySelector('main')!
  const base = compileModule(readFileSync('examples/match/match.heymod')).document
  const anyDoc = compileModule({
    ...base,
    recipe: {
      ...base.recipe,
      rules: [{
        id: 'urgent-phase',
        any: [
          { field: 'phase', op: 'eq', value: 'choice' },
          { field: 'hp', op: 'lt', value: 10 },
        ],
        frequency: 'oncePerRun',
        ttlMs: 5000,
        sampleLine: 'Big moment!',
      }],
    },
    examples: [{
      name: 'Any match',
      steps: [
        { atMs: 0, facts: { phase: 'prep', players: 4, hp: 20, armor: 0 }, expect: [] },
        { atMs: 1000, facts: { phase: 'prep', players: 4, hp: 5, armor: 0 }, expect: ['urgent-phase'] },
      ],
    }],
  }).document
  const current = { ...remixDraft(anyDoc, 'digest', 'any-only'), revision: 1 }
  const studio = Studio(root, { save() {}, command() {} })
  t.after(() => { studio.dispose(); window.close() })
  studio.update(current)
  const button = (name: string) => [...root.querySelectorAll('button')].find(b => b.textContent === name)!
  assert.equal(button('Export file').disabled, false)
  button('Rules').click()
  assert.equal(button('Export file').disabled, false)
  button('Try a replay').click()
  assert.equal(button('Export file').disabled, false)
  assert.match(root.textContent!, /All 2 steps match/)
})
