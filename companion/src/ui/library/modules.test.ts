import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import type { HostView, Intent, ModulesView, RunView } from '../../contracts/index.ts'
import { before, copy, installed, run, update } from '../../../fixtures/modules/index.ts'
import { ModuleShelf } from './modules.ts'

function mount(t: TestContext) {
  const { window } = new JSDOM('<aside></aside><textarea>Personal draft</textarea>')
  const doc = window.document
  const root = doc.querySelector('aside')!
  const sent: Intent[] = []
  const shelf = ModuleShelf(root, intent => sent.push(intent))
  let revision = 0
  const draw = (modules: Partial<ModulesView> = {}, screen: HostView['screen'] = 'library', live?: HostView['live']) => {
    shelf.update({
      revision: ++revision, screen, history: 'empty', scene: null, scenes: [], writerId: null,
      character: { id: 'iris', name: 'Iris', role: '', opening: '' }, writers: [], voices: [],
      localOnly: true, voice: { mode: 'off' }, modules: { installed: [installed], ...modules }, live,
    })
  }
  const button = (text: string) => {
    const target = [...root.querySelectorAll('button')].find(b => b.textContent === text)
    assert.ok(target, text)
    return target
  }
  const input = (name: string) => {
    const target = root.querySelector<HTMLInputElement | HTMLSelectElement>('[data-focus="module-' + name + '"]')
    assert.ok(target, name)
    return target
  }
  const enter = (name: string, value: string) => {
    const item = input(name)
    item.value = value
    item.dispatchEvent(new window.Event(item.tagName === 'SELECT' ? 'change' : 'input'))
  }
  t.after(() => { shelf.dispose(); window.close() })
  return { doc, root, sent, draw, button, input, enter, shelf }
}

test('one importer, exact reviewed edition and one Install despite double click or detached controls', t => {
  const { root, button, sent, draw, doc } = mount(t)
  draw({ installed: [] })
  button('Import a file').click()
  assert.deepEqual(sent.pop(), { type: 'library', action: { type: 'import' } })
  draw({ review: { ...update, operation: 'install' } })
  assert.match(root.textContent!, /Unverified local copy/)
  assert.match(root.textContent!, /1.1.0/)
  assert.match(root.textContent!, /Reads turn/)
  assert.match(root.textContent!, /A close finish/)
  assert.equal(doc.activeElement?.textContent, update.title)
  const click = button('Install')
  click.click()
  click.click()
  draw({ installed: [copy] })
  click.click()
  assert.equal(doc.activeElement, button('Import a file'))
  assert.deepEqual(sent, [{ type: 'module', action: { type: 'install', reviewId: update.reviewId } }])
  assert.match(root.textContent!, /Installed · Off/)
  button('Try a replay').click()
  assert.deepEqual(sent.at(-1), { type: 'module', action: { type: 'replay', installationId: copy.installationId } })
})

test('installation focuses Start, which opens the connection choice, and replays remain available', t => {
  const { root, doc, button, sent, draw } = mount(t)
  draw({ installed: [], review: { ...installed, reviewId: 'first', operation: 'install' } })
  draw()
  assert.equal(root.querySelector('article button.primary'), button('Start'))
  assert.equal(doc.activeElement, button('Start'))
  assert.match(root.textContent!, /Codex, Claude Code, or Antigravity.*this PC/)
  assert.match(root.textContent!, /scripted examples/)
  button('Start').click()
  assert.deepEqual(sent.pop(), { type: 'module', action: { type: 'start', installationId: installed.installationId } })
  const setup: NonNullable<HostView['live']> = {
    title: installed.title, inputs: installed.access.inputs, builtInReader: true, waiting: false,
    window: { available: true, reason: '' }, models: [], hasReferences: false,
  }
  draw({}, 'library', setup)
  assert.equal(doc.activeElement, root.querySelector('[data-focus=module-connection]'))
  button('Use this PC').focus()
  draw({}, 'library', { ...setup, mode: 'local' })
  assert.equal(doc.activeElement, root.querySelector('[data-focus=module-connection]'))
  button('Analyze a screenshot').focus()
  draw({}, 'library', { ...setup, mode: 'local', message: 'Ready' })
  assert.equal(doc.activeElement, button('Analyze a screenshot'))
  draw({ installed: [{ ...installed, access: { ...installed.access, inputs: ['sample'] } }] })
  assert.equal(root.querySelector('article button.primary'), button('Try a replay'))
  assert.doesNotMatch(root.textContent!, /Codex|Start/)
})

test('permission review identifies the AI, its cost and local image handling before the technical fields', t => {
  const { root, doc, draw, button } = mount(t)
  const target = { kind: 'remote', id: 'codex' } as const
  const pending: RunView = {
    ...run, status: 'pending', input: 'image', source: 'Selected picture', snapshot: undefined,
    limits: 'No HeySimp credits.',
    routes: [
      { operation: 'facts', fields: ['turn', 'hp', 'context'], destination: target },
      { operation: 'questions', fields: ['question', 'goal'], destination: target },
      { operation: 'images', fields: ['pixels'], destination: { kind: 'device', id: 'This PC' } },
    ],
  }
  draw({ run: pending })
  assert.equal(doc.activeElement?.textContent, 'Review access')
  const panel = root.querySelector('.module-run')!
  assert.match(panel.querySelector('p')!.textContent!, /Codex.*observations.*questions.*goal.*Images stay on this PC/)
  assert.equal(panel.querySelector('small')!.textContent, pending.limits)
  assert.equal(panel.querySelector('details')!.open, false)
  assert.equal(panel.querySelector('summary')!.textContent, 'Data details')
  assert.match(panel.querySelector('details')!.textContent!, /facts → codex \(remote\) · turn, hp, context/)
  assert.equal(button('Analyze screenshot').disabled, false)
  assert.equal(root.querySelector('article'), null)
  panel.querySelector('summary')!.click()
  draw({ run: pending })
  assert.equal(root.querySelector('details')!.open, true)
  draw({ run: { ...pending, runId: 'local', routes: [{ operation: 'images', fields: ['pixels'],
    destination: { kind: 'device', id: 'This PC' } }] } })
  assert.match(root.textContent!, /Everything stays on this PC/)
  assert.doesNotMatch(root.textContent!, /Codex/)
  assert.equal(root.querySelector('details')!.open, false)
})

