import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Grant, Route, RouteDenial, RouteRequest } from '../contracts/index.ts'
import { decideRoute } from './index.ts'

const writer: Route = {
  capability: 'writer', destination: { kind: 'device', id: 'one' }, categories: ['text', 'character', 'history'],
}
const voice: Route = { capability: 'voice', destination: { kind: 'remote', id: 'voice' }, categories: ['speech'] }
const playback: Route = { capability: 'playback', destination: { kind: 'device', id: 'sink' }, categories: ['audio'] }
const activity: Route = { capability: 'activity', destination: writer.destination, categories: ['facts'] }
const grant = (route: Route): Grant => ({ ...route, id: 'approval', revoked: false })
function request(route: Route, changes: Partial<RouteRequest> = {}): RouteRequest {
  return { ...route, declared: route, localOnly: true, available: true, now: 10, grants: [grant(route)], ...changes }
}

const table: [string, RouteRequest, RouteDenial | 'allow', RouteRequest?][] = [
  ['device writer allowed', request(writer, { categories: ['text', 'character'] }), 'allow'],
  ['remote voice denied after local text', request(voice), 'local-only', request(writer)],
  ['grant cannot move between writers', request(writer, {
    grants: [grant({ ...writer, destination: { kind: 'device', id: 'two' } })],
  }), 'grant-required'],
  ['unknown route stays blocked', request({ ...writer, destination: { kind: 'unknown', id: 'localhost' } }), 'unknown-destination'],
  ['activity grant cannot authorize a writer', request(writer, { grants: [grant(activity)] }), 'grant-required'],
  ['revoked after preview', request(writer, { grants: [{ ...grant(writer), revoked: true }] }), 'revoked', request(writer)],
  ['device operation requires approval', request(writer, { grants: [] }), 'grant-required'],
  ['paid approval cannot make a feature available', request(writer, { available: false }), 'unavailable'],
  ['licensed remote voice requires a grant', request(voice, { localOnly: false, grants: [] }), 'grant-required'],
  ['approved remote voice with local-only off', request(voice, { localOnly: false }), 'allow'],
  ['activity approval covers facts', request(activity), 'allow'],
  ['playback approval covers audio', request(playback), 'allow'],
  ['playback cannot carry text even with a broad declaration', request({ ...playback, categories: ['audio', 'text'] }), 'undeclared-data'],
  ['declaration missing', request(writer, { declared: null }), 'undeclared'],
  ['wrong declaration', request(writer, { declared: activity }), 'undeclared'],
  ['declared destination changed', request(writer, { destination: { kind: 'remote', id: 'one' } }), 'destination-mismatch'],
  ['undeclared pins', request(writer, { categories: ['text', 'pins'] }), 'undeclared-data'],
  ['missing data description', request(writer, { categories: [] }), 'undeclared-data'],
  ['different scopes cannot combine', request(writer, {
    grants: [grant({ ...writer, categories: ['text'] }),
      { ...grant(writer), id: 'another', categories: ['character', 'history'] }],
  }), 'grant-required'],
  ['approval still valid before expiration', request(writer, { grants: [{ ...grant(writer), expiresAt: 11 }] }), 'allow'],
  ['approval expires at the exact boundary', request(writer, { grants: [{ ...grant(writer), expiresAt: 10 }] }), 'expired'],
]

for (const [name, input, expected, preview] of table) {
  test(name, () => {
    if (preview) assert.equal(decideRoute(preview).allowed, true)
    const result = decideRoute(input)
    assert.equal(result.allowed ? 'allow' : result.reason, expected)
    assert.deepEqual(result.destination, input.destination)
    assert.deepEqual(result.categories, input.categories)
    assert.equal(result.capability, input.capability)
  })
}

test('route decisions omit adapter content and grant details', () => {
  const input = { ...request(writer), text: 'private', destination: { ...writer.destination, debug: 'private' } }
  assert.deepEqual(decideRoute(input), { ...writer, allowed: true })
  assert.deepEqual(decideRoute({ ...input, grants: [] }), { ...writer, allowed: false, reason: 'grant-required' })
})
