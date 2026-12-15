import type { AudioSink, PlaybackEvent, Voice } from '../contracts/index.ts'
import type { DeliverActivity } from '../audio/activity.ts'

interface Options {
  voice: Voice
  sink: AudioSink
  allowed(): boolean
  emit(event: PlaybackEvent): void
  unavailable?(): void
}

/** Uses the app's single output. No text commit, writer, scene permissions or fallback provider. */
export function activityVoice({ voice, sink, allowed, emit, unavailable }: Options): DeliverActivity {
  const voiceId = voice.id
  const voiceRoute = { ...voice.route.destination }
  const output = sink.route.destination.id
  return async (line, signal) => {
    const { playbackId, runId, snapshotId, revision, caption } = line
    const valid = () => !signal.aborted && line.valid() && allowed() && voice.id === voiceId
      && voice.route.capability === 'voice' && voice.route.destination.id === voiceRoute.id
      && voiceRoute.kind !== 'unknown' && voice.route.destination.kind === voiceRoute.kind
      && sink.route.capability === 'playback' && sink.route.destination.kind === 'device'
      && sink.route.destination.id === output
    if (!valid() || !caption.trim()) return
    const key = { playbackId, sceneId: runId, turnId: snapshotId, generation: revision }
    let playing = false
    let done = false
    function finish(event: PlaybackEvent) {
      if (done) return
      done = true
      if (playing || event.status === 'failed') emit(event)
      if (event.status === 'failed' && valid()) unavailable?.()
    }
    function cancel() {
      if (done) return
      finish({ ...key, status: 'stopped' })
      sink.stop(playbackId)
    }
    try {
      const rendered = await voice.render({ text: caption, voiceId, signal })
      if (!valid()) return
      if (!rendered.ok) return unavailable?.()
      signal.addEventListener('abort', cancel, { once: true })
      await sink.play(key, rendered.value, signal, event => {
        if (done || event.playbackId !== playbackId || event.sceneId !== runId || event.turnId !== snapshotId
          || event.generation !== revision) return
        if (!valid()) return cancel()
        if (event.status !== 'started') return finish(event)
        if (!playing) {
          playing = true
          emit(event)
        }
      })
      if (!done) finish({ ...key, status: 'failed', reason: 'output-lost' })
    } catch {
      if (!done && valid()) finish({ ...key, status: 'failed', reason: 'failed' })
    } finally {
      signal.removeEventListener('abort', cancel)
      if (!done && playing) cancel()
    }
  }
}
