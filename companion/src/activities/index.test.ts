import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Activity, ActivityEvent } from '../contracts/index.ts'
import { createActivity, limits } from './index.ts'

function rig() {
  let time = 12
  const timers = new Map<() => void, number>()
  const deliveries: string[] = []
  const states: Activity['status'][] = []
  const answers: string[] = []
  const signals: AbortSignal[] = []
  const reactions: ((text: string) => void)[] = []
  const setup = { allowed: true, confirmed: true, listeners: 0 }
  const request = { runId: 'r1', source: 'board', owner: 'example', end: 'Match end',
    destination: { kind: 'device', id: 'watch' } as const, expiresAt: 5000 }
  const activity = createActivity({
    now: () => time, allowed: () => setup.allowed, publish: s => states.push(s.status),
    schedule(callback, delay) { timers.set(callback, time + delay); return () => timers.delete(callback) },
    update: (_, signal) => { signals.push(signal); return new Promise(resolve => reactions.push(resolve)) },
    deliver: (_, text) => deliveries.push(text), answer: (e, text) => answers.push(e.id + text),
    question: (_, signal) => signals.push(signal),
  })
  function start() {
    return activity.start(request, () => {
      setup.listeners++
      return { runId: request.runId, async stop() {
        setup.listeners = 0
        return setup.confirmed ? 'confirmed' : 'unconfirmed'
      } }
    })
  }
  const send = (id: string, extras: Partial<ActivityEvent> = {}) => activity.receive({
    runId: 'r1', source: 'board', kind: 'update', id, time: 10, expiresAt: 50, facts: { hp: 1 }, ...extras,
  })
  const advance = (to: number) => {
    time = to
    for (const [callback, at] of timers) if (at <= time) { timers.delete(callback); callback() }
  }
  return { activity, start, send, request, setup, deliveries, states, timers, advance, signals, answers, reactions }
}

test('ordinary messages and unapproved runs cannot start a source', () => {
  const r = rig()
  assert.equal(r.send('message', { facts: { text: 'watch my screen' } }), 'inactive')
  r.setup.allowed = false
  assert.equal(r.start(), false)
  assert.equal(r.setup.listeners + r.timers.size, 0)
  assert.deepEqual(r.states, [])
})

test('quiet observations, duplicates, stale frames and independent occurrences', async () => {
  const r = rig()
  assert.ok(r.start())
  assert.equal(r.send('first', { kind: 'observation' }), 'quiet')
  assert.equal(r.send('id', { source: 'other' }), 'invalid')
  assert.equal(r.send('id', { expiresAt: 12 }), 'expired')
  assert.equal(r.send('id'), 'pending')
  assert.equal(r.send('id'), 'duplicate')
  assert.equal(r.send('other'), 'pending')
  r.reactions.forEach(f => f('Same words'))
  await Promise.resolve()
  assert.deepEqual(r.deliveries, ['Same words', 'Same words'])
  await r.activity.stop('r1')
  assert.deepEqual(r.states, ['running', 'stopping', 'idle'])
  assert.equal(r.timers.size + r.setup.listeners + r.activity.retained, 0)
})

test('only the original live question accepts a single answer', async () => {
  const r = rig()
  r.start()
  r.send('q', { kind: 'question' })
  assert.equal(r.activity.answer('old', 'q', 'wrong'), false)
  assert.ok(r.activity.answer('r1', 'q', 'yes'))
  assert.equal(r.activity.answer('r1', 'q', 'again'), false)
  r.send('late', { kind: 'question' })
  r.advance(50)
  assert.equal(r.activity.answer('r1', 'late', 'late'), false)
  assert.deepEqual(r.answers, ['qyes'])
  await r.activity.stop('r1')
})

test('Stop, revocation and expiry abandon pending responses without inventing confirmation', async () => {
  for (const condition of ['stop', 'revoke', 'expiry']) {
    const r = rig()
    r.start()
    r.send('late')
    r.setup.confirmed = false
    if (condition === 'stop') await r.activity.stop('r1')
    if (condition === 'revoke') { r.setup.allowed = false; r.send('other') }
    if (condition === 'expiry') r.advance(5000)
    r.reactions[0]('late')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(r.signals[0].aborted, true)
    assert.deepEqual(r.deliveries, [])
    assert.equal(r.activity.state().status, 'unconfirmed')
    assert.equal(r.timers.size + r.setup.listeners + r.activity.pending, 0)
    r.setup.confirmed = true
    await r.activity.stop('r1')
    assert.equal(r.activity.state().status, 'idle')
  }
})

test('admission is bounded, and an old run cannot stop or update the replacement', async () => {
  const r = rig()
  r.start()
  for (let n = 0; n < limits.pending; n++) r.send('question-' + n, { kind: 'question' })
  assert.equal(r.send('excess'), 'busy')
  assert.equal(r.activity.pending, limits.pending)
  await r.activity.stop('r1')
  assert.equal(r.start(), false)
  r.request.runId = 'r2'
  assert.ok(r.start())
  await r.activity.stop('r1')
  assert.equal(r.send('late'), 'invalid')
  await r.activity.stop('r2')
})
