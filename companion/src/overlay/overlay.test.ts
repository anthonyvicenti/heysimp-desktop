import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import type { HostAction, OverlayView } from '../contracts/index.ts'
import { drag, hits, hotAreas, position } from './geometry.ts'
import { active, canDispatch, project, shouldStop } from './policy.ts'
import { mountOverlay } from './view.ts'

const fixture: OverlayView = {
  revision: 5, name: 'Iris', portrait: 'harbor', speaking: false,
  run: { runId: 'new', source: 'Scripted replay', status: 'running', mode: 'company', muted: false,
    caption: 'You made it!', step: 2, total: 4 },
}

test('DIP placement survives different scales, left-hand displays and removal', () => {
  const main = { x: 0, y: 24, width: 1024, height: 676, scaleFactor: 1 }
  const other = { x: -960, y: -180, width: 960, height: 600, scaleFactor: 2 }
  const at = position([main, other], { x: -680, y: 350 })
  assert.deepEqual(at, { x: -680, y: 152, width: 388, height: 268 })
  assert.deepEqual(position([main], at), position([main]))
  assert.deepEqual(position([main], { x: NaN, y: 0 }), position([main]))
  const tiny = { x: -2, y: 80, width: 300, height: 190 }
  assert.deepEqual(position([tiny], at), tiny)
  assert.deepEqual(drag(at, { x: -200, y: 210 }, { x: 900, y: 400 }), { x: 420, y: 342 })
})

test('pointer passes through gaps, caption and outer edges', () => {
  const area = { x: 12, y: 90, width: 64, height: 24 }
  const at = { x: -32, y: 20 }
  const clean = hotAreas([null, area, { ...area, height: NaN }, { ...area, width: 0 }])
  assert.deepEqual(clean, [area])
  assert.deepEqual(hotAreas(Array(500).fill(area)), [])
  assert.equal(hits({ x: -20, y: 110 }, at, clean), true)
  assert.equal(hits({ x: 44, y: 110 }, at, clean), false)
  assert.equal(hits({ x: 0, y: 134 }, at, clean), false)
})

test('the projection strips conversation, paths, raw images and private goals', () => {
  const full = { ...fixture, portrait: '/home/private', scene: 'private chat',
    run: { ...fixture.run!, image: new Uint8Array([23]), goal: 'private', question: 'private' } }
  assert.doesNotMatch(JSON.stringify(project(full)), /private|image|chat|goal|question/)
  assert.equal(project(fixture).run?.source, 'Scripted replay')
})

test('a stale click can only stop its own active run, never approve or open private content', () => {
  const emit = (type: string, revision = 5, runId = 'new') =>
    canDispatch(fixture, { id: 'intent1', type: 'module', revision, action: { type, runId } })
  assert.equal(emit('askOpen'), true)
  assert.equal(emit('askOpen', 4), false)
  assert.equal(emit('stop', 4), true)
  assert.equal(emit('stop', 6), false)
  assert.equal(emit('stop', 4, 'old'), false)
  assert.equal(emit('revoke'), false)
  assert.equal(emit('allow'), false)
  assert.equal(canDispatch(fixture, { id: 'a', type: 'send', revision: 5, text: 'secret' }), false)
})

test('the overlay Stop button stops the active run', t => {
  const { window } = new JSDOM('<main></main>')
  const root = window.document.querySelector('main')!
  const sent: HostAction[] = []
  const view = project({ ...fixture, run: { ...fixture.run! } })
  const dispose = mountOverlay(root, {
    subscribe(listener) { listener(view); return () => {} },
    dispatch(action) { sent.push(action) },
    areas() {}, drag() {}, open() {}, hide() {},
  })
  t.after(() => { dispose(); window.close() })
  const stop = root.querySelector<HTMLButtonElement>('.stop')!
  assert.equal(stop.textContent, 'Stop')
  stop.click()
  assert.equal(sent.length, 1)
  assert.ok(canDispatch(view, sent[0]))
  assert.deepEqual(sent[0].action, { type: 'stop', runId: 'new' })
})

test('a lost Codex session has no retry path in the overlay', () => {
  const lost = project({ ...fixture, run: { ...fixture.run!, status: 'unconfirmed', disconnected: true } })
  assert.ok(lost.run?.disconnected)
  assert.equal(canDispatch(lost, {
    type: 'module', id: 'stale', revision: 5, action: { type: 'retry', runId: 'new' },
  }), false)
})

test('hiding or losing the last visible control stops a run even without a tray', () => {
  assert.equal(shouldStop(fixture.run, true, false), false)
  assert.equal(shouldStop(fixture.run, false, true), false)
  assert.equal(shouldStop(fixture.run, false, false), true)
  assert.equal(shouldStop({ ...fixture.run!, status: 'unconfirmed' }, false, false), false)
  assert.equal(active(undefined), false)
})

test('keyboard controls retain focus through a redraw, reject stale buttons and detach on disposal', t => {
  const { window } = new JSDOM('<main></main>')
  t.after(() => window.close())
  const root = window.document.querySelector('main')!
  const sent: HostAction[] = []
  let update!: (view: OverlayView) => void
  let off = 0
  const dispose = mountOverlay(root, {
    subscribe(listener) { update = listener; update(fixture); return () => { off++ } },
    dispatch(action) { sent.push(action) },
    areas() {}, drag() {}, open() {}, hide() {},
  })
  const control = (name: string) => root.querySelector<HTMLButtonElement>('.' + name)!
  const ask = control('ask')
  assert.equal(root.querySelectorAll('svg').length, 1)
  for (const name of ['ask', 'correct', 'mode', 'mute', 'stop', 'next']) {
    assert.equal(control(name).tabIndex, 0)
    control(name).click()
  }
  assert.deepEqual(sent.map(a => a.type === 'module' && a.action.type), ['askOpen', 'correctOpen', 'mode', 'mute', 'stop', 'next'])
  ask.focus()
  update({ ...fixture, revision: 6, portrait: 'bad', name: 'My Friend', run: { ...fixture.run!, muted: true } })
  assert.equal(root.querySelector('.face')!.textContent, 'MF')
  assert.equal(window.document.activeElement, control('ask'))
  assert.equal(control('mute').textContent, 'Unmute')
  ask.click()
  update(fixture)
  assert.equal(control('mute').textContent, 'Unmute')
  dispose()
  dispose()
  update({ ...fixture, revision: 7 })
  assert.equal(off, 1)
  assert.equal(root.childElementCount, 0)
  assert.equal(sent.length, 6)
})