test('decline and unknown routes give no access, pending preserves goal and player mode', t => {
  const { root, button, sent, draw, enter, input } = mount(t)
  const pending = { ...run, status: 'pending' as const, snapshot: undefined }
  draw({ run: { ...pending, input: 'window', routes: [{
    operation: 'images', fields: ['frame'], destination: { kind: 'unknown', id: 'Unknown' },
  }] } })
  assert.match(root.textContent!, /unavailable/)
  assert.equal(button('Start watching').disabled, true)
  button('Decline').click()
  assert.deepEqual(sent.pop(), { type: 'module', action: { type: 'decline', runId: run.runId } })
  draw({ run: pending })
  enter('goal', 'Have fun')
  enter('mode', 'quiet')
  draw({ run: pending })
  assert.equal(input('goal').value, 'Have fun')
  assert.equal(input('mode').value, 'quiet')
  button('Start replay').click()
  assert.deepEqual(sent.pop(), { type: 'module', action: { type: 'allow', runId: run.runId, goal: 'Have fun', mode: 'quiet' } })
  draw({ run: { ...pending, input: 'connector', routes: [{ operation: 'capture', fields: ['connector'], destination: { kind: 'device', id: 'This PC' } }] } })
  button('Start connector').click()
  assert.deepEqual(sent.pop(), { type: 'module', action: { type: 'allow', runId: run.runId, goal: 'Have fun', mode: 'quiet' } })
})

test('question and slot correction stay pinned while a new observation arrives, preserving the chat draft', t => {
  const { button, sent, draw, doc, enter, input, root } = mount(t)
  const latest = { ...before, snapshotId: 'other', rows: { warband: ['Ash'] } }
  const evidence = { snapshotId: before.snapshotId, revision: before.revision, runId: run.runId }
  draw({ run: { ...run, snapshot: before, reason: 'Repeated frame' } })
  assert.match(root.textContent!, /2 · Unknown3 · Oak/)
  assert.match(root.textContent!, /Repeated frame/)
  button('Ask about this').click()
  draw({ run: { ...run, snapshot: before, panel: 'ask', pinned: before } })
  assert.equal(doc.activeElement, input('question'))
  enter('question', 'Why?')
  draw({ run: { ...run, panel: 'ask', pinned: before, snapshot: latest } })
  assert.equal(input('question').value, 'Why?')
  button('Send question').click()
  assert.deepEqual(sent.at(-1), { type: 'module', action: { type: 'ask', question: 'Why?', ...evidence } })
  draw({ run })
  assert.equal(doc.activeElement, button('Ask about this'))
  button('Correct').click()
  draw({ run: { ...run, panel: 'correct', pinned: before } })
  enter('target', '1')
  enter('value', 'Golden Elm')
  draw({ run: { ...run, panel: 'correct', pinned: before, snapshot: latest } }, 'chat')
  assert.match(root.textContent!, /Previous observation/)
  button('Save correction').click()
  assert.deepEqual(sent.at(-1), { type: 'module', action: { type: 'correct', row: 'warband', slot: 2, value: 'Golden Elm', ...evidence } })
  assert.equal(doc.querySelector('textarea')?.value, 'Personal draft')
})

test('Stop ends the active run even while an answer is pending', t => {
  const { draw, root, button, sent } = mount(t)
  draw({ run: { ...run, busy: true } })
  const stop = button('Stop')
  assert.equal(root.querySelector('[data-focus=module-stop]'), stop)
  stop.click()
  assert.deepEqual(sent.pop(), { type: 'module', action: { type: 'stop', runId: run.runId } })
  draw({ run: { ...run, status: 'stopped' } })
  stop.click()
  assert.deepEqual(sent, [])
})

test('a disconnected terminal cannot offer a retry that requires the old connection', t => {
  const { draw, button, root, sent } = mount(t)
  draw({ run: { ...run, status: 'unconfirmed', disconnected: true } })
  assert.match(root.textContent!, /Your AI agent disconnected.*Local access ended/)
  assert.doesNotMatch(root.textContent!, /Retry Stop/)
  button('Dismiss warning').click()
  assert.deepEqual(sent.pop(), { type: 'module', action: { type: 'dismissStop', runId: run.runId } })
})

test('mute and Stop stay available during work and an unconfirmed stop offers retry or explicit dismissal', t => {
  const { draw, button, root, sent, enter } = mount(t)
  draw({ run: { ...run, busy: true } }, 'chat')
  enter('mode', 'review')
  button('Unmute').click()
  button('Stop').click()
  draw({ run: { ...run, status: 'unconfirmed', caption: 'Late output' } }, 'chat')
  assert.match(root.textContent!, /Stop unconfirmed/)
  assert.doesNotMatch(root.textContent!, /Late output/)
  assert.equal(root.querySelectorAll('button').length, 2)
  button('Retry Stop').click()
  button('Dismiss warning').click()
  assert.deepEqual(sent.map(i => i.type === 'module' && i.action.type), ['mode', 'mute', 'stop', 'retry', 'dismissStop'])
})
