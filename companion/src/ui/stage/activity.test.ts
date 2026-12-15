import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { before, run } from '../../../fixtures/modules/index.ts'
import type { AskAction } from '../../audio/ask.ts'
import type { HostView, PlaybackEvent } from '../../contracts/index.ts'
import { askControl } from './ask.ts'
import { StageView } from './index.ts'
import { avatarPicker } from './portrait.ts'

const character = { id: 'iris', name: 'Iris Vale', role: 'Keeper', opening: 'Hello', portrait: 'local' }
const base: HostView = {
  revision: 1, screen: 'chat', character, scene: null, scenes: [], history: 'empty',
  writers: [], voices: [], writerId: null, voice: { mode: 'off' }, localOnly: true,
}
const avatarImage = 'data:image/png;base64,iVBORw0KGgoAAA=='

test('Ask releases after redraw, delivers one editable draft and discards a hold on blur', t => {
  const { window } = new JSDOM('', { pretendToBeVisual: true })
  const root = window.document.body
  const sent: AskAction[] = []
  let edits = 0
  const controls = askControl(root, action => sent.push(action))
  t.after(() => { controls.dispose(); window.close() })
  function panel() {
    const label = window.document.createElement('label')
    const input = window.document.createElement('input')
    input.dataset.focus = 'module-question'
    input.value = 'What'
    input.oninput = () => edits++
    label.append(input)
    root.replaceChildren(label)
    return input
  }
  const value = { ...run, panel: 'ask' as const, pinned: before }
  const ready = { runId: run.runId, state: 'ready' as const }
  panel()
  controls.update(value, ready)
  const hold = root.querySelector<HTMLButtonElement>('[aria-pressed]')!
  function press() {
    hold.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ' }))
  }
  press()
  const input = panel()
  controls.update(value, { ...ready, state: 'listening', operationId: sent[0].operationId })
  window.dispatchEvent(new window.KeyboardEvent('keyup', { key: ' ' }))
  assert.deepEqual(sent.map(item => item.phase), ['press', 'release'])
  assert.equal(sent[0].operationId, sent[1].operationId)
  const done = { ...ready, operationId: sent[0].operationId, transcript: 'changed?' }
  controls.update(value, done)
  controls.update(value, done)
  assert.equal(input.value, 'What changed?')
  assert.equal(edits, 1)
  assert.equal(window.document.activeElement, input)
  press()
  window.dispatchEvent(new window.Event('blur'))
  window.dispatchEvent(new window.KeyboardEvent('keyup', { key: ' ' }))
  controls.update(value, { ...done, operationId: sent[2].operationId })
  assert.equal(edits, 1)
  assert.deepEqual(sent.map(item => item.phase), ['press', 'release', 'press', 'cancel'])
  controls.update()
  assert.equal(root.querySelector('.ask-dictation'), null)
})

test('the stage ignores late playback, silences muted runs and falls back to initials on decode failure', t => {
  const { window } = new JSDOM('', { pretendToBeVisual: true })
  const root = window.document.body
  const stage = StageView(root)
  t.after(() => { stage.dispose(); window.close() })
  const clip: PlaybackEvent = {
    sceneId: run.runId, turnId: before.snapshotId, generation: 1, playbackId: 'A', status: 'started',
  }
  let revision = 0
  function show(event: PlaybackEvent, muted = false) {
    stage.update({ ...base, revision: ++revision, avatarImage, activityPlayback: event,
      modules: { installed: [], run: { ...run, muted } } })
    return root.querySelector<HTMLElement>('.stage-face')!.dataset.state
  }
  assert.equal(show({ ...clip, sceneId: 'previous' }), 'idle')
  assert.equal(show(clip), 'speaking')
  const next = { ...clip, playbackId: 'B' }
  assert.equal(show(next), 'speaking')
  assert.equal(show({ ...clip, status: 'finished' }), 'speaking')
  assert.equal(show(next, true), 'idle')
  assert.equal(show(next), 'idle')
  const image = root.querySelector('img')!
  assert.equal(image.src, avatarImage)
  image.dispatchEvent(new window.Event('error'))
  assert.equal(root.querySelector('.stage-initials')?.textContent, 'IV')
})

test('picker restores the selected portrait, offers explicit import and hides an outdated preview', t => {
  const { window } = new JSDOM('<label>Portrait<select name="portrait"><option value="">Initials</option></select></label>')
  t.after(() => window.close())
  const root = window.document.body
  const select = root.querySelector('select')!
  select.value = character.portrait
  let opened = 0
  const view = { ...base, screen: 'character' as const, avatarImage, avatarChoices: [{ id: 'local', label: 'Local portrait' }] }
  avatarPicker(root, view, () => opened++)
  avatarPicker(root, view, () => opened++)
  assert.equal(select.value, 'local')
  assert.equal(select.options.length, 2)
  assert.equal(opened, 0)
  root.querySelector('button')!.click()
  assert.equal(opened, 1)
  select.value = ''
  select.dispatchEvent(new window.Event('change'))
  assert.equal(root.querySelector('img')?.hidden, true)
})
