import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import type { Exchange, HostAction, HostView, Scene, TurnRef } from '../../contracts/index.ts'
import { ChatView, threadPresentation } from './index.ts'

const character = { id: 'iris', name: 'Iris', role: 'Keeper', opening: 'The lamp is lit.' }
const ref: TurnRef = { sceneId: 'harbor', generation: 1, turnId: 'A', operationId: 'op' }
const scene: Scene = {
  id: ref.sceneId, title: 'At the quay', character, pins: [], writer: null, draft: '',
  revision: 0, generation: ref.generation, exchanges: [],
}
const view: HostView = {
  revision: 1, screen: 'chat', history: 'empty', character, scene, scenes: [], writerId: 'writer',
  voice: { mode: 'off' }, localOnly: true, voices: [], writers: [{
    id: 'writer', label: 'Harbor model', kind: 'device',
    availability: { status: 'ready', destination: { id: 'pc', kind: 'device' }, reason: 'Ready' },
  }],
}
const exchange: Exchange = {
  turnId: ref.turnId, writerId: 'writer', sequence: 1, user: 'Paint?', speaker: 'Iris',
  assistant: '  *Turns.*\n\n{The lamp shines.} 🌊 <em>Blue!</em>  ',
}
const saved: HostView = { ...view, history: 'ready', scene: { ...scene, exchanges: [exchange] } }

function setup(t: TestContext, width = 1120, initial = view) {
  const { window } = new JSDOM()
  Object.defineProperty(window, 'innerWidth', { value: width })
  const root = window.document.body
  const stage = window.document.createElement('div')
  const actions: HostAction[] = []
  const chat = ChatView(root, action => actions.push(action), stage)
  t.after(() => { chat.dispose(); window.close() })
  chat.update(initial)
  const get = (label: string) => [...root.querySelectorAll('button')].find(b => b.textContent === label)
  const click = (label: string) => {
    const button = get(label)
    assert.ok(button, label)
    button.click()
  }
  const draft = root.querySelector('textarea')!
  function type(value: string) {
    draft.value = value
    draft.dispatchEvent(new window.Event('input'))
  }
  return { window, root, stage, actions, get, click, type, draft, chat,
    thread: root.querySelector<HTMLElement>('.chat-thread')! }
}

test('new text preserves scroll position, paging requests earlier lines and announcement happens once', t => {
  const { thread, chat, actions, click, root } = setup(t, 1120, saved)
  Object.defineProperties(thread, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } })
  thread.scrollTop = 125
  const pairs = [exchange, { ...exchange, sequence: 2, turnId: 'B', assistant: 'Next line.' }]
  const updated = { ...saved, revision: 2, scene: { ...scene, exchanges: pairs }, hasOlder: true }
  chat.update(updated)
  assert.equal(thread.scrollTop, 125)
  click('Earlier lines')
  assert.deepEqual(actions.map(action => action.type), ['older'])
  const live = root.querySelector('.chat-live')!
  assert.equal(live.textContent, 'Iris — Next line.')
  const announcement = live.firstChild
  thread.scrollTop = 590
  chat.update({ ...updated, revision: 3 })
  assert.equal(thread.scrollTop, 900)
  assert.equal(live.firstChild, announcement)
})

test('failed A preserves draft B and retry uses the submitted turn ID', t => {
  const { actions, click, type, draft, thread, chat } = setup(t)
  const text = ' A\n\n{turns} '
  type(text)
  click('Send')
  click('Send')
  assert.equal(thread.querySelector('.chat-mine p')?.textContent, text)
  type('B')
  chat.update({ ...view, revision: 2, turn: { ref, text, stage: 'writing' } })
  chat.update({ ...view, revision: 3, turn: { ref, text, stage: 'failed', reason: 'local-only' },
    recovery: { ref, text, state: 'draft' } })
  assert.equal(draft.value, 'B')
  click('Retry sending')
  assert.deepEqual(actions.map(a => a.type), ['draft', 'send', 'draft', 'retrySend'])
  assert.equal(new Set(actions.map(a => a.id)).size, 4)
  assert.ok(actions[1].type === 'send' && actions[1].text === text)
  assert.ok(actions[3].type === 'retrySend' && actions[3].turnId === 'A' && actions[3].revision === 3)
})

