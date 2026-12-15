import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideActivityRoute, type ActivityRequest } from './index.ts'
import type { ActivityOperation, ActivityRoute } from '../contracts/index.ts'

const facts: ActivityRoute = { operation: 'facts', destination: { kind: 'device', id: 'reader' }, fields: ['hp'] }
const grant = { ...facts, runId: 'r', expiresAt: 10, revoked: false }
const request: ActivityRequest = {
  ...facts, runId: 'r', now: 1, grants: [grant], declared: [facts], localOnly: true, available: true,
}

test('a session grant is bound to the reviewed run until its host disconnects', () => {
  const host = new AbortController()
  const review = { ...facts, runId: 'r', untilDisconnect: host.signal, revoked: false }
  const live = { ...request, now: 86_400_001, grants: [review] }
  assert.equal(decideActivityRoute(live).allowed, true)
  assert.equal(decideActivityRoute({ ...live, runId: 'different' }).allowed, false)
  assert.equal(decideActivityRoute({ ...live, fields: ['hp', 'other'] }).allowed, false)
  assert.equal(decideActivityRoute({ ...live, grants: [{ ...review, revoked: true }] }).allowed, false)
  host.abort()
  assert.deepEqual(decideActivityRoute(live), { allowed: false, reason: 'expired' })
})

test('fact access cannot send a crop, prompt, persona or voice to the same recipient', () => {
  assert.deepEqual(decideActivityRoute(request), { allowed: true })
  const operations: ActivityOperation[] = ['capture', 'images', 'questions', 'research', 'persona', 'voice', 'microphone', 'playback']
  for (const operation of operations) {
    const route = { ...facts, operation }
    const decision = decideActivityRoute({ ...request, ...route, declared: [route] })
    assert.deepEqual(decision, { allowed: false, reason: 'grant-required' })
  }
})

test('activity checks run, fields, destination, revocation and expiry independently', () => {
  const remote: ActivityRoute = { ...facts, destination: { kind: 'remote', id: 'agent' } }
  for (const changes of [
    { runId: 'other' }, { now: 10 }, { declared: [] }, { fields: ['hp', 'player'] },
    { grants: [{ ...grant, revoked: true }] }, { declared: [remote] },
    { ...remote, declared: [remote], grants: [{ ...grant, ...remote }] },
  ]) assert.equal(decideActivityRoute({ ...request, ...changes }).allowed, false)
})
