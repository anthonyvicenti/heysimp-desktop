import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import type { HostAction, HostView, Intent } from '../../contracts/index.ts'
import { ChatView } from '../chat/index.ts'
import { SetupView } from '../setup/index.ts'
import { LibraryView } from '../library/index.ts'
import { CharacterView } from '../characters/index.ts'
import { ConversationNavigation } from './index.ts'

const character = { id: 'iris', name: 'Iris', role: 'Keeper', opening: 'Did you bring the paint?' }
const other = { ...character, id: 'guest', name: 'Mira' }
const scene = {
  id: 'first', title: 'Harbor', character, draft: 'Original draft', pins: [], generation: 0,
  revision: 1, writer: null, exchanges: [],
}
const initial: HostView = {
  revision: 1, screen: 'chat', scene, history: 'empty', character, entry: 'returning',
  characters: [character, other], scenes: [
    { id: scene.id, characterId: character.id, title: scene.title },
    { id: 'second', characterId: other.id, title: 'Beach' },
  ],
  writers: [], writerId: null, localOnly: true, voices: [], voice: { mode: 'off' },
}

function rig(t: TestContext) {
  const { window } = new JSDOM('<header><nav></nav></header><main></main>')
  const doc = window.document
  const main = doc.querySelector('main')!
  const nav = doc.querySelector('nav')!
  const phone = doc.createElement('button')
  phone.textContent = 'Connect phone'
  let calls = 0
  phone.onclick = () => { calls++ }
  let current: HostView
  const intents: Intent[] = []
  let page: ReturnType<typeof SetupView> | undefined
  function act(action: Intent | HostAction) { intents.push(action) }
  const controller = ConversationNavigation(nav, main, { act, backup: () => { calls++ }, phone })
  function draw(patch: Partial<HostView> = {}) {
    const view = { ...initial, ...patch, revision: (current?.revision ?? 0) + 1 }
    controller.beforeUpdate(view)
    if (!page || current.screen !== view.screen) {
      page?.dispose()
      page = view.screen === 'chat' ? ChatView(main, act) : view.screen === 'setup' ? SetupView(main, act)
        : view.screen === 'character' ? CharacterView(main, act)
        : LibraryView(main, action => act({ type: 'library', action }))
    }
    current = view
    page.update(view)
    controller.update(view)
  }
  function control(label: string) {
    const item = [...doc.querySelectorAll<HTMLElement>('summary,button')]
      .find(node => node.textContent === label && !node.hidden && !node.closest('[hidden]'))
    assert.ok(item, label)
    for (const ancestor of doc.querySelectorAll('details:not([open])')) {
      if (ancestor.contains(item)) assert.equal(ancestor.firstElementChild, item)
    }
    return item
  }
  function click(...labels: string[]) {
    for (const label of labels) {
      const target = control(label)
      target.focus()
      target.click()
    }
  }
  draw()
  t.after(() => { controller.dispose(); page?.dispose(); window.close() })
  return { doc, window, main, nav, draw, intents, calls: () => calls, control, click }
}

test('the menu survives updates, closes on Escape, and Settings reaches each advanced group', t => {
  const { doc, window, draw, intents, control, click, calls } = rig(t)
  click('Menu', 'Settings')
  draw()
  control('Voice').focus()
  draw()
  assert.equal(doc.activeElement, control('Voice'))
  const escape = () => doc.activeElement?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  escape()
  assert.equal(doc.activeElement, control('Settings'))
  escape()
  assert.equal(doc.activeElement, control('Menu'))
  for (const [name, focus] of [['Setup', 'Run on this PC'], ['Stories', 'Use my story'],
    ['Voice', 'Sound'], ['Privacy', 'Your next line']]) {
    click('Menu', 'Settings', name)
    assert.deepEqual(intents.at(-1), { type: 'navigate', screen: 'setup' })
    draw({ screen: 'setup', entry: 'advanced' })
    assert.ok(doc.activeElement?.textContent?.includes(focus))
    if (name === 'Stories') assert.ok(doc.activeElement?.closest('details')?.open)
    click('Conversation')
    assert.deepEqual(intents.at(-1), { type: 'navigate', screen: 'chat' })
    draw()
    assert.equal(doc.activeElement, control('Menu'))
  }
  click('Menu', 'Settings', 'Devices')
  click('Menu', 'Settings', 'Personal backup')
  assert.equal(calls(), 2)
  click('Menu', 'Settings', 'Import setup')
  assert.deepEqual(intents.at(-1), { type: 'previewSetup' })
  click('Menu', 'Settings', 'Library')
  assert.deepEqual(intents.at(-1), { type: 'navigate', screen: 'library' })
  draw({ screen: 'library' })
  click('Conversation')
  assert.equal(intents.filter(item => item.type !== 'navigate' && item.type !== 'previewSetup').length, 0)
})

