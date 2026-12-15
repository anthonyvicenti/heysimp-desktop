import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { deferred } from '../../fixtures/index.ts'
import { compileModule, encodeModule } from '../../src/packs/index.ts'
import { createModuleRun, replayModule } from '../../src/activities/module.ts'
import type { AdviserJob, AdviserReply } from '../../src/contracts/index.ts'
import { sampleReader, silentVoice } from '../match/scripted.ts'

const bytes = readFileSync(new URL('./cooking.heymod', import.meta.url))
const plan = compileModule(bytes)
const runId = 'lesson'
const source = { sourceId: 'tutorial', generation: 1, runId }
const settings = {
  ...source, plan, source: 'Selected baking tutorial', installationId: 'local', mode: 'company',
  goal: 'Learn to fold', now: () => 0, changed() {},
} as const

test('the public file replays one transition after a repeated shot and an obscured technique', () => {
  assert.deepEqual(bytes, Buffer.from(encodeModule(readFileSync(new URL('./module.json', import.meta.url)))))
  assert.deepEqual(plan.access.fields, ['step', 'technique'])
  assert.deepEqual(plan.access.references, [])
  const trace = replayModule(plan)
  assert.deepEqual(trace.map(s => s.matched), [[], [], [], ['start-folding'], [], [], ['ready-to-pour'], []])
  assert.ok(trace.every(s => s.ok))
  assert.match(trace[2].reason, /Uncertain/)
  assert.deepEqual(trace.filter(s => s.caption).map(s => [s.example, s.step]), [[0, 3], [1, 1]])
})

test('Ask follows the selected step. Correcting folding to stirring survives the repeated shot.', t => {
  const run = createModuleRun({ ...settings, input: 'sample' })
  t.after(() => run.stop())
  function pin(type: 'askOpen' | 'correctOpen') {
    assert.ok(run.act({ type, runId }))
    const { revision, snapshotId } = run.view().pinned!
    return { runId, revision, snapshotId }
  }
  function ask(question: string) {
    assert.ok(run.act({ type: 'ask', ...pin('askOpen'), question }))
    return run.view().caption!
  }
  for (let i = 0; i < 3; i++) {
    assert.ok(run.act({ type: 'next', runId }))
    assert.equal(run.view().caption, undefined)
  }
  assert.match(ask('Which technique?'), /couldn’t read technique/i)
  run.act({ type: 'next', runId })
  assert.equal(run.view().caption, plan.document.recipe.rules[0].sampleLine)
  assert.match(ask('What changed?'), /folding.*2/)
  const original = pin('correctOpen')
  assert.ok(run.act({ ...original, type: 'correctFact', field: 'technique', value: 'stirring' }))
  const corrected = run.view().snapshot!
  assert.ok(corrected.revision > original.revision)
  run.act({ type: 'next', runId })
  assert.deepEqual(run.view().snapshot, corrected)
  assert.match(ask('What technique is this?'), /stirring/)
  assert.doesNotMatch(run.view().caption!, /folding/)
})

test('another window cannot supply evidence and closing the selected window cancels a pending answer', async t => {
  const reader = sampleReader(plan, source)
  const voice = silentVoice()
  const controller = new AbortController()
  const pending = deferred<AdviserReply>()
  const jobs: { job: AdviserJob; signal: AbortSignal }[] = []
  const run = createModuleRun({
    ...settings, input: 'window', muted: false, allowed: (_operation, fields) => !fields.includes('context')
      && !fields.includes('goal'), deliver: voice.deliver,
    adviser: { answer(job, signal) { jobs.push({ job, signal }); return pending.promise } },
    release() { reader.close(); controller.abort() },
  })
  t.after(() => run.stop())
  const first = reader.next(controller.signal)!
  assert.equal(run.receive({ ...first, sourceId: 'other', facts: { step: 5, technique: 'pouring' } }), undefined)
  assert.equal(run.view().snapshot, undefined)
  run.receive(first)
  run.act({ type: 'askOpen', runId })
  const { snapshotId, revision } = run.view().pinned!
  run.act({ type: 'ask', runId, snapshotId, revision, question: 'What step?' })
  assert.equal(jobs.length, 1)
  const { job, signal } = jobs[0]
  assert.equal(job.kind, 'question')
  assert.deepEqual(job.facts, { step: 1, technique: 'whisking' })
  assert.deepEqual(job.rows, {})
  assert.equal(job.goal, undefined)
  assert.equal(job.context, undefined)
  run.stop('The selected tutorial closed.')
  assert.equal(signal.aborted, true)
  assert.equal(reader.next(controller.signal), undefined)
  pending.resolve({ ...job, kind: 'answer', text: 'Too late' })
  await flush()
  assert.equal(run.view().status, 'stopped')
  assert.equal(run.view().snapshot, undefined)
  assert.equal(run.view().caption, undefined)
  assert.equal(voice.counts().started, 0)
})
