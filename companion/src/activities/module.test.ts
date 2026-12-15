import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import type { AdviserJob, AdviserReply, Candidate } from '../contracts/index.ts'
import { compileModule } from '../packs/module.ts'
import { deferred } from '../../fixtures/index.ts'
import { boardInsight } from '../battlegrounds/analysis.ts'
import { createModuleRun, initialEvidence, observe, replayModule, type ModuleRunOptions } from './module.ts'

const plan = compileModule(readFileSync(new URL('../../fixtures/modules/example.json', import.meta.url)))
const binding = { runId: 'first', sourceId: 'chosen', generation: 4 }
const { runId } = binding
const line = plan.document.recipe.rules[0].sampleLine
const flush = () => new Promise<void>(done => setImmediate(done))
function frame(index: number, extras: Partial<Candidate> = {}): Candidate {
  const { facts, rows, atMs } = plan.document.examples[0].steps[index]
  return { ...binding, sequence: index, atMs, rows, facts, ...extras }
}
function fixture(options: Partial<ModuleRunOptions> = {}) {
  let now = 0
  const timers = new Map<() => void, number>()
  const advance = (time: number) => {
    now = time
    for (const [cb, at] of timers) if (at <= time) { timers.delete(cb); cb() }
  }
  const jobs: { job: AdviserJob; signal: AbortSignal; finish(value?: Partial<AdviserReply>): void }[] = []
  const run = createModuleRun({
    ...binding, source: 'Test', input: 'window', installationId: 'chosen', mode: 'company', plan,
    now: () => now, changed() {}, allowed: () => true, goal: 'A better finish.',
    schedule(cb, delay) { timers.set(cb, now + delay); return () => timers.delete(cb) },
    adviser: {
      answer(job, signal) {
        const pending = deferred<AdviserReply>()
        jobs.push({ job, signal, finish(value = {}) {
          pending.resolve({ ...job, kind: 'answer', text: 'A timely answer.', ...value })
        } })
        return pending.promise
      },
    }, ...options,
  })
  function push(index: number, extras: Partial<Candidate> = {}) {
    const reading = frame(index, extras)
    advance(reading.atMs)
    return run.receive(reading)
  }
  function ask() {
    assert.ok(run.act({ type: 'askOpen', runId }))
    const { revision, snapshotId } = run.view().pinned!
    assert.ok(run.act({ type: 'ask', runId, snapshotId, revision, question: 'Why?' }))
  }
  return { run, jobs, timers, advance, push, ask }
}

test('the example and manual advance share the same engine, with one close finish and an unknown middle slot', () => {
  const { run, timers } = fixture({ input: 'sample', adviser: undefined })
  const result = replayModule(plan)
  assert.deepEqual(result.map(r => r.matched), [[], [], ['final-two'], []])
  assert.ok(result.every(r => r.ok))
  for (const step of result) {
    run.act({ type: 'next', runId })
    assert.deepEqual(run.trace().at(-1)?.matched, step.matched)
  }
  assert.equal(run.view().caption, line)
  assert.deepEqual(run.view().snapshot?.rows.warband, ['Elm', null, 'Oak'])
  assert.equal(run.act({ type: 'next', runId }), false)
  run.stop()
  assert.equal(timers.size, 0)
  assert.deepEqual(run.trace(), [])
})

test('bad sequences, sources, generations, unknown fields, invalid rows and expired transitions stay quiet', () => {
  const state = observe(plan, initialEvidence(binding), frame(0), 0).state
  const invalidFrames: Partial<Candidate>[] = [{ sequence: 0 }, { sourceId: 'other' }, { generation: 3 }, { runId: 'expired' },
    { facts: { unexpected: true } }, { facts: { hp: 1.5 } }, { rows: { opponent: ['Wrong phase'] } }]
  for (const invalid of invalidFrames) {
    assert.equal(observe(plan, state, frame(2, invalid), 2000).state, state)
  }
  assert.equal(observe(plan, state, frame(2), 7000).caption, undefined)
  const combat = observe(plan, state, frame(1), 1000)
  assert.equal(combat.state.lastRows.warband.rows.warband[2], 'Oak')
  assert.equal(combat.state.history[1].rows.warband, undefined)
  assert.equal(state.history.length, 1)
})

