import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileModule, encodeModule } from '../../src/packs/index.ts'
import { createModuleRun, replayModule } from '../../src/activities/module.ts'
import { deferred } from '../../fixtures/index.ts'
import { matchAdviser, playerGoal, sampleReader, silentVoice } from './scripted.ts'

const bytes = readFileSync(new URL('./match.heymod', import.meta.url))
const plan = compileModule(bytes)
const binding = { sourceId: 'one', generation: 1, runId: 'rehearsal' }
const { runId } = binding
const flush = () => new Promise<void>(resolve => setImmediate(resolve))

test('the exact public file matches the draft. All 12 steps replay, changing one threshold changes the trace', () => {
  const draft = readFileSync(new URL('./module.json', import.meta.url))
  assert.deepEqual(Buffer.from(encodeModule(draft)), bytes)
  const trace = replayModule(plan)
  assert.equal(trace.length, 12)
  assert.ok(trace.every(entry => entry.ok))
  assert.deepEqual(trace.filter(entry => entry.caption).map(entry => [entry.example, entry.step]), [[0, 2], [1, 2]])
  const rule = plan.document.recipe.rules[0]
  const all = rule.all!
  const recipe = { ...plan.document.recipe, rules: [{ ...rule, all: [
    { ...all[0], value: 3 }, all[1],
  ] }] }
  const changed = replayModule(compileModule({ ...plan.document, recipe }))
  assert.ok(changed.every(entry => !entry.caption))
  assert.equal(changed.filter(entry => !entry.ok).length, 2)
})

function match(options: { example?: number; answer?: Promise<void>; speech?: Promise<void> } = {}) {
  let time = 0
  const lifetime = new AbortController()
  const reader = sampleReader(plan, binding, options.example)
  const voice = silentVoice(options.speech)
  const run = createModuleRun({
    ...binding, plan, installationId: 'one', source: 'Synthetic input', input: 'window', mode: 'company',
    muted: false, goal: playerGoal, now: () => time, changed() {},
    allowed: () => true, adviser: matchAdviser(plan, options.answer), deliver: voice.deliver,
    release() { lifetime.abort(); reader.close() },
  })
  function next() {
    const reading = reader.next(lifetime.signal)
    if (!reading) return
    time = reading.atMs
    return run.receive(reading)
  }
  function pin(type: 'askOpen' | 'correctOpen') {
    assert.ok(run.act({ type, runId }))
    const { revision, snapshotId } = run.view().pinned!
    return { runId, revision, snapshotId }
  }
  async function ask(question: string) {
    assert.ok(run.act({ ...pin('askOpen'), type: 'ask', question }))
    await flush()
    return run.view().caption!
  }
  return { run, next, voice, pin, ask }
}

test('Ask about the highlight, acknowledge a missing slot, correct it and ask again', async t => {
  const { run, next, voice, ask, pin } = match()
  t.after(() => run.stop())
  assert.deepEqual(next()?.matched, [])
  assert.deepEqual(next()?.matched, [])
  assert.deepEqual(next()?.matched, ['final-two'])
  await flush()
  assert.deepEqual(next()?.matched, [])
  assert.deepEqual(voice.counts(), { started: 1, finished: 1, stopped: 0 })
  assert.match(await ask('Why did you think we were done?'), /one health and no armor.*top four/)
  assert.match(await ask('What was in slot 2?'), /unreadable/)
  const before = pin('correctOpen')
  assert.ok(run.act({ ...before, type: 'correct', row: 'squad', slot: 2, value: 'Golden Elm' }))
  assert.ok(run.view().snapshot!.revision > before.revision)
  assert.match(await ask('What was in slot two?'), /Golden Elm/)
  assert.match(await ask('What was in slot 3?'), /Oak/)
  assert.match(await ask('Predict next year’s champion'), /scripted replay/)
  assert.equal(next(), undefined)
})

test('the obscured health reading cannot trigger a reaction or a confident answer', async t => {
  const { run, next, ask, voice } = match({ example: 1 })
  t.after(() => run.stop())
  next()
  assert.deepEqual(next()?.matched, [])
  assert.equal(voice.counts().started, 0)
  assert.match(await ask('Why?'), /couldn’t read/)
  assert.deepEqual(next()?.matched, ['final-two'])
})

test('Stop cancels an outstanding reaction and any buffered input, even with a late uncooperative provider', async () => {
  const gate = deferred<void>()
  const { run, voice, next } = match({ answer: gate.promise })
  next(); next(); next()
  assert.equal(run.view().busy, true)
  run.stop()
  gate.resolve()
  await flush()
  assert.equal(next(), undefined)
  assert.equal(run.view().caption, undefined)
  assert.equal(voice.counts().started, 0)
})

test('Stop silences a started delivery before a late completion', async () => {
  const gate = deferred<void>()
  const { run, voice, next } = match({ speech: gate.promise })
  next(); next(); next()
  await flush()
  run.stop()
  assert.equal(voice.counts().stopped, 1)
  gate.resolve()
  await flush()
  assert.deepEqual(voice.counts(), { started: 1, finished: 0, stopped: 1 })
})
