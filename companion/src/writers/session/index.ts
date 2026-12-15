import {
  isBoundRequest, isKnownDestination, type BoundRequest, type BoundWriter,
  type Choice, type Destination, type Result, type Route,
} from '../../contracts/index.ts'

export { createSessionFixture } from './fixture.ts'

export interface SessionTicket {
  readonly sessionId: string
  readonly requestId: string
}

/** A deliberately offered conversation. Binding prepares a local handle without sending a prompt. */
export interface SessionOffer {
  readonly id: string
  readonly provider: string
  readonly label: string
  readonly simulated: boolean
  readonly processing: Destination['kind']
  readonly capabilities: {
    readonly exactSession: boolean
    readonly assistantOnly: boolean
    readonly correlated: boolean
  }
  connected(): boolean
  bind?(ticket: SessionTicket): { send(input: BoundRequest): Promise<unknown> }
}

export interface SessionWriter extends BoundWriter {
  readonly choice: Choice
  readonly manual: boolean
  cancel(): void
}

interface Permissions {
  localOnly(): boolean
  allow(route: Route): boolean
}

function matches(frame: unknown, ticket: SessionTicket): frame is SessionTicket & { text: string } {
  if (!frame || typeof frame !== 'object') return false
  return 'sessionId' in frame && frame.sessionId === ticket.sessionId
    && 'requestId' in frame && frame.requestId === ticket.requestId
    && 'role' in frame && frame.role === 'assistant'
    && 'final' in frame && frame.final === true
    && 'text' in frame && typeof frame.text === 'string'
    && Object.keys(frame).every(key => ['sessionId', 'requestId', 'role', 'final', 'text'].includes(key))
}

export function createSessionWriter(offer: SessionOffer, permissions: Permissions): SessionWriter {
  const { id, provider, processing } = offer
  const label = offer.label + (offer.simulated ? ' · Simulated' : '')
  const destination: Destination = Object.freeze({ id: provider + ':' + id, kind: processing })
  const route: Route = { capability: 'writer', destination, categories: ['text'] }
  let active: AbortController | undefined

  // Read cached connector state only. A broken status source must not interrupt local history.
  function connected() {
    try {
      return offer.connected() === true
    } catch {
      return false
    }
  }

  function supported() {
    const caps = offer.capabilities
    return [id, provider].every(part => /^[a-z0-9._-]+$/i.test(part))
      && offer.id === id && offer.provider === provider && offer.processing === processing
      && isKnownDestination(destination) && typeof offer.bind === 'function'
      && caps.exactSession === true && caps.assistantOnly === true && caps.correlated === true
  }

  function allowed() {
    return (processing === 'device' || permissions.localOnly() === false) && permissions.allow(route) === true
  }

  return {
    mode: 'bound', id, route,
    get manual() { return !supported() || !connected() },
    get choice(): Choice {
      const compatible = supported()
      const ready = compatible && connected()
      return {
        id, label, kind: 'story',
        availability: {
          destination,
          status: ready ? 'ready' : compatible ? 'unavailable' : 'incompatible',
          reason: ready ? 'Only your new line goes to this story. Its own character and history stay there.'
            : compatible ? 'This story is disconnected.'
            : 'Cannot verify the exact conversation, reply identity or processing location.',
          ...(ready ? {} : { recovery: 'Use manual copy and paste with your chosen story.' }),
        },
      }
    },
    cancel() { active?.abort() },
    async reply(input): Promise<Result<string>> {
      if (!isBoundRequest(input) || active || !supported() || !offer.bind || !allowed()) {
        return { ok: false, reason: 'blocked', delivery: 'unsent' }
      }
      if (input.signal.aborted) return { ok: false, reason: 'canceled', delivery: 'unsent' }
      if (!input.text.trim()) return { ok: false, reason: 'empty', delivery: 'unsent' }
      if (!connected()) return { ok: false, reason: 'unavailable', delivery: 'unsent' }

      const ticket = Object.freeze({ sessionId: id, requestId: crypto.randomUUID() })
      const owner = new AbortController()
      active = owner
      const signal = AbortSignal.any([input.signal, owner.signal])
      let cancel!: () => void
      const canceled = new Promise<null>(resolve => {
        cancel = () => {
          if (active === owner) active = undefined
          resolve(null)
        }
      })
      signal.addEventListener('abort', cancel, { once: true })
      let dispatched = false
      try {
        const bound = offer.bind(ticket)
        if (signal.aborted) return { ok: false, reason: 'canceled', delivery: 'unsent' }
        if (!supported() || !allowed() || !connected()) {
          return { ok: false, reason: 'blocked', delivery: 'unsent' }
        }
        dispatched = true
        const frame = await Promise.race([canceled, bound.send({ text: input.text, signal })])
        if (signal.aborted) return { ok: false, reason: 'canceled', delivery: 'uncertain' }
        if (!supported() || !allowed()) return { ok: false, reason: 'blocked', delivery: 'uncertain' }
        if (!connected()) return { ok: false, reason: 'unavailable', delivery: 'uncertain' }
        if (!matches(frame, ticket)) return { ok: false, reason: 'incomplete', delivery: 'uncertain' }
        if (!frame.text.trim()) return { ok: false, reason: 'empty', delivery: 'delivered' }
        return { ok: true, value: frame.text }
      } catch {
        return { ok: false, reason: signal.aborted ? 'canceled' : 'unavailable',
          delivery: dispatched ? 'uncertain' : 'unsent' }
      } finally {
        signal.removeEventListener('abort', cancel)
        if (active === owner) active = undefined
      }
    },
  }
}