test('partial transitions can be confirmed once within the original deadline, never after expiry', () => {
  const state = observe(plan, initialEvidence(binding), frame(0), 0).state
  const partial = observe(plan, state, frame(2, { confidence: { hp: 0.4 } }), 2000)
  assert.equal(partial.caption, undefined)
  assert.equal(partial.state.history.at(-1)?.facts.hp, null)
  const timely = observe(plan, partial.state, frame(3), 3000)
  assert.equal(timely.caption, line)
  assert.equal(timely.expiresAt, 7000)
  const late = observe(plan, partial.state, frame(3, { atMs: 7001 }), 7001)
  assert.equal(late.caption, undefined)
  const repeated = observe(plan, timely.state, frame(3, { sequence: 4 }), 3000)
  assert.equal(repeated.state.revision, timely.state.revision)
  assert.equal(repeated.caption, undefined)
})

test('a question preempts commentary and remains pinned as a new shop arrives', async () => {
  const { push, ask, run, jobs, timers } = fixture()
  push(0); push(2); ask()
  assert.equal(jobs[0].signal.aborted, true)
  assert.equal(jobs[1].job.kind, 'question')
  push(3, { rows: { shop: ['A new offer'] } })
  jobs[0].finish()
  jobs[1].finish({ text: 'From before.' })
  await flush()
  assert.match(run.view().caption!, /Previous reading.*From before/)
  assert.deepEqual(run.view().snapshot?.rows.shop, ['A new offer'])
  run.stop()
  assert.equal(timers.size, 0)
})

test('correction of pinned historical evidence never changes the new occupant', () => {
  const { push, run } = fixture()
  push(0)
  run.act({ type: 'correctOpen', runId })
  const { revision, snapshotId } = run.view().pinned!
  push(2, { rows: { warband: ['Elm', 'Birch', 'Oak'] } })
  const current = run.view().snapshot!
  const change = { type: 'correct', runId, revision, snapshotId, row: 'warband', slot: 2, value: 'Golden Elm' } as const
  assert.equal(run.act(change), true)
  assert.deepEqual(run.view().snapshot, current)
  assert.match(run.view().reason!, /Previous reading corrected/)
  assert.equal(run.act(change), false)
  run.stop()
})

test('a stale provider reply cannot outlive the board, deadline, matching reference, revocation or Stop', async () => {
  for (const interruption of ['new reading', 'expiry', 'wrong reply', 'revoke', 'stop']) {
    let allowed = true
    const { push, run, jobs, advance, timers } = fixture({ allowed: () => allowed })
    push(0); push(2)
    assert.equal(jobs.length, 1)
    if (interruption === 'new reading') push(3, { facts: { players: 1 } })
    if (interruption === 'expiry') advance(7000)
    if (interruption === 'revoke') allowed = false
    if (interruption === 'stop') run.stop()
    jobs[0].finish(interruption === 'wrong reply' ? { revision: 99 } : undefined)
    await flush()
    assert.equal(run.view().caption, undefined)
    assert.equal(jobs[0].signal.aborted, true)
    run.stop()
    assert.equal(timers.size, 0)
  }
})

test('Review releases first, accepts no more frames and clears on Stop. Quiet consumes the event silently', () => {
  let release = 0
  const { run, push, jobs } = fixture({ mode: 'review', release() { release++ } })
  push(0); push(2)
  assert.equal(run.view().highlights, undefined)
  run.finish()
  assert.equal(release, 1)
  const [highlight] = run.view().highlights!
  assert.match(highlight, /final-two.*hp 1.*players 2/)
  assert.notEqual(highlight, line, 'A real observation must never present the scripted sample as evidence')
  assert.equal(push(3), undefined)
  run.stop()
  assert.equal(run.view().highlights, undefined)
  assert.equal(jobs.length, 0)
  const quiet = fixture({ mode: 'quiet' })
  quiet.push(0); quiet.push(2)
  quiet.run.act({ type: 'mode', mode: 'company', runId })
  quiet.push(3)
  assert.equal(quiet.jobs.length, 0)
  quiet.run.stop()
})

test('disconnect with a missing acknowledgment allows only termination retry', async () => {
  let attempts = 0
  const { run, advance, jobs, push, timers } = fixture({
    release() { return ++attempts === 1 ? new Promise<'confirmed'>(() => {}) : 'confirmed' },
  })
  push(0); push(2)
  run.stop('Source lost.')
  assert.equal(jobs[0].signal.aborted, true)
  advance(3500)
  assert.equal(run.view().status, 'unconfirmed')
  assert.equal(run.view().snapshot, undefined)
  assert.equal(run.receive(frame(3)), undefined)
  run.act({ type: 'retry', runId })
  assert.equal(run.view().status, 'stopped')
  assert.equal(timers.size, 0)
})

test('unapproved job categories never reach the adviser, and failed questions remain local for retry', () => {
  const { run, push, jobs, ask } = fixture({ allowed: op => op !== 'questions' })
  push(0); ask()
  assert.equal(jobs.length, 0)
  assert.equal(run.view().question, 'Why?')
  run.stop()
  assert.equal(run.view().question, undefined)
})

