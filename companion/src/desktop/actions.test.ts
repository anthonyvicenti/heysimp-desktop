import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ConversationIntent } from '../contracts/index.ts'
import { isHostAction } from './actions.ts'

const intents: ConversationIntent[] = [
  { type: 'checkText' },
  { type: 'firstSend', sceneId: 'room', choiceId: 'ollama:tiny%2Fexample:latest', offerId: 'line', text: 'Hello' },
  { type: 'reviewSetup', offerId: 'review' },
  { type: 'approveSetup', offerId: 'review' },
  { type: 'cancelSetup', operationId: 'copy' },
  { type: 'removeSetup', operationId: 'install' },
  { type: 'hearReply', turnId: 'saved' },
  { type: 'playOnce', turnId: 'saved', voiceId: 'pocket' },
  { type: 'autoplay', enabled: false },
  ...(['enable', 'press', 'release', 'cancel', 'revoke'] as const).map(phase =>
    ({ type: 'dictate' as const, phase, operationId: 'capture' })),
  { type: 'allowPhone', sceneId: 'room', mode: 'browser' },
  { type: 'allowPhone', sceneId: 'room', mode: 'android' },
  { type: 'revokePhone' },
]

test('desktop only accepts complete, explicit conversation actions with no extra fields', () => {
  for (const intent of intents) {
    const action = { ...intent, id: 'a', revision: 1 }
    assert.ok(isHostAction(action))
    for (const key of Object.keys(action)) {
      const partial = Object.fromEntries(Object.entries(action).filter(([field]) => field !== key))
      assert.ok(!isHostAction(partial))
      assert.ok(!isHostAction(Object.assign(Object.create(action), partial)))
      assert.ok(!isHostAction({ ...action, [key]: null }))
      if (key.endsWith('Id')) {
        for (const invalid of ['', '   ', '/tmp/file', '..\\file', 'run --option', 'a;b', 'a\n', 'x'.repeat(801)]) {
          assert.ok(!isHostAction({ ...action, [key]: invalid }))
        }
      }
    }
    for (const extra of [{ history: [] }, { url: 'file:' }, { command: 'start' }, { argument: [] },
      { directory: '/tmp' }, { revision: -1 }, { revision: 1.5 }, { revision: Infinity }]) {
      assert.ok(!isHostAction({ ...action, ...extra }))
    }
    assert.ok(!isHostAction(Object.create(action)))
    assert.ok(!isHostAction(Object.defineProperty({ ...action }, 'extra', { value: true })))
  }
})

test('approval, pairing, playback and dictation each convey only their intended permission', () => {
  for (const intent of [
    { ...intents[1], text: '  ' },
    { type: 'approveSetup', operationId: 'running' },
    { type: 'allowPhone', sceneId: 'room', mode: 'relay' },
    { type: 'allowPhone', sceneId: 'room', mode: 'browser', microphone: true },
    { type: 'playOnce', turnId: 'saved', voiceId: 'pocket', autoplay: true },
    { type: 'autoplay', enabled: 1 },
    { type: 'dictate', phase: 'submit', operationId: 'capture' },
    { type: 'dictate', phase: 'release', operationId: 'capture', text: 'Fire' },
  ]) assert.ok(!isHostAction({ ...intent, id: 'a', revision: 1 }))
})

import { isCurrentModuleAction } from './actions.ts'
import type { HostAction, ModuleAction } from '../contracts/index.ts'
import { corrected, installed, run, update } from '../../fixtures/modules/index.ts'

test('module controls reject extra authority, missing fields and out-of-range corrections', () => {
  const target = { runId: run.runId, revision: corrected.revision, snapshotId: corrected.snapshotId }
  const actions: ModuleAction[] = [
    { type: 'import' }, { type: 'install', reviewId: 'first' }, { type: 'replay', installationId: 'second' },
    { type: 'allow', runId: 'run', mode: 'company', goal: '' }, { type: 'mode', runId: 'run', mode: 'quiet' },
    { type: 'mute', runId: 'run', muted: true }, { type: 'ask', ...target, question: 'Why?' },
    { type: 'correct', ...target, row: 'shop', slot: 2, value: null },
    { type: 'correctFact', ...target, field: 'hp', value: 1 }, { type: 'stop', runId: run.runId },
  ]
  const valid = (action: unknown) => isHostAction({ id: 'a', revision: 7, type: 'module', action })
  for (const action of actions) {
    assert.ok(valid(action))
    assert.ok(!valid({ ...action, command: 'run' }))
    for (const key of Object.keys(action)) {
      const partial = Object.fromEntries(Object.entries(action).filter(([name]) => name !== key))
      assert.ok(!valid(partial))
      assert.ok(!valid(Object.assign(Object.create(action), partial)))
    }
  }
  for (const slot of [0, -1, 2.5, 17]) assert.ok(!valid({ ...actions[7], slot }))
  assert.ok(!valid({ ...actions[2], installationId: '/tmp/path' }))
  assert.ok(!valid({ ...actions[6], question: 'x'.repeat(1001) }))
  assert.ok(!valid({ ...actions[3], mode: 'always' }))
})

test('a newer view invalidates edits but leaves Stop reachable only for that run', () => {
  const view = { revision: 10, modules: { installed: [installed], run, review: update } }
  const current = (action: ModuleAction, revision = 10) => {
    const intent: HostAction = { id: 'a', revision, type: 'module', action }
    return isCurrentModuleAction(intent, view)
  }
  const ask = { type: 'ask', runId: run.runId, snapshotId: corrected.snapshotId, revision: 9, question: 'Why?' } as const
  assert.ok(current(ask))
  assert.ok(!current({ ...ask, revision: 8 }))
  assert.ok(!current(ask, 9))
  assert.ok(!current({ type: 'install', reviewId: 'replaced' }))
  assert.ok(!current({ type: 'stop', runId: 'other' }, 9))
  assert.ok(current({ type: 'stop', runId: run.runId }, 9))
})
