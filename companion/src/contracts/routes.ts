export type Capability = 'writer' | 'voice' | 'playback' | 'activity'
export type Category = 'text' | 'character' | 'pins' | 'history' | 'recap' | 'speech' | 'audio' | 'facts'

/** Processing destination, not the client address. ID identifies one provider selection. */
export interface Destination {
  readonly id: string
  readonly kind: 'device' | 'remote' | 'unknown'
}

export interface Route {
  readonly capability: Capability
  readonly destination: Destination
  readonly categories: readonly Category[]
}

export interface Grant extends Route {
  readonly id: string
  readonly revoked: boolean
  readonly expiresAt?: number
}

export interface RouteRequest extends Route {
  readonly declared: Route | null
  readonly localOnly: boolean
  readonly grants: readonly Grant[]
  readonly now: number
  /** The selected operation is installed and permitted by its current license. */
  readonly available: boolean
}

export type RouteDenial = 'unavailable' | 'undeclared' | 'unknown-destination' | 'destination-mismatch'
  | 'undeclared-data' | 'local-only' | 'grant-required' | 'expired' | 'revoked'
export type RouteDecision = Route & (
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: RouteDenial }
)

export interface RoutePolicy {
  decide(input: RouteRequest): RouteDecision
}

/** Shape check only. A known destination still requires a policy decision. */
export function isKnownDestination(value: unknown): value is Destination & { kind: 'device' | 'remote' } {
  return typeof value === 'object' && value !== null
    && 'id' in value && typeof value.id === 'string' && value.id.trim().length > 0
    && 'kind' in value && (value.kind === 'device' || value.kind === 'remote')
}