test('the same question submits once. Optional goal and context require separate named grants', () => {
  let renders = 0
  const { run, push, jobs, ask } = fixture({
    allowed: (_operation, fields) => !fields.includes('goal') && !fields.includes('context'),
    changed: () => { renders++ },
  })
  push(0); ask()
  const { revision, snapshotId } = run.view().pinned!
  assert.equal(run.act({ type: 'ask', runId, snapshotId, revision, question: 'Why?' }), false)
  assert.equal(jobs.length, 1)
  assert.equal(Object.hasOwn(jobs[0].job, 'goal'), false)
  assert.equal(Object.hasOwn(jobs[0].job, 'context'), false)
  push(0, { sequence: 1 })
  const before = renders
  for (let sequence = 2; sequence < 100; sequence++) push(0, { sequence })
  assert.equal(renders, before)
  assert.equal(run.trace().length, 64)
  run.stop()
})

test('an unchanged reading after a correction keeps the corrected evidence until the next different board', () => {
  const { run, push } = fixture({ mode: 'quiet' })
  push(0); push(2)
  run.act({ type: 'correctOpen', runId })
  const { revision, snapshotId } = run.view().pinned!
  run.act({ type: 'correct', runId, snapshotId, revision, row: 'warband', slot: 2, value: 'Golden Elm' })
  const corrected = run.view().snapshot!
  assert.equal(corrected.rows.warband[1], 'Golden Elm')
  push(3)
  assert.deepEqual(run.view().snapshot, corrected)
  push(3, { sequence: 4, rows: { warband: ['Elm', 'Pine', 'Oak'] } })
  assert.equal(run.view().snapshot!.rows.warband[1], 'Pine')
  run.stop()
})

test('30 minutes of repeated or transient frames at 4 Hz preserve the occurrence budget for a real change', () => {
  const { run, push, jobs } = fixture()
  for (let sequence = 0; sequence < 7200; sequence++) {
    push(sequence < 4500 ? 0 : 2, { sequence, atMs: sequence * 250, transient: sequence % 4 === 1 })
  }
  assert.equal(run.view().status, 'running')
  assert.equal(run.view().snapshot?.revision, 2)
  assert.equal(jobs.length, 1)
  assert.equal(run.trace().length, 64)
  run.stop()
})

test('4096 distinct observations still exhaust the run budget with a visible end reason', () => {
  const { run, push } = fixture()
  for (let sequence = 0; sequence < 4096; sequence++) {
    push(sequence % 2, { sequence, atMs: sequence })
  }
  assert.equal(run.view().status, 'running')
  push(0, { sequence: 4096, atMs: 4096 })
  assert.equal(run.view().status, 'stopped')
  assert.match(run.view().reason!, /limit reached/)
})

test('a live session survives long idle periods and many frames, then cancels a pending question on disconnect', () => {
  const connection = new AbortController()
  const { run, push, advance, jobs, ask, timers } = fixture({ externalAdviser: true, untilDisconnect: connection.signal })
  for (let sequence = 0; sequence < 4100; sequence++) {
    push(sequence % 2, { sequence, atMs: sequence })
  }
  advance(86_400_001)
  assert.equal(run.view().status, 'running')
  assert.equal(run.trace().length, 64)
  ask()
  assert.equal(jobs.at(-1)?.signal.aborted, false)
  connection.abort()
  assert.equal(jobs.at(-1)?.signal.aborted, true)
  assert.equal(run.view().status, 'stopped')
  assert.equal(timers.size, 0)
  assert.throws(() => fixture({ externalAdviser: true, untilDisconnect: connection.signal }), /disconnected/)
})

test('a disconnected session loses all local access even if the peer never acknowledges Stop', () => {
  const host = new AbortController()
  const { run, push } = fixture({
    externalAdviser: true, untilDisconnect: host.signal, release: () => 'unconfirmed',
  })
  push(0)
  host.abort()
  assert.equal(run.view().status, 'unconfirmed')
  assert.equal(run.view().disconnected, true)
  assert.equal(run.view().snapshot, undefined)
  assert.equal(run.act({ type: 'retry', runId }), false)
})

test('finishing a session in review mode releases the adviser without losing local highlights', () => {
  const controller = new AbortController()
  const { run } = fixture({
    externalAdviser: true, untilDisconnect: controller.signal, mode: 'review',
    release() { controller.abort() },
  })
  run.finish()
  assert.ok(controller.signal.aborted)
  assert.equal(run.view().status, 'review')
  run.stop()
})

