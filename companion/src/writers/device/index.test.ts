import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Availability, DeviceTransport, FreshRequest } from '../../contracts/index.ts'
import { createOllamaWriter, sampleWriter, type OllamaOptions } from './index.ts'

const model = 'harbor/lantern:4b-q4_K_M'
const availability: Availability = {
  status: 'ready', destination: { id: 'local-lantern', kind: 'device' }, offline: true, reason: 'Installed',
}
const line: FreshRequest = {
  character: { name: 'Iris', role: 'Keeper', opening: 'Welcome!', pins: ['The clock runs fast.'] },
  history: [{ user: 'Blue?', assistant: '*Nods.*' }, { user: 'The door is turquoise.', assistant: '🌊' }],
  text: 'Watch my game?\n\n{Paint dries.}', signal: new AbortController().signal,
}
const exact = '  *Turns.*\n\n{Turquoise} 🌊  '
const complete = { model, done: true, message: { role: 'assistant', content: exact } }
const response = (body: unknown, status = 200) => ({ status, bytes: new TextEncoder().encode(JSON.stringify(body)) })

function writer(transport: DeviceTransport, options: Partial<OllamaOptions> = {}) {
  return createOllamaWriter({ model, availability, transport, ...options })
}

test('labeled sample remembers paint without external calls or hidden state', async () => {
  assert.equal(sampleWriter.choice.kind, 'sample')
  assert.equal(sampleWriter.choice.label, 'Scripted preview')
  assert.equal(sampleWriter.choice.availability.offline, true)
  const history = [{ user: 'Let’s paint it green!', assistant: 'Green!' }]
  const first = await sampleWriter.reply({ ...line, text: history[0].user, history: [] })
  assert.ok(first.ok && first.value.includes('Green'))
  const next = await sampleWriter.reply({ ...line, text: 'What color?', history })
  assert.ok(next.ok && next.value.includes('Green'))
  const fresh = await sampleWriter.reply({ ...line, text: 'A new story', history: [] })
  assert.ok(fresh.ok && !fresh.value.includes('Green'))
})

test('one ordered POST preserves supplied text and returns the exact final answer', async () => {
  const calls: Parameters<DeviceTransport>[0][] = []
  const adapter = writer(async request => {
    calls.push(request)
    return response(complete)
  })
  const character = { ...line.character, privateNote: 'never included' }
  assert.deepEqual(await adapter.reply({ ...line, character }), { ok: true, value: exact })
  assert.equal(calls.length, 1)
  const sent = calls[0]
  assert.equal(sent.method, 'POST')
  assert.equal(sent.path, '/api/chat')
  assert.equal(sent.contentType, 'application/json')
  assert.equal(typeof sent.body, 'string')
  assert.deepEqual(JSON.parse(String(sent.body)), {
    model, stream: false,
    messages: [
      { role: 'system', content: JSON.stringify(line.character) },
      { role: 'user', content: 'Blue?' }, { role: 'assistant', content: '*Nods.*' },
      { role: 'user', content: 'The door is turquoise.' }, { role: 'assistant', content: '🌊' },
      { role: 'user', content: line.text },
    ],
  })
})

test('unknown processing, cloud identifiers, missing models and refused grants never dispatch', async () => {
  let calls = 0
  for (const selection of [
    { availability: { ...availability, offline: false } },
    { availability: { ...availability, destination: { kind: 'unknown', id: 'local' } } },
    { availability: { ...availability, status: 'absent' } },
    { model: 'sample:cloud' }, { model: 'sample:4b-cloud' }, { model: 'https://example.invalid/' },
    { remote_host: 'example.invalid' }, { remote_model: 'remote' }, { allow: () => false },
  ] satisfies Partial<OllamaOptions>[]) {
    const adapter = writer(async () => { calls++; return response(complete) }, selection)
    const result = await adapter.reply(line)
    assert.ok(!result.ok && result.delivery === 'unsent')
    if (!('allow' in selection)) assert.notEqual(adapter.choice.availability.status, 'ready')
  }
  assert.equal(calls, 0)
})

test('redirect, incomplete, remote, malformed, empty and unavailable responses never cause fallback', async () => {
  const cases = [
    [response({}, 307), 'blocked'],
    [response({}, 404), 'unavailable'],
    [response({ ...complete, done: false }), 'incomplete'],
    [response({ ...complete, done_reason: 'length' }), 'incomplete'],
    [response({ ...complete, message: { role: 'user', content: exact } }), 'incomplete'],
    [response({ ...complete, message: { role: 'assistant', content: ' \n ' } }), 'empty'],
    [response({ ...complete, remote_host: 'example.invalid' }), 'blocked'],
    [response({ ...complete, model: 'other' }), 'blocked'],
    [{ status: 200, bytes: Uint8Array.of(123) }, 'incomplete'],
    [{ status: 200, bytes: new Uint8Array(1_048_577) }, 'too-large'],
  ] as const
  for (const [reply, reason] of cases) {
    let calls = 0
    const result = await writer(async () => { calls++; return reply }).reply(line)
    assert.ok(!result.ok)
    assert.equal(result.reason, reason)
    assert.equal(calls, 1)
  }
})

test('Stop reaches the transport and discards an uncooperative delayed response', async () => {
  const controller = new AbortController()
  const signals: AbortSignal[] = []
  let finish!: (value: ReturnType<typeof response>) => void
  const adapter = writer(request => {
    signals.push(request.signal)
    return new Promise(resolve => { finish = resolve })
  })
  const pending = adapter.reply({ ...line, signal: controller.signal })
  controller.abort()
  assert.equal(signals[0].aborted, true)
  assert.deepEqual(await pending, { ok: false, reason: 'canceled', delivery: 'uncertain' })
  finish(response(complete))
  assert.deepEqual(await adapter.reply({ ...line, signal: controller.signal }),
    { ok: false, reason: 'canceled', delivery: 'unsent' })
  assert.equal(signals.length, 1)
})

test('time limit releases the request even when the provider never finishes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = writer(() => new Promise(() => {}), { timeoutMs: 200 }).reply(line)
  t.mock.timers.tick(200)
  assert.deepEqual(await pending, { ok: false, reason: 'timeout', delivery: 'uncertain' })
})
