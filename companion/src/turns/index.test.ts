import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  fixtureBudget, type AudioSink, type Category, type Exchange, type PlaybackEvent, type Recovery,
  type Result, type Scene, type TurnEvent, type Voice, type Writer, type WriterBinding,
} from '../contracts/index.ts'
import { createTurnController, type TurnOptions } from './index.ts'

const binding: WriterBinding = {
  id: 'pen', mode: 'fresh', destination: { id: 'pc', kind: 'device' },
  firstSequence: 1, transfer: { kind: 'none' },
}
const send = { sceneId: 's', text: 'Hello' }
const exact = '  *Iris listens.*\n\n🌊 Yes!  '
const success = { ok: true, value: exact } as const
const clip = { ok: true, value: { format: 'wav', bytes: new Uint8Array([1]) } } as const

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function setup() {
  const log: string[] = []
  const events: TurnEvent[] = []
  const playback: PlaybackEvent[] = []
  const pairs: Exchange[] = []
  const scene: Scene = {
    character: { id: 'iris', role: 'Keeper', opening: 'Hi', name: 'Iris' },
    id: 's', title: 'Sea', writer: binding, revision: 1, generation: 0,
    pins: [], draft: '', exchanges: pairs,
  }
  const pending = new Map<string, Recovery>()
  function read(sceneId: string): Recovery {
    return pending.get(sceneId) ?? { state: 'none' }
  }
  let generation = 0
  let count = 0
  const run: {
    voiceOn: boolean
    denied: Category | ''
    fault: string
    writer: () => Promise<Result<string>>
    voice: () => ReturnType<Voice['render']>
    output: AudioSink['play']
  } = {
    voiceOn: true,
    denied: '',
    fault: '',
    writer: async (): Promise<Result<string>> => success,
    voice: async (): ReturnType<Voice['render']> => clip,
    output: async (key, _clip, _signal, emit) => {
      emit({ ...key, status: 'started' })
      emit({ ...key, status: 'finished' })
    },
  }

  const store: TurnOptions['store'] = {
    readScene() { return { ...scene, generation } },
    beginTurn(ref, text) {
      log.push('begin')
      pending.set(ref.sceneId, { state: 'draft', ref, text })
    },
    markDispatched(ref) {
      log.push('dispatch')
      const recovery = read(ref.sceneId)
      assert.equal(recovery.state, 'draft')
      pending.set(ref.sceneId, { state: 'uncertain', ref, text: recovery.text })
      if (run.fault === 'dispatch') throw Error('lost write acknowledgment')
    },
    stageReply(ref, reply) {
      log.push('stage')
      if (run.fault === 'stage') throw Error('disk full')
      const recovery = read(ref.sceneId)
      assert.equal(recovery.state, 'uncertain')
      pending.set(ref.sceneId, { state: 'staged', ref, text: recovery.text, reply })
      if (run.fault === 'stage-ack') throw Error('lost stage acknowledgment')
    },
    finishTurn(ref) {
      log.push('commit')
      if (run.fault === 'commit') throw Error('disk full')
      const recovery = read(ref.sceneId)
      assert.equal(recovery.state, 'staged')
      const exchange = { turnId: ref.turnId, sequence: pairs.length + 1, user: recovery.text,
        assistant: recovery.reply, speaker: 'Iris', writerId: 'pen' }
      pairs.push(exchange)
      pending.set(ref.sceneId, { state: 'committed', ref, exchange })
      if (run.fault === 'ack') throw Error('lost commit acknowledgment')
      return exchange
    },
    reconcile: read,
    cancelTurn() { log.push('cancel'); generation++ },
    readPreferences() { return { localOnly: true, voice: run.voiceOn ? { mode: 'on', voiceId: 'v' } : { mode: 'off' } } },
    readGrants() { return [] },
    recordPlayback(event) { playback.push(event) },
  }
  const writer: Writer = {
    id: 'pen', mode: 'fresh', budget: fixtureBudget,
    route: { capability: 'writer', destination: binding.destination, categories: ['text', 'character', 'pins'] },
    async reply() { log.push('write'); return run.writer() },
  }
  const voice: Voice = {
    id: 'v', route: { capability: 'voice', destination: binding.destination, categories: ['speech'] },
    async render({ text }) { assert.equal(text, exact); log.push('render'); return run.voice() },
  }
  const sink: AudioSink = {
    route: { capability: 'playback', destination: binding.destination, categories: ['audio'] },
    async play(...args) { log.push('play'); await run.output(...args) },
    stop(key) { log.push('stop-' + key) },
  }
  const options: TurnOptions = {
    store, writer: () => writer, voice: () => voice, sink, id: () => String(++count),
    context: { build: ({ text, signal }) => ({
      ok: true, mode: 'fresh', revision: 1, binding, units: 8, categories: ['text', 'character'],
      request: { text, signal, history: [], character: { ...scene.character, pins: ['door'] } },
    }) },
    policy: { decide: route => route.categories.some(category => category === run.denied)
      ? { ...route, allowed: false, reason: 'revoked' } : { ...route, allowed: true } },
    emit(event) { events.push(event); log.push(event.stage) },
  }
  return { log, events, playback, pairs, run, options, control: createTurnController(options), advance: () => generation++ }
}

