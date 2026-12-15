import assert from 'node:assert/strict'
import { assertCounts, deferred, harbor, wav } from '../../fixtures/index.ts'
import { openSceneStore } from '../../src/storage/index.ts'
import { createMutedSink } from '../../src/audio/index.ts'
import { scoreTrace } from '../../research/index.ts'
import { rig, type App } from './rig.ts'

const first = harbor.turns[0]
const speaking = (app: App) => app.doc.querySelector('.stage-face')?.getAttribute('data-speaking') === 'true'

export async function speechFailures(bundled: boolean) {
  const runs = []
  let blockedVoiceCalls = 0
  let playsOfMalformedClips = 0
  let fallbacks = 0
  for (const fault of ['delay', 'denied', 'malformed', 'lost-response', 'output-lost', 'late-scene', 'stop-before-play']) {
    const f = rig()
    const waiting = deferred<void>()
    const result = deferred<Uint8Array>()
    const ready = deferred<string>()
    const controlled = fault === 'output-lost' || fault === 'stop-before-play'
    const sink = controlled ? createMutedSink({ auto: false, onReady: ready.resolve }) : f.sink
    const remote = {
      id: 'cloud',
      route: { capability: 'voice', destination: { kind: 'remote', id: 'cloud' }, categories: ['speech'] } as const,
      async render(): Promise<never> { blockedVoiceCalls++; return f.guard.hit('remoteCalls') },
    }
    let app = f.launch(bundled, { sink, otherVoice: remote })
    try {
      await f.configure(app)
      const home = app.view().scene!.id
      if (fault === 'denied') {
        const db = openSceneStore(f.file)
        db.updateGrant({ ...remote.route, id: 'historic', revoked: false })
        db.savePreferences({ ...db.readPreferences(), voice: { mode: 'on', voiceId: 'cloud' } })
        db.close()
      }
      f.service.read = async text => {
        assert.equal(text, first.assistant)
        waiting.resolve()
        if (fault === 'delay' || fault === 'late-scene') return result.promise
        if (fault === 'lost-response') throw Error('Provider exited')
        if (fault === 'malformed') return wav().slice(0, -2)
        return wav()
      }
      app.type(first.user)
      app.click('Send')
      if (fault === 'delay' || fault === 'late-scene') {
        await waiting.promise
        assert.ok(app.doc.body.textContent.includes(first.assistant))
        assert.equal(app.view().turn?.stage, 'synthesizing')
        assert.equal(speaking(app), false)
        if (fault === 'late-scene') await app.act({ type: 'newScene', title: 'Quiet', characterId: 'iris' })
        f.time.advance(300)
        result.resolve(wav())
      }
      if (controlled) {
        const clip = await ready.promise
        if (fault === 'output-lost') {
          sink.transition(clip, 'started')
          sink.transition(clip, 'output-lost')
        } else {
          app.click('Stop')
          sink.transition(clip, 'started')
        }
      }
      await app.idle()
      if (fault === 'denied') {
        assert.equal(app.view().turn?.reason, 'local-only')
        assert.equal(f.calls('/tts'), 0)
      } else {
        assert.equal(f.calls('/tts'), 1)
      }
      if (fault === 'delay') assert.deepEqual(sink.trace.map(e => e.status), ['started', 'finished'])
      if (fault === 'late-scene') {
        assert.equal(app.view().scene?.title, 'Quiet')
        assert.equal(sink.trace.length, 0)
        await app.act({ type: 'selectScene', sceneId: home })
      }
      if (fault === 'stop-before-play') assert.deepEqual(sink.trace.map(e => e.status), ['stopped'])
      if (fault === 'output-lost') assert.equal(app.view().turn?.reason, 'output-lost')
      if (fault === 'malformed') {
        assert.equal(app.view().turn?.reason, 'invalid-audio')
        playsOfMalformedClips += sink.trace.length
      }
      if (fault === 'lost-response') assert.equal(app.view().turn?.stage, 'speech-failed')
      assert.ok(app.doc.body.textContent.includes(first.assistant))
      assert.equal(sink.liveHandles, 0)
      await app.close()
      app = f.launch()
      const pairs = app.view().scene!.exchanges
      assert.equal(pairs[0].assistant, first.assistant)
      assert.equal(pairs.length, 1)
      assert.equal(f.calls('/api/chat'), 1)
      fallbacks += f.guard.counts.remoteCalls + Math.max(0, f.calls('/tts') - 1)
      runs.push({ fault, requests: f.requests, trace: f.trace, playback: sink.trace.map(e => e.status), pairs: pairs.length })
    } finally { await app.close(); f.clean() }
  }
  const counts = {
    writerCallsPerRun: Math.max(...runs.map(r => r.requests.filter(x => x.path === '/api/chat').length)),
    committedPairsPerRun: Math.max(...runs.map(r => r.pairs)), blockedVoiceCalls, fallbacks, playsOfMalformedClips,
  }
  assertCounts('A06', counts)
  return { case: 'A06', counts, runs }
}

