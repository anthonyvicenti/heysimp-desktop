import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BoundRequest, Route } from '../../contracts/index.ts'
import { createSessionFixture, createSessionWriter, type SessionTicket } from './index.ts'

const approved = { localOnly: () => false, allow: () => true }
const input = (): BoundRequest => ({ text: 'Hello', signal: new AbortController().signal })
const answer = (ticket: SessionTicket, text = '   *Looks south.*\n\n{Hello!} 🌊  ') =>
  ({ ...ticket, text, role: 'assistant', final: true })

test('South receives exactly one new line, never local character, history, pins or recap', async () => {
  const fixture = createSessionFixture()
  const local = {
    history: [{ user: 'Old line', assistant: 'Old reply' }],
    character: { name: 'Local keeper', pins: ['private'], recap: 'Off screen' },
  }
  const writer = createSessionWriter(fixture.offers[1], approved)
  assert.equal(writer.id, 'story-south')
  assert.equal(writer.choice.label, 'South · Simulated')
  assert.equal(writer.choice.availability.status, 'ready')
  assert.equal(writer.manual, false)
  assert.deepEqual(writer.route, {
    capability: 'writer', categories: ['text'], destination: { kind: 'remote', id: 'fixture:story-south' },
  })
  const injected = { ...input(), ...local }
  // @ts-expect-error Fresh input cannot be forwarded even when runtime fields are present.
  assert.deepEqual(await writer.reply(injected), { ok: false, reason: 'blocked', delivery: 'unsent' })
  fixture.answer = ticket => answer(ticket)
  const result = await writer.reply(input())
  assert.deepEqual(result, { ok: true, value: '   *Looks south.*\n\n{Hello!} 🌊  ' })
  assert.equal(fixture.calls.length, 1)
  const [sent] = fixture.calls
  assert.equal(sent.sessionId, 'story-south')
  assert.equal(sent.input.text, 'Hello')
  assert.deepEqual(Object.keys(sent.input).sort(), ['signal', 'text'])
  assert.ok(sent.input.signal instanceof AbortSignal)
})

test('grant is specific to the selected story and local-only blocks remote or unknown processing', async () => {
  const fixture = createSessionFixture()
  let localOnly = false
  const permitted = { localOnly: () => localOnly, allow: (route: Route) => route.destination.id === 'fixture:story-south' }
  const [north, south] = fixture.offers.map(offer => createSessionWriter(offer, permitted))
  assert.equal(north.choice.label, 'North · Simulated')
  assert.notEqual(north.route.destination.id, south.route.destination.id)
  assert.equal((await north.reply(input())).ok, false)
  assert.equal((await south.reply(input())).ok, true)
  localOnly = true
  assert.deepEqual(await south.reply(input()), { ok: false, reason: 'blocked', delivery: 'unsent' })
  const unknown = createSessionWriter({ ...fixture.offers[1], processing: 'unknown' }, permitted)
  assert.equal((await unknown.reply(input())).ok, false)
  assert.deepEqual(fixture.calls.map(call => call.sessionId), ['story-south'])
})

test('missing selection or answer capabilities leave only manual copy and paste', async () => {
  const fixture = createSessionFixture()
  const [source] = fixture.offers
  for (const missing of ['exactSession', 'assistantOnly', 'correlated']) {
    const writer = createSessionWriter({
      ...source, capabilities: { ...source.capabilities, [missing]: false },
    }, approved)
    assert.equal(writer.manual, true)
    assert.equal(writer.choice.availability.status, 'incompatible')
    assert.match(writer.choice.availability.recovery ?? '', /manual copy and paste/)
    assert.equal((await writer.reply(input())).ok, false)
  }
  const unbound = createSessionWriter({ ...source, bind: undefined }, approved)
  assert.equal(unbound.manual, true)
  assert.equal(fixture.calls.length, 0)
})

test('wrong session, tool output, partial and mismatched replies never become prose or prompt a resend', async () => {
  for (const change of [
    { sessionId: 'story-north' }, { requestId: 'other' }, { role: 'tool' }, { final: false },
    { tool_calls: [{ name: 'other' }] }, { text: undefined },
  ]) {
    const fixture = createSessionFixture()
    fixture.answer = ticket => ({ ...answer(ticket), ...change })
    const writer = createSessionWriter(fixture.offers[1], approved)
    assert.deepEqual(await writer.reply(input()), { ok: false, reason: 'incomplete', delivery: 'uncertain' })
    assert.equal(fixture.calls.length, 1)
  }
})

