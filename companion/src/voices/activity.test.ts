import test from 'node:test'
import assert from 'node:assert/strict'
import { deferred } from '../../fixtures/index.ts'
import type { PlaybackEvent, Voice } from '../contracts/index.ts'
import { activityAudio, type ActivityLine } from '../audio/activity.ts'
import { createMutedSink } from '../audio/index.ts'
import { activityVoice } from './activity.ts'

const line: ActivityLine = { runId: 'r', revision: 1, snapshotId: 's', playbackId: 'a', caption: 'That was close!',
  kind: 'reaction', expiresAt: 5000, valid: () => true }

function rig() {
  const wait = deferred<void>()
  const ready = deferred<void>()
  const events: PlaybackEvent[] = []
  const lines: string[] = []
  let permitted = true
  const voice: Voice = {
    id: 'chosen', route: { capability: 'voice', destination: { id: 'chosen', kind: 'device' }, categories: ['speech'] },
    async render({ text }) {
      lines.push(text)
      await wait.promise
      return { ok: true, value: { format: 'wav', bytes: Uint8Array.of(1, 2) } }
    },
  }
  const sink = createMutedSink({ auto: false, onReady() { ready.resolve() } })
  const audio = activityAudio(activityVoice({ voice, sink, allowed: () => permitted, emit: event => events.push(event) }), () => 1)
  return { audio, wait, ready, events, lines, sink, revoke() { permitted = false } }
}

test('muting or revoking during voice preparation leaves the caption alone and starts no playback', async () => {
  for (const mute of [true, false]) {
    const f = rig()
    const speaking = f.audio.speak(line)
    if (mute) f.audio.stop()
    else f.revoke()
    f.wait.resolve()
    await speaking
    assert.deepEqual(f.lines, [line.caption])
    assert.equal(f.events.length + f.sink.liveHandles, 0)
  }
})

test('one direct answer wins priority and Stop during playback closes all handles', async () => {
  const f = rig()
  const first = f.audio.speak(line)
  const question = f.audio.speak({ ...line, playbackId: 'b', kind: 'question', caption: 'One health.' })
  f.wait.resolve()
  await f.ready.promise
  f.sink.transition('b', 'started')
  assert.equal(await first, false)
  f.sink.transition('a', 'finished')
  assert.deepEqual(f.events.map(e => e.status), ['started'])
  f.revoke()
  f.audio.stop()
  await question
  assert.deepEqual(f.events.map(e => [e.playbackId, e.status]), [['b', 'started'], ['b', 'stopped']])
  assert.equal(f.sink.liveHandles + f.sink.liveListeners, 0)
})