test('portrait, scenes, distinct facts and private notes return to the same thread and selection', t => {
  const { main, doc, click, draw, intents } = rig(t)
  main.querySelector<HTMLTextAreaElement>('.chat-input')!.setSelectionRange(2, 5)
  main.querySelector('.chat-thread')!.scrollTop = 71
  const portrait = main.querySelector<HTMLButtonElement>('.chat-portrait')!
  portrait.focus()
  portrait.click()
  const edit = intents.at(-1)
  assert.ok(edit?.type === 'navigate' && edit.screen === 'character')
  draw({ screen: 'character' })
  click('Scenes')
  assert.equal(doc.activeElement?.textContent, 'Your scenes')
  click('Facts and notes')
  assert.match(doc.activeElement?.textContent ?? '', /Facts and notes/)
  assert.ok(main.querySelector('[data-kind=private]') && main.querySelector('[data-kind=fact]'))
  click('Writer')
  assert.equal(doc.activeElement?.textContent, 'Change writer')
  click('Conversation')
  draw()
  assert.equal(doc.activeElement, main.querySelector('.chat-portrait'))
  assert.equal(main.querySelector('.chat-thread')!.scrollTop, 71)
  const draft = main.querySelector<HTMLTextAreaElement>('.chat-input')!
  assert.deepEqual([draft.value, draft.selectionStart, draft.selectionEnd], [scene.draft, 2, 5])
  click('Menu', 'Characters')
  draw({ screen: 'character' })
  click('Beach · Mira')
  const next = intents.at(-1)
  assert.ok(next?.type === 'selectScene' && next.sceneId === 'second')
  draw({ character: other, scene: { ...scene, character: other, id: 'second', draft: 'Other draft' } })
  assert.equal(main.querySelector<HTMLTextAreaElement>('.chat-input')!.value, 'Other draft')
  assert.notEqual(main.querySelector('.chat-thread')!.scrollTop, 71)
  assert.equal(intents.some(action => action.type === 'draft' || action.type === 'send'), false)
})

test('Assistant cannot create a connector and scopes consent, Stop and recovery to the active run', t => {
  const { doc, click, control, draw, intents } = rig(t)
  click('Menu', 'Assistant')
  assert.match(doc.querySelector('dialog[open]')!.textContent ?? '', /unavailable in this build/)
  assert.equal(intents.length, 0)
  const activity = {
    source: 'Fixture', owner: 'Local', runId: 'running', end: 'Until stopped',
    destination: { kind: 'device', id: 'local' },
  } as const
  draw({ activities: [{ ...activity, status: 'pending' }] })
  click('Allow once')
  draw({ activities: [{ ...activity, status: 'running' }] })
  click('Stop watching')
  draw({ activities: [{ ...activity, status: 'unconfirmed' }] })
  click('Retry Stop')
  assert.deepEqual(intents, ['allow', 'stop', 'retry'].map(type => ({ type: 'watch', action: { type, runId: 'running' } })))
  click('Back to conversation')
  assert.equal(doc.activeElement, control('Menu'))
  assert.equal(doc.querySelector('dialog[open]'), null)
})

test('a running turn keeps Stop accessible and postpones the backup dialog', t => {
  const { click, control, draw, calls, intents } = rig(t)
  draw({ screen: 'character', turn: {
    stage: 'writing', text: 'Pending', ref: { sceneId: scene.id, operationId: 'write', generation: 0, turnId: 'a' },
  } })
  click('Menu', 'Settings')
  assert.equal(control('Personal backup').hasAttribute('disabled'), true)
  control('Personal backup').click()
  assert.equal(calls(), 0)
  click('Stop')
  assert.deepEqual(intents, [{ type: 'stop' }])
})

test('welcome uses its existing Settings disclosure, and the sample has no access to devices', t => {
  const { nav, doc, click, draw, calls, intents } = rig(t)
  draw({ screen: 'setup', entry: 'welcome', scene: { ...scene, draft: '' } })
  assert.equal(nav.hidden, true)
  assert.equal([...doc.querySelectorAll('summary')].filter(el => !el.closest('[hidden]') && el.textContent === 'Settings').length, 1)
  click('Settings', 'Personal backup')
  assert.equal(calls(), 1)
  draw({ sample: [] })
  assert.equal(nav.hidden, true)
  assert.equal(intents.length, 0)
})

test('welcome and Assistant open the same installed list without touching chat', t => {
  const { doc, click, draw, intents } = rig(t)
  const modules = { installed: [] }
  draw({ modules, screen: 'setup', entry: 'welcome', scene: { ...scene, draft: '' } })
  click('Modules')
  assert.deepEqual(intents.pop(), { type: 'navigate', screen: 'library' })
  draw({ modules })
  click('Menu', 'Assistant')
  assert.equal(doc.activeElement?.textContent, 'Modules')
  click('Modules')
  assert.equal(doc.querySelector('dialog[open]'), null)
  assert.deepEqual(intents, [{ type: 'navigate', screen: 'library' }])
})
