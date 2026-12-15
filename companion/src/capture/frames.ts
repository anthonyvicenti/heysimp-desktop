import type { NativeImage } from 'electron'
import type { Candidate, SourceFrame } from '../contracts/modules.ts'

export interface CaptureOptions {
  runId: string
  generation: number
  /** Sample a moving board without waiting indefinitely for sparkles to stop. */
  animatedBoard?: boolean
  now(): number
  allowed(): boolean
  read(frame: SourceFrame, image: NativeImage, signal: AbortSignal): Promise<Candidate | undefined>
  deliver(candidate: Candidate): void
  paused(value: boolean): void
  lost(reason: string): void
}

export interface CaptureStats { active: number; pending: number; peak: number; reads: number; dropped: number }
interface Reading { frame: SourceFrame; image: NativeImage }
type Schedule = (fn: () => void, delay: number) => () => void
const schedule: Schedule = (fn, delay) => {
  const timer = setTimeout(fn, delay)
  return () => clearTimeout(timer)
}

/** One reader owns a frame until it resolves. New input can replace one queued frame only. */
export function captureFrames(sourceId: string, options: CaptureOptions, later = schedule) {
  const { runId, generation, now } = options
  let paused = false
  let closed = false
  let sequence = 0
  let active: { abort: AbortController; cancel(): void } | undefined
  let pending: Reading | undefined
  let peak = 0
  let reads = 0
  let dropped = 0
  let readErrors = 0

  function stop() {
    if (closed) return
    closed = true
    pending = undefined
    active?.cancel()
    active?.abort.abort()
    active = undefined
  }

  function fail(message: string) {
    if (closed) return
    stop()
    options.lost(message)
  }

  function permitted() {
    if (closed) return false
    try { if (options.allowed()) return true } catch { /* permission unavailable */ }
    fail('Window access ended. Choose a window again or review a screenshot.')
    return false
  }

  function pause() {
    if (closed || paused) return
    paused = true
    pending = undefined
    active?.abort.abort()
    options.paused(true)
  }

  async function consume(reading: Reading) {
    if (!permitted()) return
    const { frame, image } = reading
    const abort = new AbortController()
    const cancel = later(() => fail('The selected reader timed out. Try screenshot review.'), 30000)
    active = { abort, cancel }
    reads++
    peak = Math.max(peak, 1)
    try {
      const result = await options.read({ ...frame }, image, abort.signal)
      readErrors = 0
      if (abort.signal.aborted || !permitted() || paused || frame.sequence !== sequence) return
      if (result && result.runId === runId && result.sourceId === sourceId && result.generation === generation
        && result.sequence === frame.sequence && result.atMs === frame.atMs) options.deliver(result)
    } catch {
      if (!abort.signal.aborted && !closed) {
        if (!options.animatedBoard || ++readErrors >= 5) {
          fail('Couldn’t read this window. Check your reader or try screenshot review.')
        }
      }
    } finally {
      cancel()
      if (active?.abort === abort) {
        active = undefined
        const next = pending
        pending = undefined
        if (next && !paused && !closed) void consume(next)
      }
    }
  }

  function accept(image: NativeImage) {
    if (!permitted()) return
    if (image.isEmpty()) return pause()
    if (paused) {
      paused = false
      options.paused(false)
    }
    const frame = { runId, sourceId, generation, sequence: ++sequence, atMs: now() }
    if (active) {
      if (pending) dropped++
      pending = { frame, image }
      peak = 2
    } else void consume({ frame, image })
  }
  function stats(): CaptureStats {
    return { active: Number(!!active), pending: Number(!!pending), peak, reads, dropped }
  }
  return { stop, pause, accept, permitted, stats }
}
