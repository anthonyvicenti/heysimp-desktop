import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { test } from 'node:test'
import type { AudioClip, Availability, PlaybackDriver, PlaybackEvent, PlaybackId } from '../contracts/index.ts'
import { createAudioSink, createMutedSink } from './index.ts'

const clip: AudioClip = { format: 'wav', bytes: new Uint8Array([1, 2, 3]) }
const a: PlaybackId = { playbackId: 'A', generation: 1, sceneId: 'room', turnId: 'one' }
const b = { ...a, playbackId: 'B', turnId: 'two' }
type Handle = Awaited<ReturnType<PlaybackDriver['prepare']>>
type Report = Parameters<Handle['start']>[0]

function harness() {
  const abort = new AbortController()
  const log: string[] = []
  const events: PlaybackEvent[] = []
  const emit = (event: PlaybackEvent) => {
    events.push(event)
    log.push(event.playbackId + ' ' + (event.status === 'failed' ? event.reason : event.status))
  }
  const reports: Report[] = []
  const prepared: AbortSignal[] = []
  let status: Availability['status'] = 'ready'
  let live = 0
  let listeners = 0
  let resume!: () => void
  const driver: PlaybackDriver = {
    async prepare(input, signal) {
      assert.equal(input, clip)
      prepared.push(signal)
      await new Promise<void>(done => { resume = done })
      live++
      let started = false
      return {
        start(report) {
          started = true
          listeners++
          reports.push(report)
        },
        stop() { log.push('silence') },
        dispose() {
          if (started) listeners--
          live--
          log.push('dispose')
        },
      }
    },
  }
  const output = createAudioSink(driver, 'headphones', () => ({
    destination: { id: 'headphones', kind: 'device' }, status, reason: 'Selected headphones',
  }))
  const play = (key = a) => output.play(key, clip, abort.signal, emit)
  function clean() {
    assert.equal(live, 0)
    assert.equal(listeners, 0)
    assert.equal(getEventListeners(abort.signal, 'abort').length, 0)
  }
  return {
    abort, output, log, events, emit, reports, prepared, play, clean, driver,
    remove() { status = 'unavailable' },
    async ready() { resume(); await Promise.resolve() },
  }
}

test('driver confirms one start and one completion despite duplicate reports', async () => {
  const h = harness()
  const playing = h.play()
  await h.ready()
  assert.deepEqual(h.log, [])
  h.reports[0]('started')
  h.reports[0]('started')
  assert.deepEqual(h.log, ['A started'])
  h.reports[0]('finished')
  h.reports[0]('finished')
  await playing
  assert.deepEqual(h.log, ['A started', 'dispose', 'A finished'])
  h.clean()
})

test('already canceled output never prepares', async () => {
  const h = harness()
  h.abort.abort()
  await h.play()
  assert.deepEqual(h.log, ['A stopped'])
  assert.equal(h.prepared.length, 0)
  h.clean()
})

test('Stop before preparation settles promptly and disposes a late handle without starting', async () => {
  const h = harness()
  const playing = h.play()
  h.output.stop('A')
  h.output.stop('A')
  assert.ok(h.prepared[0].aborted)
  await playing
  assert.deepEqual(h.log, ['A stopped'])
  await h.ready()
  assert.deepEqual(h.log, ['A stopped', 'dispose'])
  assert.equal(h.reports.length, 0)
  h.clean()
})

test('abort silences and confirms the exact playback synchronously, even before a repeated Stop', async () => {
  const h = harness()
  const playing = h.play()
  await h.ready()
  h.reports[0]('started')
  h.abort.abort()
  assert.deepEqual(h.log, ['A started', 'silence', 'dispose', 'A stopped'])
  assert.deepEqual(h.events.at(-1), { ...a, status: 'stopped' })
  h.output.stop('A')
  h.reports[0]('finished')
  await playing
  assert.equal(h.events.length, 2)
  h.clean()
})

test('replacement B survives a delayed completion and a delayed Stop from A', async () => {
  const h = harness()
  const first = h.play()
  await h.ready()
  h.reports[0]('started')
  const second = h.play(b)
  await h.ready()
  h.reports[1]('started')
  h.reports[0]('finished')
  h.output.stop('A')
  assert.equal(h.prepared[1].aborted, false)
  h.reports[1]('finished')
  await Promise.all([first, second])
  assert.deepEqual(h.log, ['A started', 'silence', 'dispose', 'A stopped', 'B started', 'dispose', 'B finished'])
  h.clean()
})

test('unavailable or mismatched device never falls back to speakers', async () => {
  const h = harness()
  h.remove()
  await h.play()
  const mismatched = createAudioSink(h.driver, 'headphones', () => ({
    destination: { kind: 'device', id: 'speakers' }, status: 'ready', reason: 'Default output',
  }))
  assert.equal(mismatched.availability().status, 'unavailable')
  await mismatched.play(b, clip, h.abort.signal, h.emit)
  assert.equal(h.prepared.length, 0)
  assert.deepEqual(h.log, ['A unavailable', 'B unavailable'])
  h.clean()
})

test('removing the selected output during preparation prevents start', async () => {
  const h = harness()
  const playing = h.play()
  h.remove()
  await h.ready()
  await playing
  assert.equal(h.reports.length, 0)
  assert.deepEqual(h.log, ['silence', 'dispose', 'A output-lost'])
  h.clean()
})

test('removing the output during playback reports output loss without finishing', async () => {
  const h = harness()
  const playing = h.play()
  await h.ready()
  h.reports[0]('started')
  h.remove()
  h.reports[0]('output-lost')
  h.reports[0]('finished')
  await playing
  assert.deepEqual(h.log, ['A started', 'silence', 'dispose', 'A output-lost'])
  h.clean()
})

test('unconfirmed start cannot count as heard and preparation errors settle', async () => {
  const h = harness()
  const playing = h.play()
  await h.ready()
  h.reports[0]('finished')
  await playing
  const failed = createAudioSink({ async prepare() { throw Error('unavailable') } })
  await failed.play(b, clip, h.abort.signal, h.emit)
  assert.deepEqual(h.log, ['silence', 'dispose', 'A failed', 'B failed'])
  h.clean()
})

test('muted sink records only playback IDs and transitions with zero live handles', async () => {
  const h = harness()
  const muted = createMutedSink()
  await muted.play(a, clip, h.abort.signal, h.emit)
  assert.deepEqual(muted.trace, [{ playbackId: 'A', status: 'started' }, { playbackId: 'A', status: 'finished' }])
  assert.equal(muted.liveHandles, 0)
  assert.equal(muted.liveListeners, 0)
  h.clean()
})

test('controlled muted sink supports deferred start, failure and a late ignored event', async () => {
  const h = harness()
  let ready!: (id: string) => void
  const next = new Promise<string>(done => { ready = done })
  const muted = createMutedSink({ auto: false, onReady: ready })
  const playing = muted.play(a, clip, h.abort.signal, h.emit)
  const playbackId = await next
  assert.deepEqual(h.events, [])
  muted.transition(playbackId, 'started')
  muted.transition(playbackId, 'failed')
  muted.transition(playbackId, 'finished')
  await playing
  assert.deepEqual(h.log, ['A started', 'A failed'])
  assert.equal(muted.liveHandles, 0)
  assert.equal(muted.liveListeners, 0)
  h.clean()
})
