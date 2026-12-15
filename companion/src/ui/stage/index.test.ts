import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import type { Character, HostView, PlaybackEvent, Scene } from '../../contracts/index.ts'
import { StageView, type StageArt } from './index.ts'

const iris: Character = { id: 'iris', name: 'Iris Vale', role: 'Keeper', opening: 'Hello', portrait: 'harbor' }
const room: Scene = {
  id: 'room', title: 'Sea', revision: 1, generation: 1, writer: null, character: iris,
  draft: '', pins: [], exchanges: [],
}
const base: HostView = {
  revision: 1, screen: 'chat', character: iris, scene: room, scenes: [], history: 'empty',
  writers: [], voices: [], writerId: null, voice: { mode: 'off' }, localOnly: true,
}
const clip: PlaybackEvent = { sceneId: room.id, generation: 1, turnId: 'turn', playbackId: 'A', status: 'started' }
const turnRef = { sceneId: room.id, generation: 1, turnId: 'turn', operationId: 'op' }

function setup(t: TestContext, width: number, art?: StageArt) {
  const { window } = new JSDOM('', { pretendToBeVisual: true })
  Object.defineProperty(window, 'innerWidth', { value: width })
  const doc = window.document
  const root = doc.createElement('div')
  const stop = doc.createElement('button')
  stop.textContent = 'Stop'
  doc.body.append(root, stop)
  let renders = 0
  const stage = StageView(root, art ?? {
    harbor(doc) {
      renders++
      const image = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
      image.setAttribute('viewBox', '0 0 164 190')
      return image
    },
  })
  stop.onclick = stage.stop
  t.after(() => { stage.dispose(); window.close() })
  let revision = 0
  function show(changes: Partial<HostView> = {}) {
    stage.update({ ...base, ...changes, revision: ++revision })
  }
  show()
  const frame = root.querySelector<HTMLElement>('[role="img"]')!
  return { window, root, frame, stage, stop, show, renders: () => renders }
}

for (const width of [360, 1120]) {
  test('offline portrait supports compact and large modes with Stop reachable at ' + width, t => {
    const { root, window, frame, stop, show, renders } = setup(t, width)
    assert.ok(frame.querySelector('svg'))
    assert.equal(frame.dataset.mode, 'compact')
    assert.equal(frame.getAttribute('aria-label'), 'Iris Vale portrait')
    assert.equal(root.querySelectorAll('img, audio, video, iframe').length, 0)
    root.dispatchEvent(new window.CustomEvent('stage-mode', { detail: 'large' }))
    assert.equal(frame.dataset.mode, 'large')
    show({ playback: clip })
    assert.equal(frame.dataset.speaking, 'true')
    stop.focus()
    stop.click()
    assert.equal(window.document.activeElement, stop)
    assert.equal(frame.dataset.speaking, 'false')
    show({ playback: clip })
    assert.equal(frame.dataset.speaking, 'false')
    assert.equal(renders(), 1)
  })
}

test('missing, failed and incompatible art all fall back to initials, including unsafe handles', t => {
  let attempted = 0
  const { frame, show } = setup(t, 360, {
    harbor(doc) {
      if (++attempted === 1) throw Error('missing')
      return doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
    },
  })
  assert.equal(frame.textContent, 'IV')
  for (const portrait of [undefined, 'https://example.invalid/file.svg', '/etc', '<img>']) {
    show({ character: { ...iris, portrait } })
    assert.equal(frame.textContent, 'IV')
  }
  assert.equal(attempted, 1)
  show()
  assert.equal(frame.textContent, 'IV')
  assert.equal(attempted, 2)
})

test('synthesis cannot start motion, a late completion cannot stop the replacement, and failure ends motion', t => {
  const { frame, show } = setup(t, 1120)
  show({ turn: { ref: turnRef, text: 'line', stage: 'synthesizing' } })
  assert.equal(frame.dataset.speaking, 'false')
  show({ playback: clip })
  const next = { ...clip, playbackId: 'B' }
  show({ playback: next })
  show({ turn: { ref: turnRef, text: 'line', stage: 'saved', playback: { ...clip, status: 'finished' } } })
  assert.equal(frame.dataset.speaking, 'true')
  show({ playback: { ...next, status: 'failed', reason: 'output-lost' } })
  assert.equal(frame.dataset.speaking, 'false')
  show({ playback: next })
  assert.equal(frame.dataset.speaking, 'false')
})

test('rapid character and scene changes suppress late events and older snapshots', t => {
  const { frame, show, stage } = setup(t, 360)
  show({ playback: clip })
  show({ character: { ...iris, id: 'other', name: 'June', portrait: undefined }, playback: clip })
  assert.equal(frame.dataset.speaking, 'false')
  assert.equal(frame.textContent, 'J')
  show({ playback: clip })
  assert.equal(frame.dataset.speaking, 'false')
  show({ scene: { ...room, generation: 2 }, playback: { ...clip, playbackId: 'B' } })
  show({ scene: { ...room, id: 'new' }, playback: { ...clip, playbackId: 'C' } })
  stage.update({ ...base, revision: 1, playback: { ...clip, playbackId: 'D' } })
  assert.equal(frame.dataset.speaking, 'false')
})

test('hidden stage releases art and schedules no ticks under fake time, then disposal removes listeners', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { root, window, stage, show, renders, frame } = setup(t, 1120)
  let frames = 0
  window.requestAnimationFrame = () => ++frames
  for (let i = 0; i < 1000; i++) show()
  assert.equal(renders(), 1)
  show({ playback: clip })
  stage.setMode('hidden')
  assert.ok(root.hidden)
  assert.equal(frame.childElementCount, 0)
  t.mock.timers.tick(60000)
  assert.equal(frames, 0)
  assert.equal(renders(), 1)
  show({ playback: { ...clip, status: 'finished' } })
  stage.setMode('compact')
  assert.equal(frame.dataset.speaking, 'false')
  assert.equal(renders(), 2)
  Object.defineProperty(window.document, 'visibilityState', { value: 'hidden' })
  window.document.dispatchEvent(new window.Event('visibilitychange'))
  assert.equal(frame.childElementCount, 0)
  stage.dispose()
  window.document.dispatchEvent(new window.Event('visibilitychange'))
  root.dispatchEvent(new window.CustomEvent('stage-mode', { detail: 'large' }))
  assert.equal(root.hidden, false)
  assert.equal(root.childElementCount, 0)
})