test('uncertain delivery never resends, volatile and staged replies only retry saving', t => {
  const { actions, click, chat, thread, get } = setup(t)
  const text = 'Hello'
  const reply = exchange.assistant
  chat.update({ ...view, revision: 2, recovery: { state: 'uncertain', text, ref } })
  assert.equal(get('Retry sending'), undefined)
  click('Check session')
  chat.update({ ...view, revision: 3, recovery: { state: 'uncertain', text, ref },
    turn: { stage: 'unsaved', ref, text, reply } })
  assert.match(thread.textContent ?? '', /Unsaved reply/)
  assert.equal(thread.querySelector('.chat-line:last-of-type p')?.textContent, reply)
  click('Retry saving')
  chat.update({ ...view, revision: 4, recovery: { state: 'staged', text, reply, ref } })
  click('Retry saving')
  assert.deepEqual(actions.map(a => a.type), ['checkSession', 'retrySave', 'retrySave'])
})

test('silent reply makes zero voice requests, sample stays separate and history errors cannot appear empty', t => {
  const { chat, actions, click, get, thread, draft, root } = setup(t, 360, saved)
  assert.equal(thread.querySelector('.chat-line:not(.chat-mine) p')?.textContent, exchange.assistant)
  assert.equal(thread.querySelector('em'), null)
  click('Read aloud')
  chat.update({ ...saved, revision: 2, sample: [exchange] })
  assert.match(root.textContent ?? '', /Scripted preview/)
  assert.equal(get('Read aloud'), undefined)
  click('Close preview')
  chat.update({ ...view, revision: 3, scene: null, history: 'unavailable' })
  assert.equal(draft.disabled, true)
  assert.doesNotMatch(thread.textContent ?? '', /lamp/)
  click('Retry')
  chat.update({ ...view, revision: 4, history: 'loading' })
  assert.match(thread.textContent ?? '', /Loading/)
  assert.deepEqual(actions.map(a => a.type), ['closeSample', 'retryOpen'])
})

test('Stop ignores late audio, older revisions and stale events from a different scene', t => {
  const { chat, actions, click, root } = setup(t, 1120, { ...saved, voice: { mode: 'on', voiceId: 'v' } })
  click('Read aloud')
  const reading: HostView = { ...saved, revision: 2, turn: { ref, text: exchange.user, stage: 'playing' } }
  chat.update(reading)
  assert.match(root.textContent ?? '', /Reading aloud/)
  click('Stop')
  chat.update({ ...reading, revision: 3 })
  assert.doesNotMatch(root.textContent ?? '', /Reading aloud/)
  chat.update({ ...view, revision: 4, scene: { ...scene, id: 'other', title: 'Elsewhere' }, turn: reading.turn })
  chat.update(reading)
  assert.match(root.textContent ?? '', /Elsewhere/)
  assert.doesNotMatch(root.textContent ?? '', /Reading aloud/)
  assert.deepEqual(actions.map(a => a.type), ['replay', 'stop'])
  assert.match(threadPresentation({ ...saved, turn: { ref, text: 'A', stage: 'speech-failed' } }).status, /Text saved/)
})

