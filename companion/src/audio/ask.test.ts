import test from 'node:test'
import assert from 'node:assert/strict'
import { before, run } from '../../fixtures/modules/index.ts'
import { askDictation, isAskAction, type AskAction } from './ask.ts'
import type { RunView } from '../contracts/index.ts'

function rig() {
  let current: RunView | undefined = { ...run, panel: 'ask', pinned: before }
  let tracks = 0
  let focused = true
  const samples = Float32Array.of(.5, -.5)
  const calls: string[] = []
  const mic = askDictation({
    run: () => current, focused: () => focused,
    capture: {
      supported: () => true,
      open() {
        tracks++
        return {
          release() { tracks--; return samples },
          cancel() { tracks-- },
        }
      },
    },
    async request(url) {
      calls.push(String(url))
      return Response.json({ status: 'ok', text: 'Why did that change?' })
    },
    change() {},
  })
  return {
    mic, calls, samples, tracks: () => tracks, blur() { focused = false; mic.stop() },
    close() { current = undefined; mic.view() },
    act: (phase: AskAction['phase'], operationId = 'hold') => mic.act({ phase, runId: run.runId, operationId }),
  }
}

test('Ask requires independent consent, releases before transcription and returns only an editable question', async () => {
  const f = rig()
  assert.equal(isAskAction({ runId: 'a', operationId: 'b', phase: 'press', data: 'unapproved' }), false)
  await f.act('press')
  assert.equal(f.tracks() + f.calls.length, 0)
  await f.act('enable')
  await f.act('press')
  await f.act('release', 'stale')
  assert.equal(f.tracks(), 1)
  const release = f.act('release')
  assert.equal(f.tracks(), 0)
  await release
  assert.equal(f.mic.view()?.transcript, 'Why did that change?')
  assert.ok(f.samples.every(n => n === 0))
  await f.act('revoke')
  assert.equal(f.mic.view()?.transcript, undefined)
})

test('focus loss and ending Ask close held tracks and suppress a late recognition', async () => {
  for (const cancel of ['blur', 'close'] as const) {
    for (const held of [true, false]) {
      const f = rig()
      await f.act('enable')
      await f.act('press')
      const pending = held ? undefined : f.act('release')
      f[cancel]()
      await pending
      assert.equal(f.mic.view()?.transcript, undefined)
      assert.equal(f.tracks(), 0)
      assert.equal(f.calls.filter(url => url.endsWith('/inference')).length, 0)
    }
  }
})
