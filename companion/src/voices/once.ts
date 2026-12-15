import type { AudioSink, Grant, SceneStore, SpeechAvailability, TurnEvent, Voice } from '../contracts/index.ts'
import { checkVoice, createDeviceTransport } from '../devices/index.ts'
import { contextBuilder } from '../context/index.ts'
import { decideRoute } from '../policy/index.ts'
import { createTurnController } from '../turns/index.ts'
import { createPocketVoice, pocketSelection } from './device/index.ts'

interface Options {
  store: SceneStore
  scene(): string | null
  now(): number
  request: typeof fetch
  sink: AudioSink
  change(): void
  emit(event: TurnEvent): void
}

const guidance = 'Start a trusted offline Pocket TTS service on this PC with a preloaded voice, then try Hear reply again.'

/** A one-shot approval never becomes an autoplay preference or a phone grant. */
export function createReplyVoice({ store, scene, now, request, sink, change, emit }: Options) {
  type Target = { sceneId: string; generation: number; turnId: string }
  let state: SpeechAvailability = { state: 'idle' }
  let probe: AbortController | undefined
  let offer: { target: Target; voice: Voice; expires: number; output: string } | undefined
  let active: ReturnType<typeof createTurnController> | undefined
  const transport = createDeviceTransport('pocket', request)

  function current({ sceneId, generation, turnId }: Target) {
    if (scene() !== sceneId || store.readPreferences().voice.mode !== 'off') return false
    const selected = store.readScene(sceneId)
    return selected.generation === generation && selected.exchanges.some(p => p.turnId === turnId)
  }
  function stop() {
    const old = active
    active = undefined
    probe?.abort()
    probe = offer = undefined
    state = { state: 'idle' }
    old?.stop()
  }
  async function hear(turnId: string) {
    if (active) return
    stop()
    const sceneId = scene()
    if (!sceneId) return
    const target = { sceneId, generation: store.readScene(sceneId).generation, turnId }
    if (!current(target)) return
    const owner = new AbortController()
    probe = owner
    state = { state: 'checking', turnId }
    change()
    const info = await checkVoice(transport, AbortSignal.any([owner.signal, AbortSignal.timeout(4000)]))
    if (probe !== owner) return
    probe = undefined
    if (!current(target)) state = { state: 'idle' }
    else if (info.status === 'ready' && sink.route.destination.kind === 'device') {
      const voice = createPocketVoice({ availability: info, transport })
      offer = { target, voice, expires: now() + 30_000, output: sink.route.destination.id }
      state = { state: 'ready', turnId, voiceId: voice.id,
        guidance: 'Play once sends this answer to Pocket TTS on this PC and uses this PC’s speakers. Future replies stay silent.' }
    } else state = { state: 'unavailable', turnId, guidance }
    change()
  }

  async function playOnce(turnId: string, voiceId: string) {
    const selected = offer
    if (!selected || active || selected.target.turnId !== turnId || selected.voice.id !== voiceId) return
    offer = undefined
    const { voice, target, expires, output } = selected
    if (!current(target) || now() >= expires) {
      state = { state: 'unavailable', turnId, guidance: 'The voice check expired. Try Hear reply again.' }
      return change()
    }
    state = { state: 'idle' }
    // Give the regular playback controller an operation-scoped selection and grants.
    // Its existing before/after checks and durable playback records still apply.
    function grants(): Grant[] {
      if (!current(target) || sink.route.destination.kind !== 'device' || sink.route.destination.id !== output) return []
      const stored = store.readGrants()
      return [voice.route, sink.route].flatMap(route => {
        const previous = stored.filter(g => g.capability === route.capability &&
          g.destination.kind === 'device' && g.destination.id === route.destination.id)
        if (previous.length) return previous
        return [{ ...route, revoked: false, id: 'once-' + route.capability }]
      })
    }
    const player = createTurnController({
      store: { ...store, readPreferences: () => ({ ...store.readPreferences(), voice: pocketSelection }), readGrants: grants },
      policy: { decide: decideRoute }, sink, context: contextBuilder, writer: () => undefined, voice: () => voice,
      now, emit,
    })
    active = player
    try { await player.replay(target.sceneId, turnId) }
    finally { if (active === player) active = undefined }
  }
  return { hear, playOnce, stop, view: () => state, busy: () => !!(probe || active) }
}
