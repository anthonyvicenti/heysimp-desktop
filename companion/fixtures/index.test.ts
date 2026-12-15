import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ActivityEvent, PlaybackEvent } from '../src/contracts/index.ts'
import {
  assertCounts, assertFields, assertTerminal, assertUnique, clock, commerceEvents, deferred, fakeActivity,
  fakeReceipt, fakeSession, fakeSink, fakeStore, fakeTransport, fakeVoice, fakeWriter, forbidden, harbor,
  orchard, outcome, setup, spy, validateOutcomes, validateSetup, wav,
} from './index.ts'

test('the twenty goldens reject duplicate cases, bad counts and setup drift', () => {
  const cases = Array.from({ length: 20 }, (_, i) => outcome('A' + String(i + 1).padStart(2, '0')))
  validateOutcomes(cases)
  assert.throws(() => validateOutcomes([...cases, cases[0]]))
  cases[0].counts.plays = -1
  assert.throws(() => validateOutcomes(cases))
  assert.throws(() => assertCounts('A01', cases[0].counts))
  assert.throws(() => validateSetup({ ...setup, version: 999 }))
  assert.throws(() => validateSetup({ ...setup, pins: [] }))
  assert.match(harbor.turns[0].user, /🌊\n\n/)
  assert.equal(orchard.turns.length, 0)
})

test('only field names survive an approved synthetic call and extra session fields fail', async () => {
  const calls = spy()
  const session = fakeSession('South', calls)
  const line = { text: 'SYNTHETIC_MARKER', signal: new AbortController().signal }
  const extra = { ...line, metadata: true }
  assert.throws(() => assertFields(extra, ['text', 'signal']))
  await assert.rejects(session.reply(extra), /Session accepts/)
  assert.ok((await session.reply(line)).ok)
  assert.equal(calls.calls, 1)
  assert.deepEqual(calls.fields, [['signal', 'text']])
  assert.ok(!JSON.stringify(calls).includes(line.text))
})

test('unplanned traffic fails, including calls whose errors the consumer catches', async () => {
  const guard = forbidden()
  const { transport, spy } = fakeTransport(guard.transport)
  const input = { path: '/', method: 'GET' as const, maxBytes: 4, signal: new AbortController().signal }
  await assert.rejects(transport(input), /Unexpected remoteCalls/)
  assert.equal(spy.calls, 1)
  assert.equal(guard.counts.remoteCalls, 1)
  await assert.rejects(fakeTransport().transport(input), /Unexpected/)
  const local = fakeTransport(async () => ({ status: 200, bytes: new Uint8Array(4) }))
  assert.equal((await local.transport(input)).bytes.length, 4)
})

test('cancellation before dispatch or after a reply is resolved has distinct delivery certainty', async () => {
  for (const late of [false, true]) {
    const controller = new AbortController()
    if (!late) controller.abort()
    const gate = deferred<string>()
    const calls = spy()
    const pending = fakeWriter(gate.promise, calls).reply({
      character: { ...setup.character, pins: [] }, history: [], text: harbor.turns[0].user, signal: controller.signal,
    })
    gate.resolve(harbor.turns[0].assistant)
    controller.abort()
    assert.deepEqual(await pending, { ok: false, reason: 'canceled', delivery: late ? 'delivered' : 'unsent' })
    assert.equal(calls.calls, late ? 1 : 0)
  }
})

test('a muted sink has exactly one terminal status after Stop and ignores late completion', async () => {
  for (const action of ['abort', 'stop', 'finish']) {
    const controller = new AbortController()
    const signal = controller.signal
    const gate = deferred<void>()
    const sink = fakeSink(gate.promise)
    const voice = fakeVoice()
    const result = await voice.render({ text: 'Hello', voiceId: voice.id, signal })
    assert.ok(result.ok)
    assert.deepEqual(result.value.bytes, wav())
    const events: PlaybackEvent[] = []
    const id = { sceneId: 'a', turnId: 't', playbackId: 'p', generation: 1 }
    const pending = sink.play(id, result.value, signal, event => events.push(event))
    sink.stop('unrelated')
    if (action === 'abort') controller.abort()
    if (action === 'stop') sink.stop('p')
    if (action === 'finish') gate.resolve()
    await pending
    gate.resolve()
    assertTerminal(events, action === 'finish' ? 'finished' : 'stopped')
    assert.throws(() => assertTerminal([...events, events[1]], 'stopped'))
  }
})

test('replaying launcher steps yields the same trace and a repeated accepted event fails', () => {
  function replay() {
    const time = clock()
    const accepted: ActivityEvent[] = []
    const trace = []
    for (const step of fakeActivity()) {
      time.advance(step.atMs - time.now())
      if (step.event) {
        if (step.event.expiresAt > time.now()) accepted.push(step.event)
        trace.push([time.now(), step.event.id])
      } else trace.push([time.now(), step.action])
    }
    assert.throws(() => assertUnique(accepted), /Repeated occurrence/)
    assertUnique(accepted.slice(0, -1))
    return trace
  }
  assert.deepEqual(replay(), replay())
  assert.equal(commerceEvents.at(-1)?.atMs, 501)
  assert.deepEqual([0, 1, 2, 3].map(i => fakeReceipt(i).rights), ['preview', 'full', 'full', 'unavailable'])
})

test('draft fixture refuses cross-scene reads', () => {
  const store = fakeStore({
    id: harbor.id, title: harbor.title, character: { ...setup.character, id: 'iris' }, pins: [],
    writer: null, revision: 0, generation: 0, draft: '', exchanges: [],
  })
  store.saveDraft(harbor.id, harbor.turns[0].user)
  assert.equal(store.readScene(harbor.id).draft, harbor.turns[0].user)
  assert.throws(() => store.readScene(orchard.id))
})
