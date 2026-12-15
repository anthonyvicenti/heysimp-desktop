import assert from 'node:assert/strict'
import {
  fixtureBudget, isBoundRequest, type ActivityEvent, type AudioSink, type BoundWriter,
  type DeviceTransport, type Entitlement, type FreshWriter, type PlaybackEvent,
  type Result, type Scene, type SceneStore, type Voice,
} from '../src/contracts/index.ts'
import { assertFields, harbor, offers } from './goldens.ts'
export * from './goldens.ts'

export function clock() {
  let time = 0
  return {
    now: () => time,
    advance(ms: number) {
      assert.ok(Number.isSafeInteger(ms) && ms >= 0)
      time += ms
      return time
    },
  }
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

// Never hold arguments, even on failure. Inline assertions are for synthetic requests only.
export function spy() {
  const fields: string[][] = []
  return {
    fields,
    get calls() { return fields.length },
    record(value: object) { fields.push(Object.keys(value).sort()) },
  }
}

export function forbidden() {
  const counts = { remoteCalls: 0, discoveryTimers: 0, microphoneStarts: 0, plays: 0 }
  function hit(kind: keyof typeof counts): never {
    counts[kind]++
    throw new Error('Unexpected ' + kind)
  }
  const transport: DeviceTransport = async () => hit('remoteCalls')
  return { counts, hit, transport }
}

export function fakeTransport(handler = forbidden().transport) {
  const calls = spy()
  const transport: DeviceTransport = async input => {
    input.signal.throwIfAborted()
    calls.record(input)
    return handler(input)
  }
  return { transport, spy: calls }
}

export function assertUnique(events: readonly ActivityEvent[]) {
  const ids = events.map(e => JSON.stringify([e.source, e.runId, e.id]))
  assert.equal(new Set(ids).size, ids.length, 'Repeated occurrence')
}

export function assertTerminal(events: readonly PlaybackEvent[], expected: 'stopped' | 'finished' | 'failed') {
  assert.ok(events.length > 0)
  for (const event of events) {
    for (const k of ['sceneId', 'turnId', 'generation', 'playbackId'] as const) {
      assert.equal(event[k], events[0][k])
    }
  }
  const started = expected === 'finished' || events[0].status === 'started'
  assert.deepEqual(events.map(event => event.status), started ? ['started', expected] : [expected])
}

const device = { id: 'fixture', kind: 'device' } as const
async function response<T>(signal: AbortSignal, value: T | Promise<T>, calls: ReturnType<typeof spy>,
  input: object): Promise<Result<T>> {
  if (signal.aborted) return { ok: false, reason: 'canceled', delivery: 'unsent' }
  calls.record(input)
  const result = await value
  return signal.aborted ? { ok: false, reason: 'canceled', delivery: 'delivered' } : { ok: true, value: result }
}

export function fakeWriter(answer: string | Promise<string> = harbor.turns[0].assistant, calls = spy()): FreshWriter {
  return {
    id: 'fixture', mode: 'fresh', budget: fixtureBudget,
    route: { capability: 'writer', destination: device, categories: ['text', 'character', 'history', 'pins', 'recap'] },
    async reply(input) {
      assertFields(input, ['character', 'history', 'text', 'signal'])
      return response(input.signal, answer, calls, input)
    },
  }
}

export function fakeSession(id: string, calls = spy()): BoundWriter {
  return {
    id, mode: 'bound', route: { capability: 'writer', destination: { kind: 'remote', id }, categories: ['text'] },
    async reply(input) {
      assert.ok(isBoundRequest(input), 'Session accepts text and signal only')
      return response(input.signal, 'Hello!', calls, input)
    },
  }
}

// 100 ms of mono PCM silence at 24 kHz.
export function wav() {
  const bytes = Buffer.alloc(44 + 4800)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(24000, 24)
  bytes.writeUInt32LE(48000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  return new Uint8Array(bytes)
}

export function fakeVoice(calls = spy()): Voice {
  return {
    id: 'fixture', route: { capability: 'voice', destination: device, categories: ['speech'] },
    async render(input) {
      assertFields(input, ['text', 'voiceId', 'signal'])
      return response(input.signal, { format: 'wav' as const, bytes: wav() }, calls, input)
    },
  }
}

export function fakeSink(finish: Promise<void> = Promise.resolve()): AudioSink {
  const active = new Map<string, () => void>()
  return {
    route: { capability: 'playback', destination: device, categories: ['audio'] },
    async play(id, _clip, signal, emit) {
      const stopped = deferred<void>()
      const stop = () => stopped.resolve()
      active.set(id.playbackId, stop)
      signal.addEventListener('abort', stop, { once: true })
      try {
        if (signal.aborted) return emit({ ...id, status: 'stopped' })
        emit({ ...id, status: 'started' })
        const status = await Promise.race([stopped.promise.then(() => 'stopped' as const),
          finish.then(() => 'finished' as const)])
        emit({ ...id, status })
      } finally {
        active.delete(id.playbackId)
        signal.removeEventListener('abort', stop)
      }
    },
    stop(playbackId) { active.get(playbackId)?.() },
  }
}

export function fakeReceipt(index: number): Entitlement {
  const { offer, available } = offers[index]
  return {
    offer, origin: 'direct', rights: !available ? 'unavailable' : offer.edition === 'preview' ? 'preview' : 'full',
    restore: available ? 'available' : 'unavailable',
  }
}

export function fakeStore(scene: Scene): Pick<SceneStore, 'profileId' | 'readScene' | 'saveDraft'> {
  let row = structuredClone(scene)
  return {
    profileId: 'fixture',
    readScene(id) { assert.equal(id, row.id); return structuredClone(row) },
    saveDraft(id, draft) { assert.equal(id, row.id); row = { ...row, draft } },
  }
}
