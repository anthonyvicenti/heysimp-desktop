import {
  isBoundRequest, type AudioSink, type Category, type ContextBuilder, type PlaybackEvent,
  type PlaybackId, type Recovery, type Result, type Route, type RoutePolicy, type SceneStore, type TurnController,
  type TurnEvent, type TurnRef, type Voice, type Writer, type WriterBinding,
} from '../contracts/index.ts'

export interface TurnOptions {
  store: Pick<SceneStore, 'readScene' | 'beginTurn' | 'markDispatched' | 'stageReply' | 'finishTurn'
    | 'cancelTurn' | 'reconcile' | 'recordPlayback' | 'readPreferences' | 'readGrants'>
  policy: RoutePolicy
  context: Pick<ContextBuilder, 'build'>
  writer(binding: WriterBinding): Writer | undefined
  voice?(voiceId: string): Voice | undefined
  sink?: AudioSink
  available?(route: Route): boolean
  emit(event: TurnEvent): void
  id?(): string
  now?(): number
}

interface Attempt {
  ref: TurnRef
  text: string
  abort: AbortController
  reply?: string
  pending?: boolean
  playback?: PlaybackId
  stopping?: boolean
  stopped?: PlaybackEvent
  logFailed?: boolean
  stopFailed?: boolean
}

interface PhoneTurn {
  writer: Writer
  allowed(): boolean
}

export interface LocalTurnController extends TurnController {
  busy(): boolean
  sendFromPhone(input: { sceneId: string; text: string; turnId: string }, phone: PhoneTurn): Promise<void>
  stopPhone(turnId: string): void
  getUnsaved(sceneId: string): TurnEvent | undefined
  forgetDeletedScene(sceneId: string): void
}

