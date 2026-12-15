import type {
  AudioClip, AudioSink, Availability, PlaybackDriver, PlaybackEvent, PlaybackId, Route,
} from '../contracts/index.ts'

type Handle = Awaited<ReturnType<PlaybackDriver['prepare']>>
type Report = Parameters<Handle['start']>[0]
type Status = Parameters<Report>[0]
type Terminal = { status: 'finished' | 'stopped' }
  | { status: 'failed'; reason: 'unavailable' | 'output-lost' | 'failed' }

interface Output extends AudioSink {
  availability(): Availability
}

export function createAudioSink(
  driver: PlaybackDriver | undefined,
  outputId = 'audio',
  probe?: () => Availability,
): Output {
  return playbackOutput(driver && (() => driver), outputId, probe)
}

function playbackOutput(
  select: ((key: PlaybackId) => PlaybackDriver) | undefined,
  outputId: string,
  probe?: () => Availability,
): Output {
  const route: Route = {
    capability: 'playback', categories: ['audio'], destination: { kind: 'device', id: outputId },
  }
  let active: { playbackId: string; stop(): void } | undefined

  function availability(): Availability {
    const { destination } = route
    const missing = { destination, status: 'unavailable', reason: 'Selected output unavailable.' } as const
    if (!select || !outputId.trim()) return missing
    if (!probe) return { destination, status: 'ready', reason: 'Output driver configured.' }
    try {
      const result = probe()
      return result.destination.kind === 'device' && result.destination.id === outputId ? result : missing
    } catch {
      return missing
    }
  }

  function play(key: PlaybackId, clip: AudioClip, signal: AbortSignal, emit: (event: PlaybackEvent) => void) {
    return new Promise<void>((resolve, reject) => {
      const cancel = new AbortController()
      let handle: Handle | undefined
      let started = false
      let done = false
      const attempt = { playbackId: key.playbackId, stop: () => finish({ status: 'stopped' }) }

      function finish(outcome: Terminal) {
        if (done) return
        done = true
        if (active === attempt) active = undefined
        signal.removeEventListener('abort', attempt.stop)
        // Invalidate before stopping. Some drivers report a late end synchronously from stop().
        try {
          if (outcome.status !== 'finished') {
            cancel.abort()
            handle?.stop()
          }
        } catch {
          outcome = { status: 'failed', reason: 'failed' }
        }
        try {
          handle?.dispose()
        } catch {
          outcome = { status: 'failed', reason: 'failed' }
        }
        handle = undefined
        try {
          emit({ ...key, ...outcome })
          resolve()
        } catch (error) {
          reject(error)
        }
      }

      function report(status: Status) {
        if (done || active !== attempt) return
        if (status === 'started') {
          if (started) return
          started = true
          try {
            emit({ ...key, status })
          } catch {
            finish({ status: 'failed', reason: 'failed' })
          }
        } else if (status === 'finished' && started) {
          finish({ status })
        } else {
          finish({ status: 'failed', reason: status === 'output-lost' ? 'output-lost' : 'failed' })
        }
      }

      async function prepare(selected: PlaybackDriver) {
        try {
          const prepared = await selected.prepare(clip, cancel.signal)
          if (done) {
            prepared.dispose()
            return
          }
          handle = prepared
          if (signal.aborted) return attempt.stop()
          if (availability().status !== 'ready') return finish({ status: 'failed', reason: 'output-lost' })
          if (done || signal.aborted || active !== attempt) return attempt.stop()
          handle.start(report)
        } catch {
          finish({ status: 'failed', reason: 'failed' })
        }
      }

      if (signal.aborted) return attempt.stop()
      if (!select || availability().status !== 'ready') return finish({ status: 'failed', reason: 'unavailable' })
      const previous = active
      active = attempt
      signal.addEventListener('abort', attempt.stop, { once: true })
      previous?.stop()
      if (signal.aborted || done) return attempt.stop()
      void prepare(select(key))
    })
  }

  return {
    route, availability, play,
    stop(playbackId) {
      if (active?.playbackId === playbackId) active.stop()
    },
  }
}

export interface MutedOptions {
  outputId?: string
  auto?: boolean
  onReady?(playbackId: string): void
}

export interface MutedSink extends Output {
  readonly trace: readonly { playbackId: string; status: PlaybackEvent['status']; reason?: string }[]
  readonly liveHandles: number
  readonly liveListeners: number
  transition(playbackId: string, status: Status): void
}

/** Exercise the real playback lifecycle without opening an output or retaining clip bytes. */
export function createMutedSink(options: MutedOptions = {}): MutedSink {
  let liveHandles = 0
  const listeners = new Map<string, Report>()
  const trace: Array<MutedSink['trace'][number]> = []
  const output = playbackOutput(({ playbackId }) => ({
    async prepare() {
      liveHandles++
      return {
        start(report) {
          listeners.set(playbackId, report)
          options.onReady?.(playbackId)
          if (options.auto !== false) {
            report('started')
            report('finished')
          }
        },
        stop() { listeners.delete(playbackId) },
        dispose() {
          liveHandles--
          listeners.delete(playbackId)
        },
      }
    },
  }), options.outputId ?? 'audio')
  return {
    ...output,
    trace,
    get liveHandles() { return liveHandles },
    get liveListeners() { return listeners.size },
    play(key, clip, signal, emit) {
      return output.play(key, clip, signal, event => {
        const { playbackId, status } = event
        trace.push(status === 'failed' ? { playbackId, status, reason: event.reason } : { playbackId, status })
        emit(event)
      })
    },
    transition(playbackId, status) { listeners.get(playbackId)?.(status) },
  }
}
