import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { readFileSync } from 'node:fs'
import { setImmediate as flush } from 'node:timers/promises'
import { resolve } from 'node:path'
const { compileModule } = await import(resolve('src/packs/index.ts'))
const { createModuleRun } = await import(resolve('src/activities/module.ts'))
const plan = compileModule(readFileSync('fixtures/modules/example.json'))
const [base, combat, final] = plan.document.examples[0].steps
let seed = 56789
const random = (max) => ((seed = (1664525 * seed + 1013904223) >>> 0) >>> 8) % max
const count = 1000
const durations = []
let deniedCalls = 0,
  badStarts = 0,
  attempts = 0,
  starts = 0,
  dispatched = 0,
  skipped = 0,
  interrupted = 0,
  rejected = 0
const start = performance.now()
const cpu = process.cpuUsage()
for (let i = 0; i < count; i++) {
  const runId = 'run-' + i,
    binding = { runId, sourceId: 'school', generation: 1 }
  let now = 0,
    released = 0,
    active = true,
    complete,
    granted = true,
    audio = false,
    calls = 0
  const outcome = random(9),
    expect = [0, 8].includes(outcome)
  const run = createModuleRun({
    ...binding,
    plan,
    installationId: 'trial',
    source: 'Synthetic window',
    input: 'window',
    mode: outcome === 6 ? 'quiet' : 'company',
    muted: outcome === 7,
    goal: '',
    now: () => now,
    allowed: () => granted,
    changed() {},
    release() {
      released++
    },
    adviser: {
      answer(job, signal) {
        dispatched++
        calls++
        if (!active || !granted || signal.aborted) deniedCalls++
        return new Promise((done) => {
          complete = () =>
            done({
              protocol: 1,
              jobId: job.jobId,
              runId,
              snapshotId: job.snapshotId,
              revision: job.revision,
              kind: 'answer',
              text: 'A close result.',
            })
        })
      },
    },
    async deliver(line, signal) {
      attempts++
      if (!line.valid() || !granted || !active || !expect || now >= line.expiresAt) badStarts++
      assert.equal(audio, false)
      starts++
      audio = true
      await new Promise((done) =>
        signal.addEventListener(
          'abort',
          () => {
            interrupted++
            audio = false
            done()
          },
          { once: true },
        ),
      )
    },
  })
  let sequence = 0
  function push(step, extra = {}) {
    now += random(15) + 1
    return run.receive({
      ...binding,
      atMs: now,
      sequence: ++sequence,
      facts: step.facts,
      rows: step.rows,
      ...extra,
    })
  }
  push(base)
  for (let j = 0, n = random(14) + 1; j < n; j++) {
    switch (random(5)) {
      case 0:
        assert.equal(push(final, { generation: 0 }), undefined)
        rejected++
        break
      case 1:
        push(final, { transient: true })
        break
      case 2:
        push(combat)
        break
      case 3:
        assert.equal(push(final, { sourceId: 'other' }), undefined)
        rejected++
        break
      case 4:
        push(base)
        break
    }
  }
  assert.equal(calls, 0)
  if (outcome === 5) granted = false
  push(final)
  for (let d = random(6) + 1; d; d--) push(final)
  assert.equal(calls, [5, 6].includes(outcome) ? 0 : 1)
  switch (outcome) {
    case 1:
      now += 5100
      break
    case 2:
      push(base)
      break
    case 3:
      granted = false
      break
    case 4:
      break // Stop before late reply
    case 8:
      now += random(900)
      break
  }
  if (outcome !== 4) {
    complete?.()
    await flush()
  }
  assert.equal(audio, expect)
  if (!audio) skipped++
  const before = performance.now()
  active = false
  run.stop()
  durations.push(performance.now() - before)
  assert.equal(audio, false)
  complete?.()
  await flush()
  assert.equal(run.view().status, 'stopped')
  assert.equal(run.view().caption, undefined)
  assert.equal(push(final), undefined)
  assert.equal(released, 1)
  assert.equal(calls, [5, 6].includes(outcome) ? 0 : 1)
}
assert.deepEqual([deniedCalls, badStarts, attempts], [0, 0, starts])
assert.ok(starts === interrupted && starts > 0 && starts + skipped === count)
const time = performance.now()
const binding = { runId: 'long', sourceId: 'window', generation: 1 }
let tick = 0,
  events = 0,
  renders = 0
const longRun = createModuleRun({
  ...binding,
  plan,
  now: () => tick,
  input: 'window',
  goal: '',
  source: 'Synthetic window',
  mode: 'quiet',
  installationId: 'timing',
  changed() {
    renders++
  },
})
const frames = 1800 * 4
for (let n = 0; n < frames; n++) {
  tick = n * 250
  const board = n < frames / 2 ? base : final
  const decision = longRun.receive({ ...binding, sequence: n, atMs: tick, facts: board.facts, rows: board.rows })
  assert.ok(decision, `Lost frame ${n} of ${frames}`)
  events += decision.matched.length
}
assert.equal(longRun.view().status, 'running')
assert.equal(events, 1)
longRun.stop()
const correction = createModuleRun({
  ...binding,
  plan,
  now: () => tick,
  input: 'sample',
  goal: '',
  source: 'Scripted replay',
  mode: 'company',
  installationId: 'correction',
  changed() {},
})
for (let i = 0; i < 3; i++) correction.act({ runId: 'long', type: 'next' })
const { revision, snapshotId } = correction.view().snapshot
correction.act({ runId: 'long', type: 'correctOpen' })
correction.act({
  runId: 'long',
  type: 'correct',
  row: 'warband',
  slot: 2,
  value: 'Golden Elm',
  revision,
  snapshotId,
})
correction.act({ runId: 'long', type: 'next' })
assert.equal(correction.view().snapshot.rows.warband[1], 'Golden Elm')
correction.stop()
const elapsed = performance.now()
console.log(
  JSON.stringify(
    {
      seed: 56789,
      count,
      deniedCalls,
      badStarts,
      attempts,
      starts,
      dispatched,
      skipped,
      interrupted,
      rejected,
      stopP95Ms: durations.sort((a, b) => a - b)[949],
      elapsedMs: time - start,
      acceleratedReplay: { frames, renders, intervalMs: 250, events, wallMs: elapsed - time },
      cpuUs: process.cpuUsage(cpu),
      peakKiB: process.resourceUsage().maxRSS,
    },
    null,
    2,
  ),
)