test('phase changes keep the prior row separate and a paused source cancels a pending adviser', async () => {
  const { run, push, ask, jobs } = fixture()
  push(0)
  const warband = run.view().snapshot?.rows.warband
  assert.ok(warband?.length)
  push(1)
  assert.equal(run.view().snapshot?.rows.warband, undefined)
  assert.deepEqual(run.view().lastSeen?.warband, warband)
  ask()
  assert.match(jobs[0].job.context!, /Last seen in an earlier reading/)
  run.pause()
  assert.ok(jobs[0].signal.aborted)
  jobs[0].finish()
  await flush()
  assert.equal(run.view().caption, undefined)
  run.stop()
})

const boardPlan = compileModule(readFileSync(new URL('../../examples/match/battlegrounds.heymod', import.meta.url)))
function boardRun(options: Partial<ModuleRunOptions> = {}) {
  const f = fixture({ plan: boardPlan, insight: boardInsight, ...options })
  const show = (sequence: number, facts: Candidate['facts'], rows: Candidate['rows'], atMs = sequence * 100) =>
    f.push(0, { sequence, atMs, facts, rows })
  const combat = (sequence: number, ours = 12, theirs = 2, atMs?: number) =>
    show(sequence, { phase: 'combat' }, {
      warband: ['Sewer Rat ' + ours + '/' + ours], opponent: ['? ' + theirs + '/' + theirs],
    }, atMs)
  const recruit = (sequence: number, atMs?: number) => show(sequence, {
    phase: 'recruit', players: 4, gold: 5, tier: 3, levelCost: 5, hp: 18,
  }, { warband: ['Sewer Rat'], shop: ['Titus Rivendare'], lobby: ['4', '4', '3'] }, atMs)
  return { ...f, show, combat, recruit }
}

test('an unreadable interval hides the board, rejects old frames and restores an identical reading once', () => {
  const { run, combat, recruit, ask, jobs } = boardRun()
  combat(1)
  const initial = run.view()
  assert.match(initial.caption!, /You look ahead/)
  run.pause()
  assert.equal(run.view().snapshot, undefined)
  assert.equal(run.view().notes, undefined)
  assert.equal(run.act({ type: 'askOpen', runId }), false)
  combat(1)
  assert.equal(run.view().snapshot, undefined)
  combat(2)
  const restored = run.view()
  assert.equal(restored.caption, initial.caption)
  assert.deepEqual(restored.notes, initial.notes)
  assert.ok(restored.snapshot!.revision > initial.snapshot!.revision)
  combat(3)
  assert.deepEqual(run.view().snapshot, restored.snapshot)
  ask()
  assert.match(run.view().caption!, /visible trades/)
  assert.equal(jobs.length, 0)
  run.pause()
  recruit(4)
  assert.match(run.view().caption!, /^Buy Titus/)
  assert.deepEqual(run.view().lastSeen, {})
  run.stop()
})

test('a correction, interrupted capture and Stop each discard short-lived visual observations', () => {
  let resets = 0
  const { run, recruit } = boardRun({ resetReader() { resets++ } })
  recruit(1)
  assert.equal(resets, 0)
  assert.ok(run.act({ type: 'correctOpen', runId }))
  const { revision, snapshotId } = run.view().pinned!
  assert.ok(run.act({ type: 'correct', runId, revision, snapshotId, row: 'lobby', slot: 1, value: '3' }))
  assert.equal(resets, 1)
  run.pause()
  assert.equal(resets, 2)
  run.stop()
  assert.equal(resets, 3)
})

test('combat animation updates the caption while a short accurate verdict keeps playing', () => {
  const gate = deferred<void>()
  const spoken: { text: string; valid(): boolean; signal: AbortSignal }[] = []
  const { run, combat, timers } = boardRun({ muted: false, async deliver(line, signal) {
    spoken.push({ text: line.caption, valid: line.valid, signal })
    await gate.promise
  } })
  combat(1)
  assert.equal(spoken[0].text, 'You look ahead on visible trades.')
  assert.match(run.view().caption!, /12\/12/)
  combat(2, 11)
  assert.match(run.view().caption!, /11\/11/)
  assert.equal(spoken.length, 1)
  assert.equal(spoken[0].signal.aborted, false)
  assert.equal(spoken[0].valid(), true)
  combat(3, 1, 10)
  assert.equal(spoken[0].signal.aborted, true)
  assert.equal(spoken[0].valid(), false)
  assert.match(run.view().caption!, /They look ahead/)
  run.stop()
  gate.resolve()
  assert.equal(timers.size, 0)
})