test('commit precedes speech', async () => {
  const { control, log, playback, pairs } = setup()
  await control.send(send)
  assert.deepEqual(log, ['begin', 'draft', 'writing', 'dispatch', 'write', 'stage', 'commit', 'saved',
    'synthesizing', 'render', 'play', 'playing', 'saved'])
  assert.deepEqual(playback.map(e => e.status), ['started', 'finished'])
  assert.equal(pairs[0].assistant, exact)
})

test('voice refusal preserves text', async () => {
  const { control, run, log, pairs, events } = setup()
  run.denied = 'speech'
  await control.send(send)
  assert.equal(events.at(-1)?.stage, 'speech-failed')
  assert.equal(events.at(-1)?.reason, 'revoked')
  assert.equal(pairs[0].assistant, exact)
  assert.equal(log.includes('render'), false)
})

test('Stop ignores an uncooperative writer and its cleanup cannot clear another send', async () => {
  const { control, run, log, pairs } = setup()
  const old = deferred<Result<string>>()
  const next = deferred<Result<string>>()
  run.writer = () => old.promise
  const first = control.send(send)
  control.stop()
  run.writer = () => next.promise
  const second = control.send({ ...send, text: 'B' })
  old.resolve({ ok: true, value: 'late' })
  await first
  await control.send(send)
  next.resolve(success)
  await second
  assert.equal(log.filter(s => s === 'write').length, 2)
  assert.deepEqual(pairs.map(p => p.user), ['B'])
})

test('double Send dispatches once', async () => {
  const { control, log, pairs } = setup()
  await Promise.all([control.send(send), control.send(send)])
  assert.equal(log.filter(s => s === 'write').length, 1)
  assert.equal(pairs.length, 1)
})

for (const fault of ['stage', 'stage-ack', 'commit', 'ack']) {
  test('save retry makes zero additional writer calls after ' + fault, async () => {
    const { control, run, log, options, events, pairs } = setup()
    run.fault = fault
    run.voiceOn = false
    await control.send(send)
    assert.equal(events.at(-1)?.stage, fault === 'stage' ? 'unsaved' : fault === 'ack' ? 'saved' : 'staged')
    assert.equal(events.at(-1)?.reply, exact)
    const fresh = createTurnController(options)
    assert.equal(fresh.recover('s').state, fault === 'stage' ? 'uncertain' : fault === 'ack' ? 'committed' : 'staged')
    run.fault = ''
    const retry = fault === 'stage' ? control : fresh
    await retry.retrySave(events[0].ref)
    await retry.retrySave(events[0].ref)
    assert.equal(log.filter(s => s === 'write').length, 1)
    assert.deepEqual(pairs.map(p => p.assistant), [exact])
    assert.equal(log.includes('render'), false)
  })
}

