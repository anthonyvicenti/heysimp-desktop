import assert from 'node:assert/strict'
import { copyFileSync, writeFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { createMutedSink } from '../../src/audio/index.ts'
import { rig, model } from '../voice/rig.ts'
import { press } from './setup.ts'

export async function speaking(bundled = false) {
  const f = rig()
  const sink = createMutedSink({ auto: false, onReady: (id) => sink.transition(id, 'started') })
  const app = f.launch(bundled, { sink })
  const current = () => app.view().modules!.run!
  const check = { game: 'hearthstone', mode: 'solo', locale: 'en', patch: 'local' }
  async function localBoardOptions() {
    await press(app, 'Start')
    assert.equal(app.doc.querySelector('.module-shelf input, .module-shelf select'), null)
    await press(app, 'Use this PC')
    const advanced = Array.from(app.doc.querySelectorAll<HTMLElement>('.module-shelf summary'))
      .find(item => item.textContent === 'Advanced options')
    assert.ok(advanced?.parentElement && !advanced.parentElement.hasAttribute('open'))
    advanced.click()
    await press(app, 'Check local models')
  }
  try {
    await f.configure(app)
    app.type('private-marker')
    await press(app, 'Library')
    copyFileSync('examples/match/battlegrounds.heymod', f.archive)
    await press(app, 'Import a file')
    await press(app, 'Install')
    await localBoardOptions()
    await app.act({
      type: 'live',
      action: { type: 'choose', input: 'sample', model, speech: true, persona: true },
    })
    const { runId } = current()
    assert.equal(current().status, 'pending')
    assert.ok(current().routes?.some((r) => r.operation === 'voice'))
    f.service.reply = async (body) => {
      assert.doesNotMatch(body, /private-marker|images/)
      return 'Right there with you!'
    }
    await app.act({ type: 'module', action: { type: 'allow', runId, mode: 'company', goal: 'Top four' } })
    for (let n = 0; n < 3; n++) await app.act({ type: 'module', action: { type: 'next', runId } })
    for (let i = 0; i < 12 && !sink.trace.length; i++) await setImmediate()
    assert.equal(current().caption, 'Right there with you!')
    assert.equal(app.view().activityPlayback?.status, 'started')
    await app.act({ type: 'module', action: { type: 'revoke', runId } })
    await setImmediate()
    assert.equal(sink.liveHandles, 0)
    assert.deepEqual(
      sink.trace.map((e) => e.status),
      ['started', 'stopped'],
    )
    assert.equal(f.calls('/api/chat'), 1)
    assert.equal(f.calls('/tts'), 1)
    assert.equal(app.view().scene?.draft, 'private-marker')
    await localBoardOptions()
    await app.act({
      type: 'live',
      action: { type: 'choose', input: 'sample', model, speech: false, persona: false },
    })
    const id = current().runId
    await app.act({ type: 'module', action: { type: 'allow', runId: id, mode: 'review', goal: '' } })
    for (let n = 0; n < 3; n++) await app.act({ type: 'module', action: { type: 'next', runId: id } })
    await app.act({ type: 'module', action: { type: 'finish', runId: id } })
    await app.act({ type: 'module', action: { type: 'askOpen', runId: id } })
    const snap = current().pinned!
    await app.act({
      type: 'module',
      action: {
        type: 'ask',
        runId: id,
        snapshotId: snap.snapshotId,
        revision: snap.revision,
        question: 'What changed?',
      },
    })
    assert.ok(current().caption)
    assert.equal(f.calls('/api/chat'), 1)
    return {
      journey: 'T11',
      advice: 1,
      voice: 1,
      clips: sink.trace.map((e) => e.status),
      handles: sink.liveHandles,
      notes: 'dated',
    }
  } finally {
    await app.close()
    f.clean()
  }
}
