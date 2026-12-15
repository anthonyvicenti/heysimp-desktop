/** The voice adapter rechecks valid before synthesis and again at playback. */
export interface ActivityLine {
  readonly runId: string
  readonly snapshotId: string
  readonly revision: number
  readonly playbackId: string
  readonly caption: string
  readonly kind: 'question' | 'reaction'
  readonly expiresAt: number
  valid(): boolean
}

export type DeliverActivity = (line: ActivityLine, signal: AbortSignal) => Promise<void>
export type Schedule = (callback: () => void, delayMs: number) => () => void
export const schedule: Schedule = (callback, ms) => {
  const id = setTimeout(callback, ms)
  return () => clearTimeout(id)
}

/** No backlog. A canceled highlight can never steal the output back from an explicit answer. */
export function activityAudio(deliver: DeliverActivity | undefined, now: () => number, later: Schedule = schedule) {
  type Playing = { owner: AbortController; line: ActivityLine; cancel(): void }
  let playing: Playing | undefined
  function stop(kind?: ActivityLine['kind']) {
    const current = playing
    if (!current || (kind && current.line.kind !== kind)) return
    playing = undefined
    current.cancel()
    current.owner.abort()
  }
  async function speak(line: ActivityLine) {
    if (!deliver || now() >= line.expiresAt || !line.valid()
      || (line.kind === 'reaction' && playing?.line.kind === 'question')) return false
    stop()
    const owner = new AbortController()
    const cancel = later(() => { if (playing?.owner === owner) stop() }, line.expiresAt - now())
    const valid = () => playing?.owner === owner && now() < line.expiresAt && line.valid()
    playing = { owner, line, cancel }
    try {
      if (!valid()) return false
      await deliver({ ...line, valid }, owner.signal)
      return valid()
    } catch {
      return false
    } finally {
      cancel()
      if (playing?.owner === owner) playing = undefined
    }
  }
  return { speak, stop, get kind() { return playing?.line.kind } }
}