for (const width of [360, 1120]) {
  test('keyboard stage returns focus to the thread at width ' + width, t => {
    const { root, stage, draft, click, actions, window, thread } = setup(t, width)
    const modes: string[] = []
    stage.addEventListener('stage-mode', event => modes.push((event as CustomEvent).detail))
    assert.ok(root.querySelector('.chat-portrait')?.contains(stage))
    assert.match(root.textContent ?? '', /At the quayIrisHarbor model · On this PC/)
    click('Full stage')
    assert.equal(thread.hidden, true)
    assert.equal(window.document.activeElement?.textContent, 'Return to thread')
    window.document.activeElement?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    assert.equal(window.document.activeElement, draft)
    assert.deepEqual(modes, ['large', 'compact'])
    click('Character')
    assert.ok(actions[0].type === 'navigate' && actions[0].screen === 'character')
  })
}

test('long threads stay bounded and earlier and newer pages remain reachable', t => {
  const exchanges = Array.from({ length: 100 }, (_, i) => ({ ...exchange, sequence: i + 1, turnId: String(i) }))
  const { click, thread } = setup(t, 1120, { ...saved, scene: { ...scene, exchanges } })
  assert.equal(thread.querySelectorAll('article').length, 40)
  click('Earlier lines')
  assert.equal(thread.querySelector('article')?.dataset.turn, '21')
  click('Newer lines')
  assert.equal(thread.querySelector('article')?.dataset.turn, '60')
})

const opening = { ...character, opening: 'I left the lantern on. Did you bring the paint?' }
const first: HostView = { ...view, writerId: null, character: opening, entry: 'welcome',
  local: { state: 'ready', choiceId: 'writer', offerId: 'offer', sharing: 'This PC gets your line and character.' } }

test('a first suggestion sends one named offer, while typing and IME input never send it', t => {
  const { actions, root, draft, click, chat, window, type } = setup(t, 1120, first)
  assert.equal(window.document.activeElement?.textContent, 'I brought blue paint')
  assert.match(root.textContent ?? '', /Harbor model · On this PC/)
  assert.match(root.textContent ?? '', /This PC gets your line and character/)
  assert.match(root.textContent ?? '', /Choose a reply to send/)
  assert.equal(actions.length, 0)
  click('I brought blue paint')
  click('I brought blue paint')
  assert.equal(window.document.activeElement, draft)
  assert.equal(actions.length, 1)
  assert.deepEqual(actions[0], { type: 'firstSend', text: 'I brought blue paint', sceneId: 'harbor',
    offerId: 'offer', choiceId: 'writer', id: actions[0].id, revision: 1 })
  chat.update({ ...first, revision: 2 })
  type('My own reply')
  click('I brought red paint')
  const enter = (init: KeyboardEventInit) => draft.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', ...init }))
  enter({})
  enter({ ctrlKey: true, isComposing: true })
  assert.deepEqual(actions.map(item => item.type), ['firstSend', 'draft'])
  enter({ metaKey: true })
  enter({ metaKey: true })
  assert.equal(actions.length, 3)
  assert.ok(actions[2].type === 'firstSend' && actions[2].text === 'My own reply')
})

test('both preview starters send only to the sample and real chat begins with a deliberate check', t => {
  for (const color of ['blue', 'red']) {
    const { actions, root, click, chat } = setup(t, 320, { ...first, sample: [] })
    assert.match(root.textContent ?? '', /Scripted preview · Never saved/)
    click('I brought ' + color + ' paint')
    assert.ok(actions[0].type === 'send' && actions[0].text === 'I brought ' + color + ' paint')
    chat.update({ ...saved, revision: 2, sample: [exchange] })
    assert.doesNotMatch(root.textContent ?? '', /Saved on this PC|Read aloud|Hear reply/)
    click('Start a real chat')
    assert.deepEqual(actions.map(item => item.type), ['send', 'checkText'])
  }
})