test('only the opening formation informs leveling, even after the rolling frame history fills', () => {
  const { run, combat, recruit } = boardRun()
  combat(1)
  for (let i = 2; i <= 30; i++) combat(i, 1, i)
  recruit(31)
  assert.match(run.view().caption!, /^Level to Tier 4.*strong last combat/)
  combat(32, 1, 40)
  combat(33, 40, 1)
  recruit(34)
  assert.match(run.view().caption!, /^Buy Titus.*behind last combat/)
  combat(35)
  combat(36, 22, 2, 100000)
  combat(37, 20, 2, 101000)
  recruit(38, 102000)
  assert.doesNotMatch(run.view().caption!, /strong last combat/)
  run.stop()
})

test('the latest visible recruit board survives a long fight for a hidden Discover, but never a match end', () => {
  const { run, show, recruit, combat } = boardRun()
  recruit(1)
  for (let i = 2; i <= 30; i++) combat(i, i)
  const choices = { choices: ['Titus Rivendare', 'Bonker'] }
  show(31, { phase: 'choice' }, choices)
  assert.match(run.view().caption!, /Titus.*Sewer Rat.*last visible warband/)
  show(32, { phase: 'end' }, {})
  show(33, { phase: 'choice' }, choices)
  assert.match(run.view().caption!, /build fit is unknown/)
  run.stop()
})

test('review keeps the verdict and reconsiders corrections locally after the source is released', () => {
  let released = false
  const { run, combat, jobs, ask } = boardRun({
    mode: 'review', muted: false, allowed: () => !released, release() { released = true },
    async deliver() { assert.fail('Review must remain silent') },
  })
  combat(1)
  run.finish()
  assert.equal(released, true)
  assert.match(run.view().highlights![0], /You look ahead.*12\/12/)
  assert.ok(run.act({ type: 'correctOpen', runId }))
  const { revision, snapshotId } = run.view().pinned!
  assert.ok(run.act({ type: 'correct', runId, revision, snapshotId, row: 'warband', slot: 1, value: 'Bonker 1/1' }))
  assert.match(run.view().highlights![0], /They look ahead.*1\/1/)
  assert.ok(run.view().notes?.some(line => line.includes('Bonker')))
  ask()
  assert.match(run.view().caption!, /They look ahead/)
  assert.equal(jobs.length, 0)
  run.stop()
})

test('pause, correction and repeated combat never reopen a spent board reply allowance', () => {
  const { run, combat, timers } = boardRun({ replyLimit: 1 })
  combat(1)
  combat(2, 11)
  assert.equal(run.view().status, 'running')
  run.pause()
  combat(3)
  assert.equal(run.view().status, 'stopped')
  assert.match(run.view().reason!, /Reply limit/)
  assert.equal(timers.size, 0)
})

test('external adviser receives live board reactions and survives clock-only ticks during Recruit', async () => {
  const { run, show, jobs } = boardRun({ externalAdviser: true, mode: 'active' })
  show(1, { phase: 'recruit', tier: 2, gold: 6, levelCost: 5, hp: 30, secondsLeft: 45 }, {
    warband: ['Wrath Weaver 5/4'],
    shop: ['Refreshing Anomaly 1/4'],
  }, 1000)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].job.kind, 'reaction')
  assert.equal(jobs[0].signal.aborted, false)
  // A secondsLeft-only countdown tick while Codex is still thinking must NOT abort the reaction.
  show(2, { phase: 'recruit', tier: 2, gold: 6, levelCost: 5, hp: 30, secondsLeft: 42 }, {
    warband: ['Wrath Weaver 5/4'],
    shop: ['Refreshing Anomaly 1/4'],
  }, 2000)
  assert.equal(jobs[0].signal.aborted, false)
  jobs[0].finish({ text: 'Level to Tavern 3 now while the shop is weak.' })
  await flush()
  assert.equal(run.view().caption, 'Level to Tavern 3 now while the shop is weak.')
  // Buying/rolling in Active mode triggers a fresh reaction after the 2.5s cooldown.
  show(3, { phase: 'recruit', tier: 3, gold: 1, levelCost: 7, hp: 30, secondsLeft: 38 }, {
    warband: ['Wrath Weaver 5/4'],
    shop: ['Refreshing Anomaly 1/4', 'Pickled Slime 2/2'],
  }, 4600)
  assert.equal(jobs.length, 2)
  jobs[1].finish({ text: 'Nice level—hold your last gold for next turn.' })
  await flush()
  assert.equal(run.view().caption, 'Nice level—hold your last gold for next turn.')
  run.stop()
})

