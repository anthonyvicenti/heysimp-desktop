import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deferred } from '../../fixtures/index.ts'
import { activityAudio, type ActivityLine } from './activity.ts'

test('a question interrupts preparation, a late completion never interrupts a new line, and Stop cancels playback', async () => {
  const requests: { line: ActivityLine; signal: AbortSignal; finish(): void }[] = []
  const speaker = activityAudio((line, signal) => {
    const pause = deferred<void>()
    requests.push({ line, signal, finish: () => pause.resolve() })
    return pause.promise
  }, () => 10)
  const line = { kind: 'reaction', runId: 'r', snapshotId: 's', revision: 1, playbackId: 'a',
    expiresAt: 5000, caption: 'Watch!', valid: () => true } as const
  const first = speaker.speak(line)
  const second = speaker.speak({ ...line, playbackId: 'b', kind: 'question' })
  assert.equal(requests[0].signal.aborted, true)
  requests[0].finish()
  assert.equal(await first, false)
  assert.equal(await speaker.speak(line), false)
  assert.equal(requests[1].line.valid(), true)
  speaker.stop()
  assert.equal(requests[1].signal.aborted, true)
  requests[1].finish()
  assert.equal(await second, false)
  assert.equal(requests.length, 2)
  assert.equal(speaker.kind, undefined)
})

test('expired and muted lines begin no preparation', async () => {
  const speaker = activityAudio(async () => assert.fail('Unexpected audio'), () => 2)
  const line = { kind: 'reaction', runId: 'r', snapshotId: 's', revision: 2, playbackId: 'a',
    expiresAt: 2, caption: 'Late', valid: () => true } as const
  assert.equal(await speaker.speak(line), false)
  assert.equal(await speaker.speak({ ...line, expiresAt: 200, valid: () => false }), false)
})
