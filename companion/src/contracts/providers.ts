import type { Destination, Route } from './routes.ts'

export interface Availability {
  readonly status: 'ready' | 'absent' | 'needs-assets' | 'incompatible' | 'unavailable' | 'unknown'
  readonly destination: Destination
  readonly reason: string
  readonly recovery?: string
  readonly hardware?: string
  readonly storageBytes?: number
  readonly downloadBytes?: number
  readonly offline?: boolean
}

export interface CharacterText {
  readonly name: string
  readonly role: string
  readonly opening: string
  readonly description?: string
  readonly personality?: string
}

export interface Pair {
  readonly user: string
  readonly assistant: string
}

export interface FreshRequest {
  readonly character: CharacterText & { readonly pins: readonly string[]; readonly recap?: string }
  readonly history: readonly Pair[]
  readonly text: string
  readonly signal: AbortSignal
}

export interface BoundRequest {
  readonly text: string
  readonly signal: AbortSignal
  readonly character?: never
  readonly history?: never
  readonly pins?: never
  readonly persona?: never
  readonly recap?: never
}

export type ProviderError = 'unavailable' | 'incomplete' | 'empty' | 'timeout' | 'canceled'
  | 'blocked' | 'invalid-audio' | 'too-large' | 'failed'

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: ProviderError; readonly delivery: 'unsent' | 'uncertain' | 'delivered' }

export interface Budget {
  readonly limit: number
  readonly reserve: number
  /** Count the entire candidate payload with the selected model's framing. */
  readonly count: (input: Omit<FreshRequest, 'signal'>) => number
}

/** Fixture units are Unicode code points of compact JSON, including punctuation. */
export const fixtureBudget: Budget = {
  limit: 4096,
  reserve: 512,
  count: payload => Array.from(JSON.stringify(payload)).length,
}

export interface FreshWriter {
  readonly mode: 'fresh'
  readonly id: string
  readonly route: Route
  readonly budget: Budget
  reply(input: FreshRequest): Promise<Result<string>>
}

export interface BoundWriter {
  readonly mode: 'bound'
  readonly id: string
  readonly route: Route
  reply(input: BoundRequest): Promise<Result<string>>
}

export type Writer = FreshWriter | BoundWriter
export type VoiceSelection = { readonly mode: 'off' } | { readonly mode: 'on'; readonly voiceId: string }

export interface AudioClip {
  readonly format: 'wav'
  readonly bytes: Uint8Array
}

export interface Voice {
  readonly id: string
  readonly route: Route
  render(input: { text: string; voiceId: string; signal: AbortSignal }): Promise<Result<AudioClip>>
}

export interface PlaybackId {
  readonly sceneId: string
  readonly generation: number
  readonly turnId: string
  readonly playbackId: string
}

export type PlaybackEvent = PlaybackId & (
  | { readonly status: 'started' | 'finished' | 'stopped' }
  | { readonly status: 'failed'; readonly reason: 'unavailable' | 'output-lost' | 'failed' }
)

export interface AudioSink {
  readonly route: Route
  play(id: PlaybackId, clip: AudioClip, signal: AbortSignal, emit: (event: PlaybackEvent) => void): Promise<void>
  stop(playbackId: string): void
}

/** D2 prepares only. P3 calls start once, then releases the handle even on failure. */
export interface PlaybackDriver {
  prepare(clip: AudioClip, signal: AbortSignal): Promise<{
    start(emit: (status: 'started' | 'finished' | 'failed' | 'output-lost') => void): void
    stop(): void
    dispose(): void
  }>
}

/** D2 owns the fixed loopback address, rejects redirects and bounds reads before buffering. */
export type DeviceTransport = (request: {
  readonly path: string
  readonly method: 'GET' | 'POST'
  readonly body?: string | FormData
  readonly contentType?: string
  readonly signal: AbortSignal
  readonly maxBytes: number
}) => Promise<{ status: number; bytes: Uint8Array; contentType?: string }>

/** Verify the exact outbound shape even when a structural type hid extra fields. */
export function isBoundRequest(value: unknown): value is BoundRequest {
  return typeof value === 'object' && value !== null
    && Object.keys(value).length === 2 && Object.hasOwn(value, 'text') && Object.hasOwn(value, 'signal')
    && 'text' in value && typeof value.text === 'string'
    && 'signal' in value && value.signal instanceof AbortSignal
}