test('denied actual pins omitted from the context declaration prevent dispatch', async () => {
  const { control, run, log } = setup()
  run.denied = 'pins'
  await control.send(send)
  assert.equal(control.recover('s').state, 'draft')
  assert.deepEqual(log, ['begin', 'draft', 'failed'])
})

test('lost dispatch acknowledgment leaves uncertainty without a blind second call', async () => {
  const { control, run, log } = setup()
  run.fault = 'dispatch'
  await control.send(send)
  assert.equal(control.recover('s').state, 'uncertain')
  assert.deepEqual(log, ['begin', 'draft', 'writing', 'dispatch', 'uncertain'])
})

test('empty replies are never staged', async () => {
  const { control, run, events, pairs } = setup()
  run.writer = async () => ({ ok: true, value: '   ' })
  await control.send(send)
  assert.equal(events.at(-1)?.reason, 'empty')
  assert.equal(pairs.length, 0)
})

for (const change of ['stop', 'generation', 'grant']) {
  test('synthesis completion cannot start output after a change to ' + change, async () => {
    const { control, run, advance, log, pairs } = setup()
    const waiting = deferred<void>()
    const resume = deferred<void>()
    run.voice = async () => { waiting.resolve(); await resume.promise; return clip }
    const sending = control.send(send)
    await waiting.promise
    if (change === 'stop') control.stop()
    if (change === 'generation') advance()
    if (change === 'grant') run.denied = 'audio'
    resume.resolve()
    await sending
    assert.equal(log.includes('play'), false)
    assert.equal(pairs.length, 1)
  })
}

test('Stop targets one playback, drops late finish and allows a speech-only replay', async () => {
  const { control, playback, run, log, pairs } = setup()
  const waiting = deferred<void>()
  const resume = deferred<void>()
  const original = run.output
  run.output = async (key, _clip, signal, emit) => {
    emit({ ...key, status: 'started' })
    signal.addEventListener('abort', () => emit({ ...key, status: 'stopped' }), { once: true })
    waiting.resolve()
    await resume.promise
    emit({ ...key, status: 'finished' })
  }
  const sending = control.send(send)
  await waiting.promise
  control.stop()
  assert.ok(log.includes('stop-' + playback[0].playbackId))
  run.output = original
  await control.replay('s', pairs[0].turnId)
  resume.resolve()
  await sending
  assert.equal(log.filter(s => s === 'write').length, 1)
  assert.deepEqual(playback.map(e => e.status), ['started', 'stopped', 'started', 'finished'])
})

test('saving in scene B leaves the unsaved reply in A copyable and retriable', async () => {
  const { control, run, pairs, log } = setup()
  run.fault = 'stage'
  await control.send(send)
  run.fault = ''
  await control.send({ sceneId: 'B', text: 'From B' })
  const held = control.getUnsaved('s')
  assert.ok(held)
  assert.equal(held.reply, exact)
  await control.retrySave(held.ref)
  assert.deepEqual(pairs.map(p => p.user), ['From B', 'Hello'])
  assert.equal(log.filter(s => s === 'write').length, 2)
  assert.equal(control.getUnsaved('s'), undefined)
})

test('an async playback log failure stops an uncooperative sink and preserves committed text', async () => {
  const { control, options, run, log, pairs, events } = setup()
  options.store.recordPlayback = () => { throw Error('disk full') }
  run.output = async (key, _clip, _signal, emit) => {
    queueMicrotask(() => emit({ ...key, status: 'started' }))
    await new Promise<void>(() => {})
  }
  await control.send(send)
  assert.equal(events.at(-1)?.reason, 'playback-log-failed')
  assert.equal(log.filter(s => s.startsWith('stop-')).length, 1)
  assert.equal(pairs[0].assistant, exact)
})
