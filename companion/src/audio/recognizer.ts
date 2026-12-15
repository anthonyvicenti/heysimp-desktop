export const holdMs = 30_000
const maxInputBytes = 4096
const maxSamples = 16_000 * 30

function isValidPcm(samples: Float32Array, sampleRate: number): boolean {
  if (sampleRate !== 16_000 || !samples.length || samples.length > maxSamples) return false
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]
    if (!Number.isFinite(v) || v < -1 || v > 1) return false
  }
  return true
}

function wav(samples: Float32Array, rate: number): Blob {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const tag = (offset: number, name: string) => bytes.set(new TextEncoder().encode(name), offset)
  tag(0, 'RIFF')
  view.setUint32(4, bytes.length - 8, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, 2 * rate, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, bytes.length - 44, true)
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(44 + 2 * i, Math.round(samples[i] * (samples[i] < 0 ? 32768 : 32767)), true)
  }
  return new Blob([bytes], { type: 'audio/wav' })
}

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw Error('Empty transcript')
  const bytes = new Uint8Array(64 * 1024)
  let count = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (count + value.byteLength > bytes.byteLength) throw Error('Transcript too large')
      bytes.set(value, count)
      count += value.byteLength
    }
  } finally {
    await reader.cancel()
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count)))
}

async function readTranscript(response: Response): Promise<string> {
  const reply = await readJson(response)
  if (!reply || typeof reply !== 'object' || !('text' in reply) || typeof reply.text !== 'string'
    || !reply.text.trim() || new TextEncoder().encode(reply.text).length > maxInputBytes
    || /[\uD800-\uDFFF]/u.test(reply.text)) throw Error('No usable transcript')
  return reply.text.trim()
}

export interface LocalRecognizer {
  ready(signal: AbortSignal): Promise<boolean>
  transcribe(samples: Float32Array, sampleRate: number, signal: AbortSignal): Promise<string>
}

/** Main process only. Calls a local whisper.cpp-compatible offline server on loopback. */
export function createLocalRecognizer(options: {
  approved(): boolean
  request?: typeof fetch
  port?: number
}): LocalRecognizer {
  const port = options.port ?? 8178
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid recognizer port')
  const endpoint = 'http://127.0.0.1:' + port
  return {
    async ready(signal) {
      if (signal.aborted || !options.approved()) return false
      const abort = AbortSignal.any([signal, AbortSignal.timeout(4000)])
      try {
        const response = await (options.request ?? fetch)(endpoint + '/health', {
          signal: abort, redirect: 'error', credentials: 'omit', cache: 'no-store',
        })
        if (!response.ok || response.status !== 200 || response.redirected) {
          await response.body?.cancel()
          return false
        }
        const reply = await readJson(response)
        return !!reply && typeof reply === 'object' && 'status' in reply && reply.status === 'ok'
          && !abort.aborted && options.approved()
      } catch {
        return false
      }
    },
    async transcribe(samples, sampleRate, signal) {
      signal.throwIfAborted()
      if (!options.approved() || !isValidPcm(samples, sampleRate)) throw Error('Local recognition unavailable')
      if (!samples.some(value => Math.abs(value) > 0.0001)) throw Error('Silent input')
      const body = new FormData()
      body.set('file', wav(samples, sampleRate), 'speech.wav')
      body.set('response_format', 'json')
      const abort = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
      try {
        const response = await (options.request ?? fetch)(endpoint + '/inference', {
          method: 'POST', body, signal: abort, redirect: 'error', credentials: 'omit', cache: 'no-store',
        })
        if (!response.ok || response.redirected || response.status !== 200) {
          await response.body?.cancel()
          throw Error('Unavailable')
        }
        const text = await readTranscript(response)
        if (!options.approved() || abort.aborted) throw Error('Unavailable')
        return text
      } catch {
        signal.throwIfAborted()
        throw Error('Local recognition unavailable')
      }
    },
  }
}