test('external adviser survives rival lobby updates and schedules a trailing reaction after cooldown', async () => {
  const { run, show, jobs, advance } = boardRun({ externalAdviser: true, mode: 'company' })
  show(1, { phase: 'recruit', turn: 2, tier: 1, gold: 4, levelCost: 4, hp: 30, players: 8 }, {
    warband: ['Alleycat 1/1'],
    shop: ['Rockpool Hunter 2/3'],
    lobby: ['1', '1', '1', '1', '1', '1', '1'],
  }, 1000)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].signal.aborted, false)

  // A rival levels up while Codex is thinking: snapshot updates, but job-1 is NOT aborted!
  show(2, { phase: 'recruit', turn: 2, tier: 1, gold: 4, levelCost: 4, hp: 30, players: 8 }, {
    warband: ['Alleycat 1/1'],
    shop: ['Rockpool Hunter 2/3'],
    lobby: ['2', '1', '1', '1', '1', '1', '1'],
  }, 2000)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].signal.aborted, false)
  assert.deepEqual(run.view().snapshot?.rows.lobby, ['2', '1', '1', '1', '1', '1', '1'])
  jobs[0].finish({ text: 'Upgrade to Tavern Tier 2 on 4 gold.' })
  await flush()
  assert.equal(run.view().caption, 'Upgrade to Tavern Tier 2 on 4 gold.')

  // Player refreshes shop 2s later (inside 6s Company cooldown): does NOT overwrite with offline text,
  // and queues a trailing reaction so Codex sees the new shop once cooldown ends.
  show(3, { phase: 'recruit', turn: 2, tier: 1, gold: 3, levelCost: 4, hp: 30, players: 8 }, {
    warband: ['Alleycat 1/1'],
    shop: ['Wrath Weaver 1/3', 'Zoatroid 3/2'],
    lobby: ['2', '1', '1', '1', '1', '1', '1'],
  }, 3000)
  assert.equal(jobs.length, 1)
  assert.equal(run.view().caption, undefined)

  // Advance clock past the 6s cooldown -> trailing timer fires and sends the latest board to Codex.
  advance(7500)
  assert.equal(jobs.length, 2)
  assert.equal(jobs[1].job.facts.gold, 3)
  jobs[1].finish({ text: 'Grab Zoatroid to round out your board.' })
  await flush()
  assert.equal(run.view().caption, 'Grab Zoatroid to round out your board.')
  run.stop()
})

test('askDirect supports between-game lobby chat, persona injection within 2048 chars, and silent summaries', async () => {
  const { run, jobs } = boardRun({
    externalAdviser: true,
    mode: 'active',
    persona: () => ({
      name: 'Alya',
      personality: 'Playful and competitive gamer friend.',
      speakingStyle: 'Short, punchy lines.',
      userName: 'Anthony',
    }),
    lobbyContext: () => 'Previous match summary: Finished 2nd with Murlocs.',
  })

  // Between games (no board snapshot yet): askDirect still dispatches cleanly to Codex!
  const chatPromise = run.askDirect('Ready for another match?')
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].job.kind, 'question')
  assert.deepEqual(jobs[0].job.facts, {})
  assert.ok((jobs[0].job.context?.length ?? 0) <= 2048)
  assert.match(jobs[0].job.context ?? '', /Speak in character as Alya talking to Anthony/)
  assert.match(jobs[0].job.context ?? '', /Previous match summary: Finished 2nd with Murlocs/)
  jobs[0].finish({ text: '[excited] Queue it up, we are taking first this time!' })
  const res = await chatPromise
  assert.equal(res.status, 'answered')
  assert.equal(res.answer, '[excited] Queue it up, we are taking first this time!')
  assert.equal(run.view().panel, undefined)
  assert.equal(run.view().caption, '[excited] Queue it up, we are taking first this time!')

  // Silent summary prompt does NOT overwrite visible caption.
  const summaryPromise = run.askDirect('Summarize this match.', { silent: true })
  assert.equal(jobs.length, 2)
  jobs[1].finish({ text: 'Played Battlegrounds and took 2nd with Murlocs.' })
  const summary = await summaryPromise
  assert.equal(summary.status, 'answered')
  assert.equal(summary.answer, 'Played Battlegrounds and took 2nd with Murlocs.')
  assert.equal(run.view().caption, '[excited] Queue it up, we are taking first this time!')
  run.stop()
})

