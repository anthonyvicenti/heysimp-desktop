import type {
  AudioClip, Availability, Choice, DeviceTransport, ProviderError, Result, Voice, VoiceSelection,
} from '../../contracts/index.ts'

export const textOnly = { mode: 'off' } as const satisfies VoiceSelection
export const pocketSelection = { mode: 'on', voiceId: 'pocket' } as const satisfies VoiceSelection

export function selectedVoice(selection: VoiceSelection, voice: Voice): Voice | undefined {
  return selection.mode === 'on' && selection.voiceId === voice.id ? voice : undefined
}

export interface PocketOptions {
  readonly availability: Availability
  readonly transport: DeviceTransport
  readonly timeoutMs?: number
  readonly allow?: () => boolean
}

const maxBytes = 16 * 1024 * 1024
const startServer = 'Start Pocket TTS with a preloaded voice, then check again or keep text only.'

function failure(reason: ProviderError, delivery: 'unsent' | 'uncertain' | 'delivered'): Result<AudioClip> {
  return { ok: false, reason, delivery }
}

/** The transport has finished a bounded response. Only accept the Pocket PCM layout. */
function readWav(bytes: Uint8Array): Result<AudioClip> {
  if (bytes.byteLength > maxBytes) return failure('too-large', 'delivered')
  const invalid = failure('invalid-audio', 'delivered')
  if (bytes.byteLength < 46 || bytes.byteLength % 2) return invalid
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u32 = (at: number) => header.getUint32(at, true)
  const u16 = (at: number) => header.getUint16(at, true)
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
  const rate = u32(24)
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt ' || tag(36) !== 'data'
    || u32(16) !== 16 || u16(20) !== 1 || u16(22) !== 1 || u16(32) !== 2 || u16(34) !== 16
    || rate < 8000 || rate > 48000 || u32(28) !== 2 * rate) return invalid

  // The unseekable Pocket writer declares a billion mono frames up front.
  // Only its exact pair of placeholders can be replaced with the observed length.
  const riffSize = bytes.byteLength - 8
  const dataSize = bytes.byteLength - 44
  if (u32(4) === 2_000_000_036 && u32(40) === 2_000_000_000) {
    const complete = new Uint8Array(bytes)
    const view = new DataView(complete.buffer)
    view.setUint32(4, riffSize, true)
    view.setUint32(40, dataSize, true)
    return { ok: true, value: { format: 'wav', bytes: complete } }
  }
  if (u32(4) !== riffSize || u32(40) !== dataSize) return invalid
  return { ok: true, value: { format: 'wav', bytes } }
}

export function createPocketVoice(options: PocketOptions): Voice & { readonly choice: Choice } {
  const { availability, transport, timeoutMs = 60_000 } = options
  const id = pocketSelection.voiceId
  const { destination } = availability
  const verified = availability.offline === true && destination.kind === 'device' && destination.id === id
  const info: Availability = !verified && availability.status === 'ready'
    ? { status: 'unknown', destination: { id, kind: 'unknown' },
      reason: 'Could not confirm local speech processing.', recovery: startServer }
    : availability.status === 'ready' ? availability
    : { ...availability, recovery: availability.recovery || startServer }

  return {
    id,
    choice: { id, kind: 'device', label: 'Pocket TTS · Preloaded voice', availability: info },
    route: { capability: 'voice', destination: info.destination, categories: ['speech'] },
    async render({ text, voiceId, signal }) {
      if (signal.aborted) return failure('canceled', 'unsent')
      if (availability.status !== 'ready') return failure('unavailable', 'unsent')
      if (!verified || voiceId !== id || (options.allow && !options.allow())) return failure('blocked', 'unsent')
      if (!text.trim()) return failure('empty', 'unsent')

      const request = new AbortController()
      let stop!: () => void
      const stopped = new Promise<null>(resolve => {
        stop = () => {
          resolve(null)
          request.abort()
        }
      })
      const deadline = setTimeout(stop, timeoutMs)
      signal.addEventListener('abort', stop, { once: true })
      try {
        const response = await Promise.race([stopped, transport({
          method: 'POST', path: '/tts', contentType: 'application/x-www-form-urlencoded',
          body: new URLSearchParams({ text }).toString(), signal: request.signal, maxBytes,
        })])
        if (signal.aborted) return failure('canceled', 'uncertain')
        if (!response || request.signal.aborted) return failure('timeout', 'uncertain')
        if (response.status >= 300 && response.status < 400) return failure('blocked', 'uncertain')
        if (response.status !== 200) return failure('unavailable', 'uncertain')
        if (response.contentType && !/^audio\/(?:x-)?wav(?:;|$)/i.test(response.contentType)) {
          return failure('invalid-audio', 'delivered')
        }
        return readWav(response.bytes)
      } catch (error) {
        if (signal.aborted) return failure('canceled', 'uncertain')
        if (request.signal.aborted || (error instanceof Error && error.name === 'TimeoutError')) {
          return failure('timeout', 'uncertain')
        }
        return failure('unavailable', 'uncertain')
      } finally {
        clearTimeout(deadline)
        signal.removeEventListener('abort', stop)
      }
    },
  }
}