test('a duplicate answer cannot complete a second request with identical text', async () => {
  const fixture = createSessionFixture()
  const writer = createSessionWriter(fixture.offers[1], approved)
  assert.equal((await writer.reply(input())).ok, true)
  const { sessionId, requestId } = fixture.calls[0]
  fixture.answer = () => answer({ sessionId, requestId })
  assert.deepEqual(await writer.reply(input()), { ok: false, reason: 'incomplete', delivery: 'uncertain' })
  assert.equal(fixture.calls.length, 2)
  assert.notEqual(fixture.calls[1].requestId, requestId)
})

test('disconnection before dispatch is unsent, a lost acknowledgment remains uncertain after reconnect', async () => {
  const fixture = createSessionFixture()
  const writer = createSessionWriter(fixture.offers[1], approved)
  fixture.answer = () => new Promise(() => {})
  const pending = writer.reply(input())
  fixture.disconnect(writer.id)
  assert.equal(writer.choice.availability.status, 'unavailable')
  assert.deepEqual(await pending, { ok: false, reason: 'unavailable', delivery: 'uncertain' })
  assert.deepEqual(await writer.reply(input()), { ok: false, reason: 'unavailable', delivery: 'unsent' })
  fixture.reconnect(writer.id)
  assert.equal(writer.choice.availability.status, 'ready')
  assert.equal(fixture.calls.length, 1)
})

test('Stop and rebinding discard late output without disturbing a new session', async () => {
  for (const source of ['signal', 'rebind']) {
    const fixture = createSessionFixture()
    let release!: () => void
    fixture.answer = ticket => new Promise(resolve => { release = () => resolve(answer(ticket)) })
    const [north, south] = fixture.offers.map(offer => createSessionWriter(offer, approved))
    const controller = new AbortController()
    const pending = south.reply({ text: 'Hello', signal: controller.signal })
    assert.equal((await south.reply(input())).ok, false)
    if (source === 'signal') controller.abort()
    else south.cancel()
    assert.deepEqual(await pending, { ok: false, reason: 'canceled', delivery: 'uncertain' })
    assert.equal(fixture.calls[0].input.signal.aborted, true)
    fixture.answer = ticket => answer(ticket, 'North only.')
    const next = north.reply(input())
    release()
    assert.deepEqual(await next, { ok: true, value: 'North only.' })
    assert.deepEqual(fixture.calls.map(call => call.sessionId), ['story-south', 'story-north'])
  }
})

test('revocation after dispatch withholds an otherwise matching reply', async () => {
  const fixture = createSessionFixture()
  let allowed = true
  const writer = createSessionWriter(fixture.offers[1], { ...approved, allow: () => allowed })
  const pending = writer.reply(input())
  allowed = false
  assert.deepEqual(await pending, { ok: false, reason: 'blocked', delivery: 'uncertain' })
  assert.equal(fixture.calls.length, 1)
})

test('a throwing local status read disables only the affected story', async () => {
  const fixture = createSessionFixture()
  const broken = createSessionWriter({
    ...fixture.offers[0], connected() { throw Error('Synthetic local status unavailable') },
  }, approved)
  const healthy = createSessionWriter(fixture.offers[1], approved)
  assert.equal(broken.manual, true)
  assert.equal(broken.choice.availability.status, 'unavailable')
  assert.deepEqual(await broken.reply(input()), { ok: false, reason: 'unavailable', delivery: 'unsent' })
  assert.equal(healthy.choice.availability.status, 'ready')
  assert.equal((await healthy.reply(input())).ok, true)
  assert.deepEqual(fixture.calls.map(call => call.sessionId), ['story-south'])
})

test('Stop releases the same session immediately, before a canceled attempt settles', async () => {
  const fixture = createSessionFixture()
  let release!: () => void
  fixture.answer = ticket => new Promise(resolve => { release = () => resolve(answer(ticket, 'late')) })
  const writer = createSessionWriter(fixture.offers[1], approved)
  const stop = new AbortController()
  const pending = writer.reply({ text: 'First', signal: stop.signal })
  stop.abort()
  fixture.answer = ticket => answer(ticket, 'Fresh answer')
  const next = writer.reply(input())
  release()
  assert.deepEqual(await pending, { ok: false, reason: 'canceled', delivery: 'uncertain' })
  assert.deepEqual(await next, { ok: true, value: 'Fresh answer' })
  assert.equal(fixture.calls.length, 2)
})
