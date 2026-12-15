import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createResearchHost, scenarios, scoreTrace } from './index.ts'

test('each task has reproducible starting data with two characters, scenes and similar stories', () => {
  assert.equal(scenarios.length, 10)
  assert.equal(new Set(scenarios.map(s => s.id)).size, 10)
  for (const { id } of scenarios) {
    const seed = createResearchHost(id).view()
    assert.deepEqual(seed, createResearchHost(id).view())
    assert.equal(seed.characters?.length, 2)
    assert.equal(seed.scenes.length, 2)
    assert.deepEqual(seed.writers.filter(w => w.kind === 'story').map(w => w.label), ['Harbor · East', 'Harbor · West'])
    assert.equal(seed.installs?.length, id === 'offline-preview' ? 0 : 1)
  }
})

function rehearse(id: string) {
  const host = createResearchHost(id)
  const { act, record, view } = host
  const send = () => act({ type: 'send', text: 'Is the lamp lit?' })
  switch (id) {
    case 'offline-preview':
      act({ type: 'sample' })
      send()
      assert.equal(view().sample?.length, 1)
      act({ type: 'closeSample' })
      assert.equal(view().sample, undefined)
      break
    case 'local-writer':
      act({ type: 'checkDevices' })
      act({ type: 'selectWriter', choiceId: 'device' })
      send()
      record('reply', 'commit')
      break
    case 'private-typing':
      act({ type: 'draft', text: 'A private line.' })
      act({ type: 'selectScene', sceneId: 'orchard' })
      assert.equal(view().scene?.draft, '')
      act({ type: 'selectScene', sceneId: 'harbor' })
      assert.equal(view().scene?.draft, 'A private line.')
      break
    case 'voice-interruption':
      act({ type: 'replay', turnId: 'prior' })
      act({ type: 'stop' })
      record('silent', 'textRetained')
      break
    case 'missing-voice':
      assert.equal(view().voices.find(v => v.id === 'paid')?.availability.status, 'absent')
      record('missingVoice')
      act({ type: 'selectVoice', voice: { mode: 'off' } })
      send()
      record('reply', 'commit')
      break
    case 'share-setup':
      // Future sharing and external-launch observations have no I2 action of their own.
      record('shareReview', 'publicFields', 'portableFile')
      break
    case 'switch-stories':
      act({ type: 'previewSwitch', writerId: 'east', transfer: { kind: 'none' } })
      act({ type: 'confirmSwitch', writerId: 'east' })
      send()
      record('reply', 'commit')
      break
    case 'external-watcher':
      record('externalStart', 'watchVisible')
      act({ type: 'stop' })
      record('stopConfirmed', 'lateIgnored')
      break
    case 'save-failure':
      send()
      record('delayed', 'reply', 'saveFailed')
      act({ type: 'retrySave', turnId: 'pending' })
      record('commit')
      break
    case 'reconnect':
      send()
      record('disconnected', 'uncertain', 'reconnect')
      act({ type: 'checkSession', turnId: 'pending' })
      record('reply', 'commit')
      break
    default: throw Error('Missing script')
  }
  return host.events
}

test('correct trace passes each scripted rehearsal and every forbidden effect fails', () => {
  for (const scenario of scenarios) {
    const events = rehearse(scenario.id)
    const metrics = { recovered: scenario.recovery, firstReadableMs: events.includes('reply') ? 1200 : undefined }
    const result = scoreTrace(scenario.id, events, metrics)
    assert.equal(result.passed, true, scenario.id)
    assert.equal(result.firstReadableMs, metrics.firstReadableMs ?? null)
    for (const effect of scenario.forbidden) {
      assert.equal(scoreTrace(scenario.id, [...events, effect], metrics).passed, false)
    }
  }
})

test('unexpected send fails the scenario, including a wrong destination or duplicated dispatch', () => {
  const id = 'offline-preview'
  const result = scoreTrace(id, [...rehearse(id), 'remoteSend'], { mode: 'integrated' })
  assert.equal(result.passed, false)
  assert.equal(result.wrongDestination, true)
  assert.equal(scoreTrace('local-writer', [...rehearse('local-writer'), 'deviceSend']).passed, false)
  assert.equal(scoreTrace('save-failure', rehearse('save-failure')).passed, false)
  assert.equal(scoreTrace(id, rehearse(id), { unexpectedSound: true }).passed, false)
  assert.equal(scoreTrace(id, rehearse(id), { hints: 1 }).unaided, false)
})

test('simulation cannot mark a manual task passed', () => {
  const id = 'offline-preview'
  for (const mode of ['simulated', 'integrated'] as const) {
    assert.equal(scoreTrace(id, rehearse(id), { mode }).manual, 'pending')
  }
  // @ts-expect-error A manual run requires a distinct record.
  assert.throws(() => scoreTrace(id, rehearse(id), { mode: 'manual' }), /separate device scorecard/)
})