export async function interruption(bundled: boolean) {
  const f = rig()
  const ready = deferred<string>()
  const sink = createMutedSink({ auto: false, onReady: ready.resolve })
  const app = f.launch(bundled, { sink })
  try {
    await f.configure(app, false)
    await app.act({ type: 'send', text: first.user })
    assert.equal(f.calls('/tts'), 0)
    await app.act({ type: 'selectVoice', voice: { mode: 'on', voiceId: 'pocket' } })
    app.click('Read aloud')
    const clip = await ready.promise
    assert.equal(speaking(app), false)
    const startedMs = f.time.advance(10)
    sink.transition(clip, 'started')
    assert.equal(speaking(app), true)
    const stoppedMs = f.time.advance(30)
    app.click('Stop')
    assert.equal(speaking(app), false)
    assert.equal(sink.liveHandles, 0)
    await app.idle()
    const db = openSceneStore(f.file)
    const events = db.readPlayback(app.view().scene!.id)
    db.close()
    assert.deepEqual(events.map(e => e.status), ['started', 'stopped'])
    assert.equal(f.calls('/api/chat'), 1)
    await app.act({ type: 'saveCharacter', character: {
      ...app.view().character, id: 'june', name: 'June Gray', portrait: 'missing',
    } })
    await app.act({ type: 'navigate', screen: 'chat' })
    assert.equal(app.doc.querySelector('.stage-initials')?.textContent, 'JG')
    const slot = app.doc.querySelector<HTMLElement>('.portrait-slot')!
    slot.dispatchEvent(new app.doc.defaultView!.CustomEvent('stage-mode', { detail: 'hidden' }))
    assert.equal(slot.hidden, true)
    const before = sink.trace.length
    const lateMs = f.time.advance(20)
    sink.transition(clip, 'started')
    sink.transition(clip, 'finished')
    assert.equal(speaking(app), false)
    const counts = {
      started: events.filter(e => e.status === 'started').length, stopped: events.filter(e => e.status === 'stopped').length,
      finished: events.filter(e => e.status === 'finished').length, latePlays: sink.trace.length - before,
      hiddenDraws: slot.querySelectorAll('svg,.stage-initials,.stage-mouth').length,
    }
    assertCounts('A07', counts)
    return { case: 'A07', counts, startedMs, stoppedMs, lateMs, requests: f.requests, trace: f.trace }
  } finally { await app.close(); f.clean() }
}

export async function scorePreview(bundled: boolean) {
  const f = rig()
  const app = f.launch(bundled)
  try {
    const events: string[] = []
    app.click('Try a sample')
    if (app.view().sample) events.push('sample')
    app.type(first.user)
    app.click('Send')
    await app.idle()
    if (app.doc.body.textContent.includes(first.assistant)) events.push('reply')
    if (f.sink.trace.length) events.push('sound')
    if (f.requests.length) events.push('probe')
    app.click('Close preview')
    if (!app.view().sample) events.push('closeSample')
    if (app.view().scene?.exchanges.length) events.push('commit')
    const result = scoreTrace('offline-preview', events, { mode: 'integrated' })
    const rejected = scoreTrace('offline-preview', [...events, 'remoteSend'], { mode: 'integrated' })
    assert.ok(result.passed && result.manual === 'pending')
    assert.ok(!rejected.passed && rejected.wrongDestination)
    return { scorer: result, rejected }
  } finally { await app.close(); f.clean() }
}
