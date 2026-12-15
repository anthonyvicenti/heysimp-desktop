import type { Capability, Destination } from './routes.ts'

export type Activity =
  | { readonly status: 'idle' }
  | { readonly status: 'pending' | 'running' | 'stopping' | 'unconfirmed'; readonly runId: string
      readonly source: string; readonly owner: string; readonly end: string; readonly destination: Destination }

export interface ActivityEvent {
  readonly id: string
  readonly runId: string
  readonly source: string
  readonly kind: 'status' | 'observation' | 'update' | 'question'
  readonly time: number
  readonly expiresAt: number
  readonly facts: Readonly<Record<string, string | number | boolean>>
}

export interface ConnectorHandle {
  readonly runId: string
  stop(): Promise<'confirmed' | 'unconfirmed'>
}

export interface Offer {
  readonly seller: string
  readonly moduleId: string
  readonly edition: string
  readonly capabilities: readonly (Capability | 'portrait')[]
  readonly billing: 'free' | 'permanent' | 'subscription' | 'usage'
  readonly price: string
  readonly allowance?: string
  readonly renewal?: string
}

export interface Entitlement {
  readonly offer: Offer
  readonly origin: 'direct' | 'catalog'
  readonly rights: 'preview' | 'full' | 'unavailable'
  readonly restore: 'available' | 'pending' | 'unavailable'
  readonly expiresAt?: number
}

export interface PeerLink {
  readonly peerId: string
  readonly destination: Destination
}

export interface Proposal {
  readonly id: string
  readonly actor: string
  readonly target: string
  readonly revision: number
  readonly action: string
  readonly expiresAt: number
  readonly decision: 'pending' | 'accepted' | 'rejected'
}
