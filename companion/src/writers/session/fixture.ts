import type { BoundRequest } from '../../contracts/index.ts'
import type { SessionOffer, SessionTicket } from './index.ts'

/** Synthetic data only. Never retain text in a real connector's diagnostics. */
export function createSessionFixture() {
  const calls: (SessionTicket & { input: BoundRequest })[] = []
  const offline = new Set<string>()
  const pending = new Map<string, () => void>()
  function offer(id: string, label: string): SessionOffer {
    return {
      id, label, provider: 'fixture', simulated: true, processing: 'remote',
      capabilities: { exactSession: true, assistantOnly: true, correlated: true },
      connected: () => !offline.has(id),
      bind(ticket) {
        if (ticket.sessionId !== id) throw Error('Wrong fixture session')
        return {
          async send(input) {
            if (offline.has(id) || pending.has(id)) throw Error('Fixture session unavailable')
            input.signal.throwIfAborted()
            calls.push({ ...ticket, input })
            let interrupt!: () => void
            const disconnected = new Promise<never>((_, reject) => {
              interrupt = () => {
                if (pending.get(id) === interrupt) pending.delete(id)
                reject(Error('Fixture connection closed'))
              }
            })
            pending.set(id, interrupt)
            input.signal.addEventListener('abort', interrupt, { once: true })
            try {
              return await Promise.race([disconnected, fixture.answer(ticket, input)])
            } finally {
              input.signal.removeEventListener('abort', interrupt)
              if (pending.get(id) === interrupt) pending.delete(id)
            }
          },
        }
      },
    }
  }

  const fixture = {
    offers: [offer('story-north', 'North'), offer('story-south', 'South')],
    calls,
    disconnect(id: string) {
      offline.add(id)
      pending.get(id)?.()
    },
    reconnect(id: string) { offline.delete(id) },
    answer(ticket: SessionTicket, _input: BoundRequest): unknown {
      const text = ticket.sessionId === 'story-south' ? 'Welcome back to South.' : 'Welcome back to North.'
      return { ...ticket, role: 'assistant', final: true, text }
    },
  }
  return fixture
}
