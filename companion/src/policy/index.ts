import {
  isKnownDestination, type Capability, type Category, type Destination,
  type RouteDecision, type RouteDenial, type RoutePolicy, type RouteRequest,
} from '../contracts/index.ts'

const scope: Record<Capability, readonly Category[]> = {
  writer: ['text', 'character', 'pins', 'history', 'recap'],
  voice: ['speech'],
  playback: ['audio'],
  activity: ['facts'],
}

function sameDestination(a: Destination, b: Destination): boolean {
  return a.id === b.id && a.kind === b.kind
}

/** Call again with current grants and the actual outgoing categories before dispatch. */
export const decideRoute: RoutePolicy['decide'] = (input: RouteRequest): RouteDecision => {
  const { capability, destination, categories, declared, now } = input
  // Project known metadata only. An adapter may have attached the payload to its request.
  const route = { capability, destination: { id: destination.id, kind: destination.kind }, categories: [...categories] }
  const deny = (reason: RouteDenial): RouteDecision => ({ ...route, allowed: false, reason })

  if (!declared || declared.capability !== capability || !Object.hasOwn(scope, capability)) return deny('undeclared')
  if (!isKnownDestination(destination) || !isKnownDestination(declared.destination)) return deny('unknown-destination')
  if (!sameDestination(destination, declared.destination)) return deny('destination-mismatch')
  const allowed = scope[capability]
  if (!categories.includes(allowed[0])
    || !categories.every(category => allowed.includes(category) && declared.categories.includes(category))) {
    return deny('undeclared-data')
  }
  if (destination.kind === 'remote' && input.localOnly) return deny('local-only')
  if (!input.available) return deny('unavailable')

  // A single grant must cover this request. Never stitch scopes from separate approvals.
  const matching = input.grants.filter(grant =>
    grant.capability === capability && sameDestination(grant.destination, destination)
    && categories.every(category => grant.categories.includes(category)))
  if (matching.length === 0) return deny('grant-required')
  const current = matching.filter(grant => !grant.revoked)
  if (current.length === 0) return deny('revoked')
  if (!current.some(grant => grant.expiresAt === undefined
    || (Number.isFinite(grant.expiresAt) && now < grant.expiresAt))) return deny('expired')
  return { ...route, allowed: true }
}

export { decideActivityRoute, type ActivityRequest } from './activity.ts'