test('connector runs match replay silence by default (rules-only) and opt into ongoing commentary with proactive: changes', async () => {
  const makeDoc = (proactive?: 'rules' | 'changes') => ({
    format: 'heysimp.module' as const,
    version: 2 as const,
    publisherId: 'acme.dev',
    moduleId: 'starter-parity',
    edition: '1.0.0',
    hostVersions: [2] as const,
    capabilities: ['activity'] as const,
    title: 'Starter Parity',
    summary: 'Speak only when rules fire unless proactive changes is opted in.',
    recipe: {
      reader: {
        kind: 'facts' as const,
        version: 1 as const,
        inputs: ['sample', 'connector'] as const,
        fields: {
          phase: { type: 'choice' as const, values: ['lobby', 'playing'] as const },
          round: { type: 'integer' as const, min: 1, max: 99 },
        },
      },
      context: 'Watch the activity.',
      feedback: 'Keep it brief.',
      ...(proactive ? { proactive } : {}),
      rules: [{
        id: 'match-started',
        all: [{ field: 'phase' as const, op: 'changed' as const }, { field: 'phase' as const, op: 'eq' as const, value: 'playing' }],
        frequency: 'oncePerRun' as const,
        ttlMs: 5000,
        sampleLine: 'Match started — lock in!',
      }],
    },
    examples: [{
      name: 'Three steps',
      steps: [
        { atMs: 0, facts: { phase: 'lobby', round: 1 }, expect: [] },
        { atMs: 1000, facts: { phase: 'playing', round: 1 }, expect: ['match-started'] },
        { atMs: 2000, facts: { phase: 'playing', round: 2 }, expect: [] },
      ],
    }],
  })

  // 1. Default (omitted proactive) and explicit 'rules': only 1 adviser call across the 3 frames (matching replay 1:1).
  for (const mode of [undefined, 'rules'] as const) {
    const plan = compileModule(makeDoc(mode))
    const jobs: AdviserJob[] = []
    let time = 0
    const run = createModuleRun({
      plan, installationId: 'i', runId: 'r', source: 'Connector', sourceId: 's', generation: 1,
      input: 'connector', mode: 'company', goal: '', now: () => time, changed() {}, allowed: () => true,
      externalAdviser: true,
      adviser: {
        async answer(job) {
          jobs.push(job)
          return { protocol: 1, kind: 'answer', runId: job.runId, jobId: job.jobId, snapshotId: job.snapshotId, revision: job.revision, text: 'Started!' }
        },
      },
    })
    time = 1000; run.receive({ runId: 'r', sourceId: 's', generation: 1, sequence: 1, atMs: 1000, facts: { phase: 'lobby', round: 1 } })
    await flush()
    assert.equal(jobs.length, 0, 'lobby frame must stay quiet')
    time = 2000; run.receive({ runId: 'r', sourceId: 's', generation: 1, sequence: 2, atMs: 2000, facts: { phase: 'playing', round: 1 } })
    await flush()
    assert.equal(jobs.length, 1, 'matched rule must request 1 reaction')
    time = 9000; run.receive({ runId: 'r', sourceId: 's', generation: 1, sequence: 3, atMs: 9000, facts: { phase: 'playing', round: 2 } })
    await flush()
    assert.equal(jobs.length, 1, 'non-matching follow-up frame must stay quiet')
    run.stop()
  }

  // 2. Explicit proactive: 'changes' enables ongoing commentary on revised frames (with Quiet still silent).
  const ongoingPlan = compileModule(makeDoc('changes'))
  const ongoingJobs: AdviserJob[] = []
  let t2 = 0
  const ongoing = createModuleRun({
    plan: ongoingPlan, installationId: 'i', runId: 'r2', source: 'Connector', sourceId: 's2', generation: 1,
    input: 'connector', mode: 'company', goal: '', now: () => t2, changed() {}, allowed: () => true,
    externalAdviser: true,
    adviser: {
      async answer(job) {
        ongoingJobs.push(job)
        return { protocol: 1, kind: 'answer', runId: job.runId, jobId: job.jobId, snapshotId: job.snapshotId, revision: job.revision, text: 'Noted.' }
      },
    },
  })
  t2 = 1000; ongoing.receive({ runId: 'r2', sourceId: 's2', generation: 1, sequence: 1, atMs: 1000, facts: { phase: 'lobby', round: 1 } })
  await flush()
  assert.equal(ongoingJobs.length, 1)
  t2 = 8000; ongoing.receive({ runId: 'r2', sourceId: 's2', generation: 1, sequence: 2, atMs: 8000, facts: { phase: 'playing', round: 1 } })
  await flush()
  assert.equal(ongoingJobs.length, 2)
  ongoing.stop()
})

