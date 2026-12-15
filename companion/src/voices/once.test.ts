import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { wav } from '../../fixtures/index.ts'
import { createMutedSink, type MutedOptions } from '../audio/index.ts'
import type { TurnEvent } from '../contracts/index.ts'
import { openSceneStore } from '../storage/index.ts'
import { createReplyVoice } from './once.ts'

const probe = 'http://127.0.0.1:8000/openapi.json'
const tts = 'http://127.0.0.1:8000/tts'
const ready = () => Response.json({ info: { title: 'Kyutai Pocket TTS API' }, paths: { '/tts': { post: {} } } })
const voice = () => new Response(new Uint8Array(wav()), { headers: { 'content-type': 'audio/wav' } })

function fixture(t: TestContext, output?: MutedOptions) {
  const store = openSceneStore(':memory:')
  t.after(() => store.close())
  store.saveCharacter({ id: 'iris', name: 'Iris', role: 'Keeper', opening: 'Hello' })
  const id = 'scene'
  const { generation } = store.createScene({ id, title: 'Room', characterId: 'iris' })
  const ref = { sceneId: id, generation, turnId: 'saved', operationId: 'first' }
  store.beginTurn(ref, 'What did you see?')
  store.markDispatched(ref)
  store.stageReply(ref, 'Blue & gold')
  store.finishTurn(ref)
  const events: TurnEvent[] = []
  const calls: { url: string; body?: BodyInit | null }[] = []
  const sink = createMutedSink(output)
  const f = {
    store, events, calls, sink, scene: id, now: 0,
    check: async () => ready(), synthesize: async () => voice(),
  }
  const once = createReplyVoice({
    store, sink, scene: () => f.scene, now: () => f.now, emit: event => events.push(event), change() {},
    async request(url, init) {
      calls.push({ url: String(url), body: init?.body })
      return String(url) === probe ? f.check() : f.synthesize()
    },
  })
  return Object.assign(f, { once })
}

test('Hear reply checks on demand and plays only the selected saved text for each explicit approval', async t => {
  const { once, calls, events, sink, store } = fixture(t)
  const before = store.readScene('scene')
  assert.deepEqual(calls, [])
  await once.hear('unknown')
  await once.playOnce('saved', 'pocket')
  assert.equal(calls.length, 0)
  for (let i = 0; i < 2; i++) {
    await once.hear('saved')
    assert.equal(once.view().state, 'ready')
    await once.playOnce('other', 'pocket')
    await once.playOnce('saved', 'different')
    assert.equal(calls.length, i * 2 + 1)
    await once.playOnce('saved', 'pocket')
    await once.playOnce('saved', 'pocket')
    assert.equal(once.busy(), false)
    assert.equal(events.at(-1)?.stage, 'saved')
  }
  const cycle = [{ url: probe, body: undefined }, { url: tts, body: 'text=Blue+%26+gold' }]
  assert.deepEqual(calls, [...cycle, ...cycle])
  assert.deepEqual(sink.trace.map(e => e.status), ['started', 'finished', 'started', 'finished'])
  assert.notEqual(sink.trace[0].playbackId, sink.trace[2].playbackId)
  assert.deepEqual(store.readScene('scene'), before)
  assert.deepEqual(store.readGrants(), [])
  assert.equal(store.readPreferences().voice.mode, 'off')
})

test('a failed check, stale offer, scene change or revoked destination never sends text', async t => {
  for (const action of ['unsupported', 'expired', 'scene', 'stop', 'voice', 'playback']) {
    const f = fixture(t)
    if (action === 'unsupported') f.check = async () => Response.json({})
    await f.once.hear('saved')
    if (action === 'expired') f.now = 30_000
    if (action === 'scene') f.scene = 'other'
    if (action === 'stop') f.once.stop()
    if (action === 'voice' || action === 'playback') {
      f.store.updateGrant({ id: action, capability: action, revoked: true,
        destination: { kind: 'device', id: action === 'voice' ? 'pocket' : 'audio' },
        categories: [action === 'voice' ? 'speech' : 'audio'] })
    }
    await f.once.playOnce('saved', 'pocket')
    if (action === 'unsupported' || action === 'expired') assert.equal(f.once.view().state, 'unavailable')
    if (action === 'voice' || action === 'playback') assert.equal(f.events.at(-1)?.reason, 'revoked')
    assert.equal(f.calls.length, 1)
    assert.equal(f.sink.trace.length, 0)
    assert.equal(f.store.readScene('scene').exchanges[0].assistant, 'Blue & gold')
  }
})

test('Stop during discovery or synthesis invalidates late success', async t => {
  for (const stage of ['check', 'synthesize'] as const) {
    const f = fixture(t)
    let resume!: (response: Response) => void
    f[stage] = () => new Promise(resolve => { resume = resolve })
    const checking = f.once.hear('saved')
    if (stage === 'synthesize') await checking
    const pending = stage === 'synthesize' ? f.once.playOnce('saved', 'pocket') : checking
    assert.equal(f.once.busy(), true)
    f.once.stop()
    resume(stage === 'synthesize' ? voice() : ready())
    await pending
    assert.equal(f.once.view().state, 'idle')
    assert.equal(f.once.busy(), false)
    assert.equal(f.sink.trace.length, 0)
  }
})

test('Stop silences an in-progress replay and ignores late playback confirmation', async t => {
  let start!: (id: string) => void
  const playing = new Promise<string>(resolve => { start = resolve })
  const { once, sink, store } = fixture(t, { auto: false, onReady: start })
  await once.hear('saved')
  const pending = once.playOnce('saved', 'pocket')
  const id = await playing
  sink.transition(id, 'started')
  once.stop()
  assert.equal(sink.liveHandles + sink.liveListeners, 0)
  sink.transition(id, 'finished')
  await pending
  assert.deepEqual(sink.trace.map(e => e.status), ['started', 'stopped'])
  assert.equal(store.readPlayback('scene').at(-1)?.status, 'stopped')
})
