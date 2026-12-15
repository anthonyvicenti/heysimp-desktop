import {
  fixtureBudget, type Availability, type Budget, type Choice, type DeviceTransport,
  type FreshRequest, type FreshWriter, type ProviderError, type Result, type Route,
} from '../../contracts/index.ts'

export interface DeviceWriter extends FreshWriter {
  readonly choice: Choice
}

const categories: Route['categories'] = ['text', 'character', 'pins', 'history', 'recap']
const sample = { kind: 'device', id: 'scripted-preview' } as const
const maxBytes = 1_048_576

function failure(reason: ProviderError, delivery: 'unsent' | 'uncertain' | 'delivered'): Result<string> {
  return { ok: false, reason, delivery }
}

export const sampleWriter: DeviceWriter = {
  id: sample.id,
  mode: 'fresh',
  route: { capability: 'writer', destination: sample, categories },
  choice: {
    id: sample.id, kind: 'sample', label: 'Scripted preview',
    availability: {
      status: 'ready', destination: sample, offline: true,
      reason: 'A built-in sample. Your preview stays out of saved scenes.',
    },
  },
  budget: fixtureBudget,
  async reply({ text, history, signal }) {
    if (signal.aborted) return failure('canceled', 'unsent')
    const first = history[0]?.user ?? text
    const color = first.match(/\b(turquoise|blue|green|red|yellow|purple|pink|orange|white|black|teal|gold)\b/i)?.[0]
      .toLowerCase() ?? 'turquoise'
    const paint = color[0].toUpperCase() + color.slice(1)
    const value = history.length
      ? paint + ' — just like the ' + (color === 'turquoise' ? 'sea' : 'paint on my sleeve') + '.'
      : '*Iris adjusts the lantern.*\n\n' + paint + '! Even the sea looks jealous.'
    return { ok: true, value }
  },
}

export interface OllamaOptions {
  readonly model: string
  readonly availability: Availability
  readonly transport: DeviceTransport
  readonly id?: string
  readonly budget?: Budget
  readonly timeoutMs?: number
  readonly allow?: () => boolean
  readonly remote_host?: string
  readonly remote_model?: string
}

function messages(input: Omit<FreshRequest, 'signal'>) {
  const { name, role, opening, description, personality, pins, recap } = input.character
  return [
    { role: 'system', content: JSON.stringify({ name, role, opening, description, personality, pins, recap }) },
    ...input.history.flatMap(({ user, assistant }) => [
      { role: 'user', content: user }, { role: 'assistant', content: assistant },
    ]),
    { role: 'user', content: input.text },
  ]
}

function cloudTagged(model: string) {
  return /(?:^|[./:_-])cloud(?:$|[./:_-])/i.test(model)
}

function remote(record: object) {
  return 'remote_host' in record || 'remote_model' in record
}

function decodeResponse(model: string, response: Awaited<ReturnType<DeviceTransport>>): Result<string> {
  if (response.status >= 300 && response.status < 400) return failure('blocked', 'uncertain')
  if (response.status === 404) return failure('unavailable', 'unsent')
  if (response.status !== 200) return failure('failed', 'uncertain')
  if (response.bytes.length > maxBytes) return failure('too-large', 'delivered')
  let data: unknown
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(response.bytes))
  } catch {
    return failure('incomplete', 'uncertain')
  }
  if (!data || typeof data !== 'object') return failure('incomplete', 'uncertain')
  if (remote(data) || ('model' in data && data.model !== model)) return failure('blocked', 'delivered')
  if (!('done' in data) || data.done !== true || ('done_reason' in data && data.done_reason !== 'stop')
    || 'error' in data || !('message' in data)) return failure('incomplete', 'uncertain')
  const message = data.message
  if (!message || typeof message !== 'object' || !('role' in message) || message.role !== 'assistant'
    || !('content' in message) || typeof message.content !== 'string') return failure('incomplete', 'delivered')
  if (!message.content.trim()) return failure('empty', 'delivered')
  return { ok: true, value: message.content }
}

export function createOllamaWriter(options: OllamaOptions): DeviceWriter {
  const { model, availability, transport, timeoutMs = 120_000 } = options
  const destination = { ...availability.destination }
  const id = options.id ?? destination.id
  const blocked = destination.kind !== 'device' || !destination.id.trim() || !availability.offline
    || remote(options) || remote(availability) || cloudTagged(model)
    || !/^[a-z0-9][a-z0-9._/-]*(?::[a-z0-9][a-z0-9._-]*)?$/i.test(model)
  const choice: Choice = {
    id, kind: 'device', label: 'Ollama · ' + model,
    availability: blocked && availability.status === 'ready' ? {
      status: 'unknown', destination: { kind: 'unknown', id: destination.id },
      reason: 'Local processing could not be confirmed.', recovery: 'Choose a verified installed model.',
    } : availability,
  }
  return {
    id, mode: 'fresh', choice,
    route: { capability: 'writer', destination: choice.availability.destination, categories },
    budget: options.budget ?? {
      limit: 4096, reserve: 512,
      count: input => new TextEncoder().encode(JSON.stringify(messages(input))).length,
    },
    async reply(input) {
      if (input.signal.aborted) return failure('canceled', 'unsent')
      if (availability.status !== 'ready') return failure('unavailable', 'unsent')
      if (blocked || (options.allow && !options.allow())) return failure('blocked', 'unsent')

      // Resolve on cancellation even when the selected client ignores its signal.
      const outgoing = new AbortController()
      let cancel!: () => void
      const interrupted = new Promise<null>(resolve => {
        cancel = () => {
          resolve(null)
          outgoing.abort()
        }
      })
      const deadline = setTimeout(cancel, timeoutMs)
      input.signal.addEventListener('abort', cancel, { once: true })
      try {
        const request = transport({
          method: 'POST', path: '/api/chat', contentType: 'application/json', maxBytes,
          body: JSON.stringify({ model, messages: messages(input), stream: false }),
          signal: outgoing.signal,
        })
        const response = await Promise.race([request, interrupted])
        if (input.signal.aborted) return failure('canceled', 'uncertain')
        if (response === null || outgoing.signal.aborted) return failure('timeout', 'uncertain')
        return decodeResponse(model, response)
      } catch (error) {
        if (input.signal.aborted) return failure('canceled', 'uncertain')
        if (outgoing.signal.aborted || (error instanceof Error && error.name === 'TimeoutError')) {
          return failure('timeout', 'uncertain')
        }
        return failure('unavailable', 'uncertain')
      } finally {
        clearTimeout(deadline)
        input.signal.removeEventListener('abort', cancel)
      }
    },
  }
}