test('offlineRuleLines speaks the matched rule sampleLine directly when running offline without an AI model', async () => {
  const plan = compileModule({
    format: 'heysimp.module',
    version: 2,
    publisherId: 'acme.dev',
    moduleId: 'offline-lines',
    edition: '1.0.0',
    hostVersions: [2],
    capabilities: ['activity'],
    title: 'Offline Lines',
    summary: 'Uses rule sampleLine offline.',
    recipe: {
      reader: {
        kind: 'facts',
        version: 1,
        inputs: ['sample', 'connector'],
        fields: { status: { type: 'choice', values: ['fail', 'pass'] } },
      },
      context: 'Celebrate green builds.',
      feedback: 'Short.',
      rules: [{
        id: 'green',
        all: [{ field: 'status', op: 'changed' }, { field: 'status', op: 'eq', value: 'pass' }],
        frequency: 'perOccurrence',
        ttlMs: 5000,
        sampleLine: 'Tests are green again!',
      }],
    },
    examples: [{
      name: 'Pass',
      steps: [
        { atMs: 0, facts: { status: 'fail' }, expect: [] },
        { atMs: 1000, facts: { status: 'pass' }, expect: ['green'] },
      ],
    }],
  })
  let now = 0
  const run = createModuleRun({
    plan, installationId: 'i', runId: 'r3', source: 'Connector', sourceId: 's3', generation: 1,
    input: 'connector', mode: 'company', goal: '', now: () => now, changed() {}, allowed: () => true,
    offlineRuleLines: true,
  })
  now = 1000; run.receive({ runId: 'r3', sourceId: 's3', generation: 1, sequence: 1, atMs: 1000, facts: { status: 'fail' } })
  await flush()
  assert.equal(run.view().caption, undefined)
  now = 2000; run.receive({ runId: 'r3', sourceId: 's3', generation: 1, sequence: 2, atMs: 2000, facts: { status: 'pass' } })
  await flush()
  assert.equal(run.view().caption, 'Tests are green again!')
  run.stop()
})

test('proactive: rules suppresses board headline calls even with an insight analyzer and respects short rule ttlMs', async () => {
  const bgDoc = JSON.parse(readFileSync('examples/match/battlegrounds.heymod', 'utf8'))
  bgDoc.recipe.proactive = 'rules'
  bgDoc.recipe.rules = [{
    id: 'short-rule',
    all: [{ field: 'phase', op: 'changed' }, { field: 'phase', op: 'eq', value: 'combat' }],
    frequency: 'oncePerRun',
    ttlMs: 2000,
    sampleLine: 'Combat starting!',
  }]
  bgDoc.examples = [{
    name: 'Combat',
    steps: [
      { atMs: 0, facts: { phase: 'recruit', hp: 30, turn: 1 }, expect: [] },
      { atMs: 1000, facts: { phase: 'combat', hp: 30, turn: 1 }, expect: ['short-rule'] },
    ],
  }]
  const plan = compileModule(bgDoc)
  let clock = 0
  const timers: { at: number; run: () => void; cancelled?: boolean }[] = []
  const jobs: { job: AdviserJob; finish: (text: string) => void }[] = []
  const run = createModuleRun({
    plan, installationId: 'bg', runId: 'bg-rules', source: 'Power.log', sourceId: 's', generation: 1,
    input: 'window', mode: 'company', goal: '', now: () => clock, changed() {}, allowed: () => true,
    externalAdviser: true,
    insight: () => ({ headline: 'Always has a board headline', notes: [], answer: () => undefined }),
    schedule: (fn, ms) => {
      const entry: { at: number; run: () => void; cancelled?: boolean } = { at: clock + ms, run: fn }
      timers.push(entry)
      return () => { entry.cancelled = true }
    },
    adviser: {
      answer(job) {
        return new Promise((resolve) => {
          jobs.push({
            job,
            finish: (text) => resolve({
              protocol: 1, kind: 'answer', runId: job.runId, jobId: job.jobId,
              snapshotId: job.snapshotId, revision: job.revision, text,
            }),
          })
        })
      },
    },
  })

  // Recruit frame has a board headline but matches no rule -> MUST NOT call external adviser.
  clock = 1000
  run.receive({ runId: 'bg-rules', sourceId: 's', generation: 1, sequence: 1, atMs: 1000, facts: { phase: 'recruit', hp: 30, turn: 1 } })
  await flush()
  assert.equal(jobs.length, 0)

  // Combat frame matches the 2-second rule -> exactly 1 adviser call with remainingMs <= 2000.
  clock = 2000
  run.receive({ runId: 'bg-rules', sourceId: 's', generation: 1, sequence: 2, atMs: 2000, facts: { phase: 'combat', hp: 30, turn: 1 } })
  await flush()
  assert.equal(jobs.length, 1)
  assert.ok(jobs[0].job.remainingMs <= 2000)

  // Advance 10 seconds past the 2-second ttlMs: late reply MUST be rejected.
  clock = 12000
  for (const t of timers.filter((entry) => !entry.cancelled && entry.at <= clock)) t.run()
  jobs[0].finish('Way too late!')
  await flush()
  assert.equal(run.view().caption, undefined)
  run.stop()
})
