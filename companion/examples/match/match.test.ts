import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { launch, request } from './index.ts'
import { replay } from './replay.ts'

const setup = { runId: 'r1', source: 'board', approved: true, startMs: 1_000 }

test('each simulated launcher produces identical ordered, run-scoped facts on the injected clock', async () => {
  const frames = await launch('astra', setup)
  assert.deepEqual(frames, await launch('claude', setup))
  assert.deepEqual(frames.map(({ atMs, event }) => [atMs, event.id, event.kind, event.time, event.expiresAt]), [
    [1001, 'ready', 'status', 1001, 1050],
    [1005, 'baseline', 'observation', 1005, 1050],
    [1015, 'final-two', 'update', 1015, 1050],
    [1016, 'final-two', 'update', 1015, 1050],
    [1030, 'stale', 'update', 1017, 1020],
    [1035, 'ended', 'status', 1035, 1050],
  ])
  assert.deepEqual(frames[1].event.facts, { players: 4, hp: 5 })
  assert.deepEqual(frames[2].event.facts, { players: 2, hp: 1 })
  assert.deepEqual(frames[2].event, frames[3].event)
  assert.ok(frames.every(({ event }) => event.runId === setup.runId && event.source === setup.source))
})

test('P5 keeps the opening quiet and delivers only one timely reaction for each new run', async () => {
  for (const kind of ['astra', 'claude'] as const) {
    const trace = await replay(kind, true)
    assert.equal(trace.pending.runId, 'match-' + kind)
    assert.deepEqual(trace.states, ['pending', 'running', 'stopping', 'idle'])
    assert.deepEqual(trace.intake, ['status', 'quiet', 'pending', 'duplicate', 'expired', 'status'])
    assert.deepEqual(trace.delivered, ['Final two at 1 HP. Hang on!'])
  }
})

test('an external request alone leaves P5 idle and exits without output', async () => {
  for (const kind of ['astra', 'claude'] as const) {
    const trace = await replay(kind, false)
    assert.equal(trace.pending.status, 'pending')
    assert.equal(trace.started, false)
    assert.equal(trace.status, 'idle')
    assert.deepEqual(trace.intake, [])
    assert.deepEqual(trace.delivered, [])
    assert.deepEqual(await launch(kind, { ...setup, approved: false }), [])
  }
  const producer = fileURLToPath(new URL('./producer.ts', import.meta.url))
  const { stdout } = await promisify(execFile)(process.execPath, [producer, 'r1', 'board', '0'],
    { env: {}, timeout: 5000 })
  assert.equal(stdout, '')
})

test('a stopped producer drops buffered frames and rejects invalid scope or clock', async () => {
  const controller = new AbortController()
  const frames = launch('astra', { ...setup, signal: controller.signal })
  controller.abort()
  assert.deepEqual(await frames, [])
  assert.deepEqual(await launch('astra', { ...setup, signal: controller.signal }), [])
  assert.throws(() => request('claude', { ...setup, source: ' ' }), /Invalid match request/)
  await assert.rejects(launch('astra', { ...setup, startMs: Number.MAX_SAFE_INTEGER }), /Invalid match clock/)
})

test('Stop and source loss suppress a late reaction and reject any trailing event', async () => {
  for (const outcome of ['stop', 'disconnect'] as const) {
    const trace = await replay('claude', true, outcome)
    assert.deepEqual(trace.intake, ['status', 'quiet', 'pending', 'duplicate', 'expired', 'inactive'])
    assert.deepEqual(trace.delivered, [])
    assert.equal(trace.status, outcome === 'stop' ? 'idle' : 'unconfirmed')
  }
})