test('a missing offer retains the draft and custom characters never inherit the paint starters', t => {
  const { root, draft, chat, actions, click, get } = setup(t, 320, {
    ...first, character: { ...opening, id: 'guest', name: 'Rin' },
  })
  assert.ok(get('Tell me about yourself'))
  assert.doesNotMatch(root.querySelector('.chat-suggestions')!.textContent ?? '', /paint/)
  chat.update({ ...first, revision: 2, entry: 'returning', scene: { ...scene, draft: 'Untouched' }, local: { state: 'idle' } })
  assert.equal(draft.value, 'Untouched')
  assert.ok(get('Send')?.disabled)
  click('Check again')
  assert.deepEqual(actions.map(item => item.type), ['checkText'])
  assert.equal(draft.value, 'Untouched')
})

test('voice review and one-time playback keep the saved answer and never generate a new one', t => {
  const { chat, actions, click, thread } = setup(t, 1120, { ...saved, speech: { state: 'idle' } })
  click('Hear reply')
  chat.update({ ...saved, revision: 2, speech: { state: 'ready', turnId: 'A', voiceId: 'pocket', guidance: 'On this PC' } })
  assert.ok(thread.textContent?.includes(exchange.assistant))
  click('Play once')
  click('Play once')
  assert.deepEqual(actions.map(item => item.type), ['hearReply', 'playOnce'])
  assert.ok(actions[1].type === 'playOnce' && actions[1].voiceId === 'pocket' && actions[1].turnId === 'A')
})

test('keyboard dictation requires enable, pairs one release and shows a draft without sending', t => {
  const { actions, chat, window, click, get, draft } = setup(t, 1120, {
    ...saved, speech: { state: 'idle', dictation: 'off' },
  })
  assert.ok(get('Hold to dictate')?.hidden)
  click('Enable microphone')
  chat.update({ ...saved, revision: 2, speech: { state: 'idle', dictation: 'ready' } })
  const hold = get('Hold to dictate')!
  const key = (type: string, repeat = false) => hold.dispatchEvent(new window.KeyboardEvent(type, { key: ' ', repeat }))
  key('keydown')
  key('keydown', true)
  chat.update({ ...saved, revision: 3, speech: { state: 'idle', dictation: 'listening' } })
  key('keyup')
  key('keyup')
  chat.update({ ...saved, revision: 4, speech: { state: 'idle', dictation: 'transcribing' } })
  chat.update({ ...saved, revision: 5, scene: { ...saved.scene!, draft: 'Review me' },
    speech: { state: 'idle', dictation: 'ready' } })
  assert.equal(draft.value, 'Review me')
  const speech = actions.filter(action => action.type === 'dictate')
  assert.deepEqual(speech.map(item => item.phase), ['enable', 'press', 'release'])
  assert.equal(speech[1].operationId, speech[2].operationId)
  assert.equal(actions.length, speech.length)
})

for (const end of ['lostpointercapture', 'pointercancel', 'blur', 'Stop', 'release', 'Turn off mic']) {
  test('dictation ends the held operation on ' + end, t => {
    const { actions, chat, window, get, click } = setup(t, 360, {
      ...saved, speech: { state: 'idle', dictation: 'ready' },
    })
    const hold = get('Hold to dictate')!
    hold.setPointerCapture = id => assert.equal(id, 4)
    const pointer = (type: string) => hold.dispatchEvent(Object.assign(new window.Event(type), {
      pointerId: 4, isPrimary: true, button: 0,
    }))
    pointer('pointerdown')
    chat.update({ ...saved, revision: 2, speech: { state: 'idle', dictation: 'listening' } })
    if (end === 'blur') window.dispatchEvent(new window.Event('blur'))
    else if (end === 'Stop' || end === 'Turn off mic') click(end)
    else pointer(end === 'release' ? 'pointerup' : end)
    pointer('lostpointercapture')
    pointer('pointerup')
    const speech = actions.filter(action => action.type === 'dictate')
    const phase = end === 'Turn off mic' ? 'revoke' : end === 'release' ? 'release' : 'cancel'
    assert.deepEqual(speech.map(item => item.phase), ['press', phase])
    assert.equal(speech[0].operationId, speech[1].operationId)
    assert.equal(actions.length, speech.length)
  })
}
