import type { AudioSink, Availability, Choice, Voice, WriterBinding } from '../contracts/index.ts'
import type { DesktopContext } from '../desktop/index.ts'
import { createAudioSink } from '../audio/index.ts'
import {
  createDeviceTransport, createDesktopPlayback, createInventory, checkVoice, checkWriters, readAssets,
} from '../devices/index.ts'
import { createOllamaWriter, type OllamaOptions } from '../writers/device/index.ts'
import { createPocketVoice } from '../voices/device/index.ts'

export interface LocalOptions {
  request?: typeof fetch
  sink?: AudioSink
  writer?: OllamaOptions
  otherVoice?: Voice
}

/** No probing on open. A stale selection needs fresh evidence before any prose is sent. */
export function localServices(context: DesktopContext, options: LocalOptions) {
  const { now, profileDir } = context
  const request = options.request ?? (context.muted ? async () => { throw Error('No test transport') } : fetch)
  const ollama = createDeviceTransport('ollama', request)
  const pocket = createDeviceTransport('pocket', request)
  const inventory = createInventory({ ollama, pocket, profileDir, now })
  const driver = context.window && !context.muted ? createDesktopPlayback(context.window) : undefined
  const sink = options.sink ?? createAudioSink(driver)
  const supplied = options.writer && createOllamaWriter(options.writer)
  let listing = inventory.read()
  let writerExpiry = 0
  let voiceExpiry = 0

  function recent(availability: Availability, deadline: number): Availability {
    if (availability.status !== 'ready' || now() < deadline) return availability
    return { ...availability, status: 'unknown', offline: false,
      reason: 'Check this PC again to refresh availability.' }
  }

  function writers() {
    if (supplied) return [supplied]
    return listing.writers.map(item => createOllamaWriter({
      model: item.model, availability: recent(item.availability, writerExpiry), transport: ollama,
    }))
  }
  function lastCheckIncluded(id: string) {
    return listing.writers.some(({ availability }) =>
      availability.status === 'ready' && availability.destination.id === id)
  }

  // The optional list of last-seen models can be missing. Only the view uses this
  // label. Writer lookup still requires the exact model in a fresh service response.
  function missingWriter(binding: WriterBinding | null): Choice | undefined {
    if (supplied || binding?.mode !== 'fresh' || binding.destination.kind !== 'device'
      || binding.destination.id !== binding.id || !binding.id.startsWith('ollama:')) return
    const id = binding.id
    return {
      id, kind: 'device', label: 'Ollama · ' + id.slice('ollama:'.length).replaceAll('%2F', '/'),
      availability: {
        status: 'unknown', destination: { kind: 'unknown', id },
        reason: writerExpiry ? 'The selected model was unavailable at the last check.' : 'The saved model needs a check.',
        recovery: 'Start Ollama with this model, then check this PC again.',
      },
    }
  }
  const voice = (availability: Availability) => createPocketVoice({ availability, transport: pocket })
  const currentVoice = () => voice(recent(listing.voice, voiceExpiry))

  function resources() {
    try {
      return readAssets(profileDir).map(a => a.name + ' · ' + a.bytes + ' bytes staged')
    } catch {
      return ['Missing or damaged offline files. Import the prepared assets again.']
    }
  }

  return {
    ollama,
    forget() {
      writerExpiry = 0
      listing = { ...listing, writers: [] }
    },
    writers, lastCheckIncluded, missingWriter, currentVoice, sink, resources, checkedVoice: () => voiceExpiry > 0,
    async checkText(signal: AbortSignal) {
      const found = await inventory.checkText({ trustedOffline: true, retry: true, signal })
      signal.throwIfAborted()
      listing = { ...found, voice: listing.voice }
      writerExpiry = now() + 30_000
      return found
    },
    async check(signal: AbortSignal) {
      const found = await inventory.check({ trustedOffline: true, retry: true, signal })
      signal.throwIfAborted()
      listing = found
      writerExpiry = voiceExpiry = now() + 30_000
      return [found.writer, found.voice].map(info => info.status === 'ready'
        ? info.reason : info.reason + ' ' + info.recovery).join(' ')
    },
    needsRefresh(id: string) {
      return !supplied && id.startsWith('ollama:') && (now() >= writerExpiry || !lastCheckIncluded(id))
    },
    async refreshWriter(signal: AbortSignal) {
      const found = await checkWriters(ollama, AbortSignal.any([signal, AbortSignal.timeout(4000)]))
      signal.throwIfAborted()
      listing = { ...listing, ...found }
      writerExpiry = now() + 30_000
    },
    selectedVoice(id: string): Voice | undefined {
      if (options.otherVoice?.id === id) return options.otherVoice
      if (id !== 'pocket') return
      // Revalidate only the selected voice, and only after policy approval and text commit.
      return {
        id, route: { capability: 'voice', destination: { kind: 'device', id }, categories: ['speech'] },
        async render(input) {
          if (now() >= voiceExpiry || listing.voice.status !== 'ready') {
            const info = await checkVoice(pocket, AbortSignal.any([input.signal, AbortSignal.timeout(4000)]))
            input.signal.throwIfAborted()
            listing = { ...listing, voice: info }
            voiceExpiry = now() + 30_000
          }
          return currentVoice().render(input)
        },
      }
    },
    dispose() { driver?.dispose() },
  }
}
