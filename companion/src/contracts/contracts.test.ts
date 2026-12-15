import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  fixtureBudget, hasSetupVersion, isBoundRequest, isKnownDestination, manualStoryId,
  type BoundRequest, type Entitlement, type FreshRequest, type HostAction, type RouteRequest,
} from './index.ts'

const line: BoundRequest = { text: 'Café 🌊', signal: new AbortController().signal }
const context = { character: { name: 'Iris', role: 'Keeper', opening: 'Hello', pins: [] }, history: [], text: line.text }
const fresh: FreshRequest = { ...context, signal: line.signal }

test('a bound session accepts the new line alone and rejects extra fields', () => {
  assert.equal(isBoundRequest(line), true)
  for (const extra of [fresh, { persona: 'extra' }, { history: [] }, { id: 'external' }]) {
    assert.equal(isBoundRequest({ ...line, ...extra }), false)
  }
  // @ts-expect-error A typed fresh request cannot be reused as bound input.
  const invalid: BoundRequest = fresh
  assert.equal(isBoundRequest(invalid), false)
  assert.equal(fixtureBudget.count(context), JSON.stringify(context).length - 1)
})

test('unknown processing and identifiers alone cannot authorize sending', () => {
  assert.equal(isKnownDestination({ id: 'local', kind: 'device' }), true)
  for (const kind of ['unknown', 'loopback', '', null]) {
    assert.equal(isKnownDestination({ id: 'local', kind }), false)
  }
  // @ts-expect-error Missing the actual operation, grants, declaration and destination.
  const untrusted: RouteRequest = { id: 'external' }
  // @ts-expect-error A host send must include explicit text.
  const incomplete: HostAction = { type: 'send', id: 'external', revision: 0 }
  assert.equal(isKnownDestination(untrusted), false)
  assert.equal('text' in incomplete, false)
})

test('manual replies identify a pending turn and revocation identifies a story writer', () => {
  assert.equal(manualStoryId, 'manual-exchange')
  const reply: HostAction = { type: 'manualReply', id: 'a', revision: 2, turnId: 'turn', text: line.text }
  const revoke: HostAction = { type: 'revokeStory', id: 'b', revision: 3, writerId: 'story' }
  // @ts-expect-error A pasted reply must identify its pending turn.
  const unbound: HostAction = { type: 'manualReply', id: 'c', revision: 2, text: line.text }
  // @ts-expect-error A turn ID alone cannot supply the reply.
  const missing: HostAction = { type: 'manualReply', id: 'd', revision: 2, turnId: 'turn' }
  // @ts-expect-error A turn ID cannot identify the writer whose access is revoked.
  const wrong: HostAction = { type: 'revokeStory', id: 'e', revision: 3, turnId: 'turn' }
  assert.deepEqual(structuredClone([reply, revoke]), [reply, revoke])
  assert.equal('turnId' in unbound || 'text' in missing || 'writerId' in wrong, false)
})

test('paid offers may be known while unavailable and unsupported setup versions fail', () => {
  const entitlement: Entitlement = {
    offer: { seller: 'Example', moduleId: 'art', capabilities: ['portrait'], edition: '1',
      billing: 'permanent', price: '10 fictional units' },
    rights: 'unavailable', origin: 'direct', restore: 'pending',
  }
  assert.equal(entitlement.rights, 'unavailable')
  const header = { format: 'heysimp.setup', version: 1 }
  assert.equal(hasSetupVersion(header), true)
  assert.equal(hasSetupVersion({ ...header, version: 2 }), false)
  assert.equal(hasSetupVersion({ ...header, format: 'heysimp.backup' }), false)
})
