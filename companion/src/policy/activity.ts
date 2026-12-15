import {
  isKnownDestination, type ActivityGrant, type ActivityOperation, type ActivityRoute, type RouteDenial,
} from '../contracts/index.ts'

export interface ActivityRequest extends ActivityRoute {
  readonly runId: string
  readonly now: number
  readonly grants: readonly ActivityGrant[]
  readonly declared: readonly ActivityRoute[]
  readonly localOnly: boolean
  readonly available: boolean
}

const operations: readonly ActivityOperation[] = [
  'capture', 'images', 'facts', 'questions', 'research', 'persona', 'microphone', 'voice', 'playback',
]

/** Run-only approval. Call once per operation, including each component of a combined job. */
export function decideActivityRoute(input: ActivityRequest): { allowed: true } | { allowed: false; reason: RouteDenial } {
  const deny = (reason: RouteDenial) => ({ allowed: false as const, reason })
  const { operation, destination, fields, runId, now } = input
  const declarations = input.declared.filter(route => route.operation === operation)
  if (!operations.includes(operation) || !declarations.length || !runId) return deny('undeclared')
  if (!isKnownDestination(destination)) return deny('unknown-destination')
  const same = (route: ActivityRoute) => route.destination.id === destination.id && route.destination.kind === destination.kind
  const covers = (route: ActivityRoute) => same(route) && fields.every(key => route.fields.includes(key))
  if (!declarations.some(same)) return deny('destination-mismatch')
  if (!declarations.some(covers)) return deny('undeclared-data')
  if (destination.kind !== 'device' && input.localOnly) return deny('local-only')
  if (!input.available) return deny('unavailable')
  const matching = input.grants.filter(grant => grant.runId === runId && grant.operation === operation && covers(grant))
  if (!matching.length) return deny('grant-required')
  const current = matching.filter(grant => grant.revoked === false)
  if (!current.length) return deny('revoked')
  if (!Number.isFinite(now) || now < 0 || !current.some(grant => {
    if (grant.untilDisconnect !== undefined) {
      return grant.expiresAt === undefined && grant.untilDisconnect instanceof AbortSignal && !grant.untilDisconnect.aborted
    }
    return Number.isFinite(grant.expiresAt) && now < grant.expiresAt
  })) {
    return deny('expired')
  }
  return { allowed: true }
}
