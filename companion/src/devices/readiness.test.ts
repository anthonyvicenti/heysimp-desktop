import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DeviceTransport } from '../contracts/index.ts'
import { createInventory, textReadiness } from './index.ts'

const model = { name: 'fixture:latest', size: 8192, details: { format: 'gguf' }, digest: 'a'.repeat(64) }
const reply = (body: unknown) => ({ status: 200, bytes: new TextEncoder().encode(JSON.stringify(body)) })
const trust = { trustedOffline: true }
const retry = { ...trust, retry: true }
function deferred() {
  let resolve!: (value: ReturnType<typeof reply>) => void
  const promise = new Promise<ReturnType<typeof reply>>(finish => { resolve = finish })
  return { promise, resolve }
}
const noVoice: DeviceTransport = async () => { throw Error('No voice') }

test('text checks list models only and never renew or depend on voice', async () => {
  let now = 0
  const requests: string[] = []
  const request: DeviceTransport = async ({ path, method, body }) => {
    requests.push([method, path, String(body)].join(' '))
    if (path === '/openapi.json') return reply({ info: { title: 'Kyutai Pocket TTS API' }, paths: { '/tts': { post: {} } } })
    return reply({ models: [model] })
  }
  const service = createInventory({ ollama: request, pocket: request, now: () => now })
  assert.equal(textReadiness(service.read()).state, 'unverified')
  assert.equal(textReadiness(await service.checkText({ trustedOffline: false })).state, 'unverified')
  assert.deepEqual(requests, [])
  const [left, right] = await Promise.all([service.checkText(retry), service.checkText(retry)])
  assert.deepEqual(left, right)
  assert.equal(textReadiness(left).state, 'one')
  assert.equal(left.voice.status, 'unknown')
  now = 29_999
  await service.checkText(trust)
  assert.deepEqual(requests, ['GET /api/tags undefined'])
  now = 30_000
  assert.equal(textReadiness(service.read()).state, 'unverified')
  const [, both] = await Promise.all([service.checkText(retry), service.check(retry)])
  assert.equal(both.voice.status, 'ready')
  now = 59_999
  await service.checkText(retry)
  now = 60_000
  assert.equal(service.read().voice.status, 'unknown')
  assert.equal(service.read().writer.status, 'ready')
  assert.deepEqual(requests.slice(1), ['GET /api/tags undefined', 'GET /openapi.json undefined', 'GET /api/tags undefined'])
})

test('the saved choice stays distinct from alternatives and a replacement digest is observable', async () => {
  let models = [model, { ...model, name: 'other' }]
  const service = createInventory({ ollama: async () => reply({ models }), pocket: noVoice })
  const first = await service.checkText(retry)
  assert.equal(textReadiness(first).state, 'several')
  const saved = first.writers[0].availability.destination.id
  assert.equal(textReadiness(first, saved).state, 'selected')
  models = models.slice(1)
  const missing = await service.checkText(retry)
  assert.equal(textReadiness(missing, saved).state, 'stale')
  assert.equal(textReadiness(missing).state, 'one')
  models = [{ ...model, digest: 'b'.repeat(64) }]
  const changed = await service.checkText(retry)
  assert.equal(changed.writers[0].availability.destination.id, saved)
  assert.equal(first.writers[0].digest, model.digest)
  assert.equal(changed.writers[0].digest, models[0].digest)
  assert.notEqual(changed.writers[0].digest, first.writers[0].digest)
})

test('missing, incompatible, remote and embedding-only inventories have an actionable explanation', async () => {
  let response: unknown = { models: [] }
  const service = createInventory({ ollama: async () => {
    if (response instanceof Error) throw response
    return reply(response)
  }, pocket: noVoice })
  const check = async () => textReadiness(await service.checkText(retry))
  assert.equal((await check()).state, 'empty')
  for (const bad of [{ ...model, name: 'a:quant-CLOUD' }, { ...model, remote_model: 'a' },
    { ...model, details: { ...model.details, remote_host: 'elsewhere' } }, { ...model, cloud: true },
    { ...model, size: 0 }, { ...model, capabilities: ['embedding'] }, { ...model, digest: {} }]) {
    response = { models: [bad] }
    assert.equal((await check()).state, 'incompatible')
  }
  response = Error('sensitive message', { cause: { code: 'ECONNREFUSED' } })
  const offline = await check()
  assert.equal(offline.state, 'offline')
  assert.doesNotMatch(offline.reason, /install|sensitive/)
  assert.match(offline.next, /check again/)
})

test('a four second deadline releases a hung check and ignores late success', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stalled = deferred()
  let attempts = 0
  const service = createInventory({
    ollama: async () => ++attempts === 1 ? stalled.promise : reply({ models: [{ ...model, name: 'new' }] }),
    pocket: noVoice,
  })
  const pending = service.checkText(trust)
  t.mock.timers.tick(4000)
  assert.equal(textReadiness(await pending).state, 'offline')
  const fresh = await service.checkText(retry)
  stalled.resolve(reply({ models: [model] }))
  await stalled.promise
  assert.equal(fresh.writers[0].model, 'new')
  assert.deepEqual(service.read(), fresh)
})

test('cancellation allows immediate retry and trust withdrawal invalidates even an in-flight listing', async () => {
  const stalled = deferred()
  let attempts = 0
  const service = createInventory({
    ollama: async () => ++attempts === 1 ? stalled.promise : reply({ models: [{ ...model, name: 'new' }] }),
    pocket: noVoice,
  })
  const controller = new AbortController()
  const first = service.checkText({ ...trust, signal: controller.signal })
  controller.abort()
  const second = service.checkText(trust)
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal((await second).writers[0].model, 'new')
  stalled.resolve(reply({ models: [model] }))
  await stalled.promise
  assert.equal(service.read().writers[0].model, 'new')
  const third = service.checkText(retry)
  await service.checkText({ trustedOffline: false })
  assert.equal(textReadiness(await third).state, 'unverified')
  assert.equal(textReadiness(service.read()).state, 'unverified')
})
