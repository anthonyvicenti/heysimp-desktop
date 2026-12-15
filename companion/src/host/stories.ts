import { manualStoryId as manualId, type BoundWriter, type Choice, type Route } from '../contracts/index.ts'
import { createSessionWriter, type SessionOffer } from '../writers/session/index.ts'

// This choice always stays local. It never opens another app or reads the clipboard.
const manualDestination = { id: manualId, kind: 'device' } as const

export function storyWriters(offers: readonly SessionOffer[], permissions: {
  localOnly(): boolean
  allow(route: Route): boolean
}) {
  // Reject ambiguous offers instead of resolving them by order.
  const unique = new Map<string, SessionOffer | null>()
  for (const offer of offers) {
    if (offer.id === manualId || offer.id === 'scripted-preview' || !/^[a-z0-9._-]+$/i.test(offer.id)
      || /^(ollama|pocket)$/i.test(offer.provider)) continue
    unique.set(offer.id, unique.has(offer.id) ? null : offer)
  }
  const automatic = [...unique.values()].flatMap(offer => offer ? [createSessionWriter(offer, permissions)] : [])
  let pasted: { line: string; reply: string } | undefined
  const manual: BoundWriter & { choice: Choice } = {
    mode: 'bound', id: manualId,
    route: { capability: 'writer', destination: manualDestination, categories: ['text'] },
    choice: {
      id: manualId, label: 'Manual exchange', kind: 'story',
      availability: {
        destination: manualDestination, status: 'ready', offline: true,
        reason: 'Copy your line to your story app yourself, then paste its answer here. Nothing is sent automatically.',
      },
    },
    async reply({ text, signal }) {
      const pair = pasted
      pasted = undefined
      if (signal.aborted || !pair || pair.line !== text) return { ok: false, reason: 'canceled', delivery: 'unsent' }
      return { ok: true, value: pair.reply }
    },
  }
  return {
    choices: [...automatic, manual], manualId,
    // Only the synchronous start of this one local turn can consume the pasted text.
    submit(line: string, reply: string, send: () => Promise<void>) {
      pasted = { line, reply }
      try {
        return send()
      } finally {
        pasted = undefined
      }
    },
  }
}
