import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  deriveEntry, matchesFirstOffer,
  type FirstOffer, type HostAction, type Recovery, type Scene,
} from './index.ts'

const scene: Scene = {
  id: 'room', title: 'At home', character: { id: 'iris', name: 'Iris', role: 'Keeper', opening: 'Hi' },
  pins: [], writer: null, revision: 5, generation: 2, draft: '', exchanges: [],
}
const none: Recovery = { state: 'none' }
const pending: Recovery = {
  state: 'uncertain', text: 'Pending',
  ref: { sceneId: 'room', generation: 2, turnId: 'turn', operationId: 'delivery' },
}
const offer: FirstOffer = {
  offerId: 'once', choiceId: 'ollama:small', sceneId: 'room', sceneRevision: 5, generation: 2, expiresAt: 500,
}
const action: HostAction = {
  id: 'a', revision: 25, type: 'firstSend', text: 'Hello', offerId: 'once', choiceId: 'ollama:small', sceneId: 'room',
}
const bound: Scene = {
  ...scene, writer: {
    id: 'other', destination: { id: 'other', kind: 'device' },
    mode: 'fresh', firstSequence: 1, transfer: { kind: 'none' },
  },
}
const history: Scene = {
  ...scene, exchanges: [{ turnId: 'earlier', sequence: 1, user: 'Hi', assistant: 'Hello', speaker: 'Iris', writerId: null }],
}

test('an empty scene opens welcome, while draft, work in progress, history and previous choices survive restart', () => {
  assert.equal(deriveEntry(scene, none), 'welcome')
  assert.equal(deriveEntry({ ...scene, draft: 'Waiting' }, none), 'returning')
  assert.equal(deriveEntry(scene, pending), 'returning')
  assert.equal(deriveEntry(bound, none), 'returning')
  assert.equal(deriveEntry(history, none), 'returning')
})

test('only an unexpired offer for this model, scene and current view can accompany a first line', () => {
  assert.ok(matchesFirstOffer(action, offer, 25, { ...scene, draft: action.text }, none, 499))
  for (const change of [{ sceneId: 'elsewhere' }, { choiceId: 'ollama:other' }, { offerId: 'other' }]) {
    assert.ok(!matchesFirstOffer({ ...action, ...change }, offer, 25, scene, none, 499))
  }
  for (const current of [history, bound, { ...scene, id: 'elsewhere' },
    { ...scene, revision: 6 }, { ...scene, generation: 3 }]) {
    assert.ok(!matchesFirstOffer(action, offer, 25, current, none, 499))
  }
  assert.ok(!matchesFirstOffer(action, undefined, 25, scene, none, 499))
  assert.ok(!matchesFirstOffer(action, offer, 26, scene, none, 499))
  assert.ok(!matchesFirstOffer(action, offer, 25, scene, pending, 499))
  assert.ok(!matchesFirstOffer(action, offer, 25, scene, none, 500))
})