export function createTurnController(options: TurnOptions): LocalTurnController {
  const { store, policy, context, sink, emit, now = Date.now, id = () => crypto.randomUUID() } = options
  let active: Attempt | undefined
  const volatile = new Map<string, Attempt>()

  function event(a: Attempt, stage: TurnEvent['stage'], reason?: string, playback?: PlaybackEvent) {
    emit({ ref: a.ref, text: a.text, reply: a.reply, stage, reason, playback })
  }

  function current(a: Attempt): boolean {
    if (active !== a) return false
    const { sceneId, generation } = a.ref
    return store.readScene(sceneId).generation === generation
  }

  function denial(actual: Route, declared: Route): string | undefined {
    const decision = policy.decide({
      ...actual, declared, now: now(), grants: store.readGrants(),
      localOnly: store.readPreferences().localOnly, available: options.available?.(declared) ?? true,
    })
    if (!decision.allowed) return decision.reason
  }

  function reconcile(ref: TurnRef): Recovery {
    return store.reconcile(ref.sceneId, ref.turnId)
  }

  function save(a: Attempt, reply: string, staged = false): boolean {
    a.reply = reply
    try {
      if (!staged) store.stageReply(a.ref, reply)
      staged = true
      store.finishTurn(a.ref)
    } catch {
      // A thrown write may have actually reached disk. Query by turn ID before offering retry.
      let recovered: Recovery | undefined
      try {
        recovered = reconcile(a.ref)
      } catch {
        // No acknowledgment and no read. Retain the last confirmed durability level.
      }
      if (recovered?.state !== 'committed') {
        if (staged || recovered?.state === 'staged') {
          volatile.delete(a.ref.sceneId)
          event(a, 'staged', 'commit-failed')
        } else {
          volatile.set(a.ref.sceneId, a)
          event(a, 'unsaved', 'stage-failed')
        }
        return false
      }
    }
    volatile.delete(a.ref.sceneId)
    a.pending = false
    event(a, 'saved')
    return true
  }

  async function speak(a: Attempt, text: string, replay = false) {
    if (!current(a)) return
    const selection = store.readPreferences().voice
    if (selection.mode === 'off') {
      if (replay) event(a, 'speech-failed', 'voice-off')
      return
    }
    const voice = options.voice?.(selection.voiceId)
    if (!voice || voice.id !== selection.voiceId || !sink) return event(a, 'speech-failed', 'unavailable')
    const check = () => {
      const selected = store.readPreferences().voice
      if (selected.mode !== 'on' || selected.voiceId !== voice.id) return 'voice-changed'
      return denial({ capability: 'voice', destination: voice.route.destination, categories: ['speech'] }, voice.route)
        ?? denial({ capability: 'playback', destination: sink.route.destination, categories: ['audio'] }, sink.route)
    }
    const before = check()
    if (before) return event(a, 'speech-failed', before)
    event(a, 'synthesizing')
    if (!current(a)) return
    const renderDenied = check()
    if (renderDenied) return event(a, 'speech-failed', renderDenied)
    const { signal } = a.abort
    try {
      const clip = await voice.render({ text, voiceId: voice.id, signal })
      if (!current(a)) return
      if (!clip.ok) return event(a, 'speech-failed', clip.reason)
      const { sceneId, generation, turnId } = a.ref
      const key = { sceneId, generation, turnId, playbackId: id() }
      const playbackDenied = check()
      if (playbackDenied) return event(a, 'speech-failed', playbackDenied)
      a.playback = key
      let terminal = false
      let release!: () => void
      const ended = new Promise<void>(resolve => { release = resolve })
      signal.addEventListener('abort', release, { once: true })
      const playing = sink.play(key, clip.value, signal, playback => {
        if (terminal || playback.playbackId !== key.playbackId || playback.sceneId !== sceneId
          || playback.turnId !== turnId || playback.generation !== generation) return
        // During synchronous abort only a matching stop confirmation may be recorded.
        try {
          if (!current(a) && !(a.stopping && playback.status === 'stopped')) return
          terminal = playback.status !== 'started'
          store.recordPlayback(playback)
        } catch {
          terminal = true
          if (a.stopping) {
            a.stopped = playback
            a.logFailed = true
            return
          }
          a.abort.abort()
          try {
            sink.stop(key.playbackId)
          } catch {
            return event(a, 'speech-failed', 'output-stop-unconfirmed')
          }
          event(a, 'speech-failed', 'playback-log-failed')
          return
        }
        if (playback.status === 'failed') event(a, 'speech-failed', playback.reason, playback)
        else if (playback.status === 'started') event(a, 'playing', undefined, playback)
        else if (playback.status === 'finished') event(a, 'saved', undefined, playback)
        else if (a.stopping) a.stopped = playback
        else event(a, 'stopped', undefined, playback)
      })
      try {
        await Promise.race([playing, ended])
      } finally {
        signal.removeEventListener('abort', release)
      }
      if (current(a) && !terminal) event(a, 'speech-failed', 'output-lost')
    } catch {
      if (current(a)) event(a, 'speech-failed', 'failed')
    }
  }

  async function send({ sceneId, text, turnId = id() }: Parameters<TurnController['send']>[0], phone?: PhoneTurn) {
    if (active || !text.trim()) return
    const scene = store.readScene(sceneId)
    const ref = { sceneId, generation: scene.generation, turnId, operationId: id() }
    const held = volatile.get(sceneId)
    if (held && held.ref.generation === scene.generation) {
      return event(held, 'unsaved', 'stage-failed')
    }
    const a: Attempt = { ref, text, abort: new AbortController() }
    active = a
    try {
      try {
        store.beginTurn(ref, text)
      } catch {
        return event(a, 'failed', 'draft-failed')
      }
      a.pending = true
      event(a, 'draft')
      if (!current(a)) return
      const binding = scene.writer
      const writer = binding && (phone?.writer ?? options.writer(binding))
      if (!writer || !binding || writer.id !== binding.id) return event(a, 'failed', 'unavailable')
      if (phone && (binding.mode !== 'fresh' || writer.route.destination.kind !== 'device'
        || binding.destination.kind !== 'device' || !phone.allowed())) return event(a, 'failed', 'phone-denied')
      const built = context.build({ scene, writer, text, signal: a.abort.signal, turnId })
      if (!built.ok) return event(a, 'failed', built.reason)
      if (built.mode !== writer.mode || writer.mode !== binding.mode || built.revision !== scene.revision
        || built.binding.id !== binding.id || built.request.text !== text
        || (built.mode === 'bound' && !isBoundRequest(built.request))) return event(a, 'failed', 'invalid-binding')

      const categories = new Set<Category>(['text', ...built.categories])
      if (built.mode === 'fresh') {
        categories.add('character')
        if (built.request.history.length) categories.add('history')
        if (built.request.character.pins.length) categories.add('pins')
        if (built.request.character.recap !== undefined) categories.add('recap')
      }
      const check = () => denial({ capability: 'writer', destination: binding.destination,
        categories: [...categories] }, writer.route)
      const reason = check()
      if (reason) return event(a, 'failed', reason)
      event(a, 'writing')
      if (!current(a)) return
      if (phone && !phone.allowed()) return event(a, 'failed', 'phone-denied')
      const dispatchDenied = check()
      if (dispatchDenied) return event(a, 'failed', dispatchDenied)
      try {
        store.markDispatched(ref)
      } catch {
        const state = reconcile(ref).state
        return event(a, state === 'draft' ? 'failed' : 'uncertain', 'dispatch-failed')
      }
      let result: Result<string>
      try {
        if (writer.mode === 'fresh' && built.mode === 'fresh') result = await writer.reply(built.request)
        else if (writer.mode === 'bound' && built.mode === 'bound') result = await writer.reply(built.request)
        else return event(a, 'uncertain', 'invalid-binding')
      } catch {
        if (current(a)) event(a, 'uncertain', 'failed')
        return
      }
      if (!current(a)) return
      const changed = check()
      if (changed) return event(a, 'uncertain', changed)
      if (!result.ok) return event(a, result.delivery === 'uncertain' ? 'uncertain' : 'failed', result.reason)
      if (!result.value.trim()) return event(a, 'failed', 'empty')
      if (phone && !phone.allowed()) return event(a, 'uncertain', 'phone-denied')
      if (save(a, result.value) && !phone) await speak(a, result.value)
    } finally {
      if (active === a) active = undefined
    }
  }

  function stop() {
    const a = active
    if (!a) return
    active = undefined
    a.stopping = true
    try {
      a.abort.abort()
      if (a.playback) {
        try {
          sink?.stop(a.playback.playbackId)
        } catch {
          a.stopFailed = true
        }
      }
      if (a.pending) {
        store.cancelTurn(a.ref)
        reconcile(a.ref)
      }
    } finally {
      a.stopping = false
      if (a.stopFailed) event(a, 'speech-failed', 'output-stop-unconfirmed')
      else event(a, 'stopped', a.logFailed ? 'playback-log-failed' : undefined, a.stopped)
    }
  }

  async function retrySave(ref: TurnRef) {
    if (active) return
    const state = reconcile(ref)
    const held = volatile.get(ref.sceneId)
    if (state.state === 'none' || state.ref.operationId !== ref.operationId) return
    if (state.state === 'staged') {
      save({ ref: state.ref, text: state.text, abort: new AbortController() }, state.reply, true)
    } else if (state.state === 'committed') {
      if (held?.ref.operationId === ref.operationId) volatile.delete(ref.sceneId)
      emit({ ref: state.ref, text: state.exchange.user, reply: state.exchange.assistant, stage: 'saved' })
    } else if (held && held.reply && held.ref.operationId === ref.operationId
      && held.ref.generation === store.readScene(ref.sceneId).generation) {
      save(held, held.reply)
    }
  }

  async function replay(sceneId: string, turnId: string) {
    if (active?.pending) return
    const scene = store.readScene(sceneId)
    const pair = scene.exchanges.find(item => item.turnId === turnId)
    if (!pair) return
    stop()
    const ref = { sceneId, turnId, generation: scene.generation, operationId: id() }
    const a: Attempt = { ref, text: pair.user, reply: pair.assistant, abort: new AbortController() }
    active = a
    try {
      await speak(a, pair.assistant, true)
    } finally {
      if (active === a) active = undefined
    }
  }

  function getUnsaved(sceneId: string): TurnEvent | undefined {
    const held = volatile.get(sceneId)
    if (!held || store.readScene(sceneId).generation !== held.ref.generation) return
    return { ref: held.ref, text: held.text, reply: held.reply, stage: 'unsaved', reason: 'stage-failed' }
  }

  return {
    send: input => send(input), sendFromPhone: send, busy: () => !!active,
    stopPhone(turnId) { if (active?.ref.turnId === turnId) stop() },
    stop, recover: sceneId => store.reconcile(sceneId), retrySave, replay, getUnsaved,
    forgetDeletedScene(sceneId) { volatile.delete(sceneId) },
  }
}
