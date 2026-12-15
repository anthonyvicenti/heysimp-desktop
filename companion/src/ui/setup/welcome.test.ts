import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import type { Choice, HostAction, HostView, LocalOffer, LocalSetup, Scene } from '../../contracts/index.ts'
import { SetupView } from './index.ts'

const scene: Scene = {
  id: 'room', title: 'The lantern room', revision: 1, generation: 1, draft: '', exchanges: [], pins: [], writer: null,
  character: { id: 'iris', name: 'Iris', role: 'Keeper', opening: 'I left the lantern on. Did you bring the paint?' },
}
const setup: LocalOffer = {
  offerId: 'fixture', name: 'Fixture', source: 'Test publisher', location: 'App files',
  storageBytes: 864, downloadBytes: 245, note: 'Test only',
}
function model(id: string): Choice {
  return {
    id, label: 'Ollama · ' + id, kind: 'device',
    availability: { status: 'ready', destination: { id, kind: 'device' }, reason: 'Test', offline: true },
  }
}

function mount(t: TestContext) {
  const { window } = new JSDOM('<main></main>')
  const doc = window.document
  const root = doc.querySelector('main')!
  const actions: HostAction[] = []
  const ui = SetupView(root, action => actions.push(action))
  let revision = 0
  function show(local: LocalSetup = { state: 'idle' }, overrides: Partial<HostView> = {}) {
    ui.update({
      entry: 'welcome', screen: 'setup', revision: ++revision, local, history: 'empty', character: scene.character,
      scene, scenes: [], writers: [], voices: [], voice: { mode: 'off' }, writerId: null, localOnly: true, ...overrides,
    })
  }
  function find(label: string) {
    const button = [...root.querySelectorAll('button')].find(item => item.textContent === label)
    assert.ok(button, label)
    return button
  }
  t.after(() => { ui.dispose(); window.close() })
  return { show, find, doc, root, actions }
}

test('welcome leads with Iris and a single deliberate local check, never a blank resume', t => {
  const { show, doc, root, find, actions } = mount(t)
  show()
  assert.equal(root.querySelector('h1')?.textContent, 'Meet Iris')
  assert.ok(root.querySelector('svg[aria-label="Iris by the lighthouse"]'))
  assert.ok(root.querySelector('blockquote')?.textContent.includes(scene.character.opening))
  assert.equal(root.querySelector('summary')?.textContent, 'Settings')
  assert.ok(!root.querySelector('details')?.open)
  assert.ok(!root.textContent.includes('Resume'))
  const chat = find('Chat on this PC')
  assert.equal(doc.activeElement, chat)
  assert.equal(root.querySelector('button.primary'), chat)
  assert.match(chat.parentElement!.textContent, /Ollama.*trusted.*cloud features off/)
  assert.equal(actions.length, 0)
  chat.click()
  chat.click()
  show({ state: 'checking' })
  assert.match(doc.activeElement!.textContent, /Checking Ollama/)
  chat.click()
  find('Cancel check').click()
  assert.deepEqual(actions.map(item => item.type), ['checkText', 'stop'])
})

test('the unsaved preview is directly available after a check and the app can return to welcome', t => {
  const { show, root, find, actions, doc } = mount(t)
  for (const reason of ['Ollama has no models.', 'The service did not answer.']) {
    show({ state: 'missing', reason, remedy: 'Open the service.' })
    assert.match(root.textContent, /Open the service/)
    assert.equal(doc.activeElement!.textContent, reason)
    assert.equal(root.querySelector('button.primary'), find('Check again'))
    assert.match(find('Try a sample').parentElement!.textContent, /Scripted preview · Never saved/)
    find('Try a sample').click()
    show()
    assert.equal(doc.activeElement, find('Chat on this PC'))
    find('Chat on this PC').click()
  }
  assert.deepEqual(actions.map(item => item.type), ['sample', 'checkText', 'sample', 'checkText'])
})

test('settings exposes advanced routes, preserves focus and returns to a meaningful draft', t => {
  const { show, doc, root, find, actions } = mount(t)
  show()
  root.querySelector('summary')!.click()
  assert.ok(root.querySelector('details')!.open)
  assert.ok(root.textContent.includes('Use my story'))
  assert.ok(find('Import a setup'))
  const check = find('Check this PC')
  check.focus()
  check.click()
  show()
  assert.equal(doc.activeElement, find('Check this PC'))
  assert.ok(root.querySelector('details')!.open)
  show({ state: 'idle' }, { entry: 'advanced', scene: { ...scene, draft: 'Unsent' } })
  find('Resume').click()
  assert.deepEqual(actions.map(item => item.type), ['checkDevices', 'navigate'])
})

test('only offered local models are choices, picking one never sends a line', t => {
  const { show, root, find, actions } = mount(t)
  const remote = { ...model('out'), kind: 'hosted' as const }
  const writers = [model('one'), model('other'), model('two'), remote]
  show({ state: 'choose', choiceIds: ['one', 'two', 'out'] }, { writers })
  assert.equal(root.querySelectorAll('.welcome-choices button').length, 2)
  find('Use Ollama · two').click()
  show({ state: 'ready', choiceId: 'two', offerId: 'once', sharing: 'Character and message on this PC.' }, { writers })
  assert.match(root.querySelector('.welcome')!.textContent, /Ollama · two.*Character and message/)
  assert.equal(actions.length, 1)
  assert.equal(actions[0].type, 'selectWriter')
  assert.equal(actions[0].choiceId, 'two')
})

test('setup discloses exact sizes before approval, and cancellation only identifies the current operation', t => {
  const { show, root, find, actions } = mount(t)
  show({ state: 'missing', reason: 'No models.', remedy: 'Choose a model.', setup })
  assert.ok(!root.textContent.includes('Set up on this PC'))
  find('Review setup').click()
  show({ state: 'consent', setup })
  const intro = root.querySelector('.welcome')!
  assert.match(intro.textContent, /Test publisher.*245 bytes.*864 bytes.*App files/)
  find('Set up on this PC').click()
  show({ state: 'installing', operationId: 'one', progress: 'Verifying' })
  assert.match(root.querySelector('.welcome')!.textContent, /Verifying/)
  assert.ok(find('Try a sample'))
  find('Cancel setup').click()
  assert.deepEqual(actions.map(({ id, revision, ...intent }) => intent), [
    { type: 'reviewSetup', offerId: 'fixture' }, { type: 'approveSetup', offerId: 'fixture' },
    { type: 'cancelSetup', operationId: 'one' },
  ])
})
