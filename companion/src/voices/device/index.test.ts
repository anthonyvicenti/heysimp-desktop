import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Availability, DeviceTransport } from '../../contracts/index.ts'
import { createPocketVoice, pocketSelection, selectedVoice, textOnly } from './index.ts'

const availability: Availability = {
  status: 'ready', destination: { kind: 'device', id: 'pocket' }, offline: true, reason: 'Preloaded',
}
const text = '   {Keeper} 🌊\n\nA & B?'
const input = { voiceId: 'pocket', text, signal: new AbortController().signal }

function wav(stream = false) {
  const bytes = Buffer.alloc(44 + 4800)
  const length = stream ? 2_000_000_000 : bytes.byteLength - 44
  bytes.write('RIFF')
  bytes.writeUInt32LE(length + 36, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(24000, 24)
  bytes.writeUInt32LE(48000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(length, 40)
  return bytes
}

test('text only, unavailable service, refusal, mismatched voice and unknown processing make zero requests', async () => {
  let calls = 0
  const transport: DeviceTransport = async () => { calls++; throw Error('Unexpected request') }
  const voice = createPocketVoice({ transport, availability })
  assert.equal(selectedVoice(textOnly, voice), undefined)
  assert.equal(selectedVoice(pocketSelection, voice), voice)
  const absent = createPocketVoice({ transport, availability: { ...availability, status: 'absent' } })
  assert.ok(absent.choice.availability.recovery)
  assert.deepEqual(await absent.render(input), { ok: false, reason: 'unavailable', delivery: 'unsent' })
  const denied = createPocketVoice({ transport, availability, allow: () => false })
  const unknown = createPocketVoice({ transport, availability: { ...availability, offline: false } })
  assert.equal(unknown.choice.availability.status, 'unknown')
  for (const result of [await denied.render(input), await unknown.render(input),
    await voice.render({ ...input, voiceId: 'other' })]) {
    assert.deepEqual(result, { ok: false, reason: 'blocked', delivery: 'unsent' })
  }
  assert.equal(calls, 0)
})

test('only the exact reading copy reaches the preloaded voice, returning a transient WAV', async () => {
  const before = Buffer.from(text)
  const calls: Parameters<DeviceTransport>[0][] = []
  const voice = createPocketVoice({ availability, transport: async request => {
    calls.push(request)
    return { status: 200, bytes: wav(), contentType: 'audio/wav' }
  } })
  const payload = { ...input, history: ['private'], pins: ['private'] }
  const result = await voice.render(payload)
  assert.equal(calls.length, 1)
  const [{ path, method, body, contentType }] = calls
  assert.equal(path, '/tts')
  assert.equal(method, 'POST')
  assert.equal(contentType, 'application/x-www-form-urlencoded')
  assert.deepEqual([...new URLSearchParams(String(body))], [['text', text]])
  assert.deepEqual(Buffer.from(payload.text), before)
  assert.ok(result.ok)
  assert.equal(result.value.format, 'wav')
  assert.equal(result.value.bytes.byteLength, 4844)
})

test('only the two exact streamed length markers are repaired after a complete read', async () => {
  const bytes = wav(true)
  const voice = createPocketVoice({ availability, transport: async () => ({ status: 200, bytes }) })
  const result = await voice.render(input)
  assert.ok(result.ok)
  assert.deepEqual(Buffer.from(result.value.bytes), wav())
  assert.equal(bytes.readUInt32LE(40), 2_000_000_000)
  bytes.writeUInt32LE(4800, 40)
  assert.deepEqual(await voice.render(input), { ok: false, reason: 'invalid-audio', delivery: 'delivered' })
})

test('malformed, empty, truncated, oversized, redirected and failed readings yield no clip', async () => {
  const valid = wav()
  for (const bytes of [new Uint8Array(), valid.subarray(0, 44), valid.subarray(0, 4800),
    wav(true).subarray(0, 53), ...[0, 8, 12, 16, 20, 22, 24, 28, 32, 34, 36, 40].map(i => {
      const bad = wav()
      bad[i] ^= 1
      return bad
    })]) {
    const voice = createPocketVoice({ availability, transport: async () => ({ status: 200, bytes }) })
    assert.deepEqual(await voice.render(input), { ok: false, reason: 'invalid-audio', delivery: 'delivered' })
  }
  for (const [status, reason] of [[307, 'blocked'], [503, 'unavailable'], [200, 'too-large']] as const) {
    const voice = createPocketVoice({ availability, transport: async ({ maxBytes }) =>
      ({ status, bytes: status === 200 ? new Uint8Array(maxBytes + 1) : valid }) })
    const result = await voice.render(input)
    assert.ok(!result.ok && result.reason === reason)
  }
})

test('Stop aborts pending speech and leaves no usable clip even after late delivery', async () => {
  const stop = new AbortController()
  let finish!: (value: { status: number; bytes: Uint8Array }) => void
  const signals: AbortSignal[] = []
  const voice = createPocketVoice({ availability, transport: ({ signal }) => {
    signals.push(signal)
    return new Promise(resolve => { finish = resolve })
  } })
  const request = { ...input, signal: stop.signal }
  const pending = voice.render(request)
  stop.abort()
  assert.equal(signals[0].aborted, true)
  assert.deepEqual(await pending, { ok: false, reason: 'canceled', delivery: 'uncertain' })
  finish({ status: 200, bytes: wav(true) })
  assert.deepEqual(await voice.render(request), { ok: false, reason: 'canceled', delivery: 'unsent' })
  assert.equal(signals.length, 1)
})

test('deadline aborts an unresponsive synthesis read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const signals: AbortSignal[] = []
  const voice = createPocketVoice({ availability, timeoutMs: 40, transport: ({ signal }) => {
    signals.push(signal)
    return new Promise(() => {})
  } })
  const pending = voice.render(input)
  t.mock.timers.tick(40)
  assert.deepEqual(await pending, { ok: false, reason: 'timeout', delivery: 'uncertain' })
  assert.equal(signals[0].aborted, true)
})
