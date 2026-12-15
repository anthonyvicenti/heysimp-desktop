import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { BrowserWindow } from 'electron'
import type { DeviceTransport } from '../contracts/index.ts'
import {
  checkVoice, checkWriters, createDesktopPlayback, createDeviceTransport, createInventory, previewAcquisition, previewAssets, readAssets,
} from './index.ts'
import { installAudioOutput, output, type AudioCommand } from './preload.ts'

function profile(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'companion-assets-'))
  t.after(() => rmSync(path, { force: true, recursive: true }))
  return path
}

const signal = new AbortController().signal
const reply = (value: unknown) => ({ status: 200, bytes: new TextEncoder().encode(JSON.stringify(value)) })
const model = { name: 'iris:latest', size: 1024, details: { format: 'gguf' } }
const speech = { info: { title: 'Kyutai Pocket TTS API' }, paths: { '/tts': { post: {} } } }

test('trust and recent evidence are both required, with one probe per endpoint and no implicit restart calls', async t => {
  const profileDir = profile(t)
  let now = 0
  const paths: string[] = []
  const transport: DeviceTransport = async ({ method, path }) => {
    assert.equal(method, 'GET')
    paths.push(path)
    return reply(path === '/openapi.json' ? speech : { models: [
      { ...model, name: 'proxy', remote_host: 'remote' }, { ...model, remote_model: 'another' },
      { ...model, name: 'fake:cloud' }, { ...model, details: {} }, model,
    ] })
  }
  const open = () => createInventory({ profileDir, ollama: transport, pocket: transport, now: () => now })
  const service = open()
  assert.equal(service.read().writer.status, 'unknown')
  assert.equal((await service.check({ trustedOffline: false })).writer.destination.kind, 'unknown')
  assert.equal(paths.length, 0)
  const [first, second] = await Promise.all([service.check({ trustedOffline: true }), service.check({ trustedOffline: true })])
  assert.deepEqual(first, second)
  assert.deepEqual(first.writers.map(w => w.model), ['iris:latest'])
  assert.equal(first.writer.destination.id, 'ollama:iris:latest')
  assert.equal(first.voice.status, 'ready')
  for (let i = 0; i < 10; i++) assert.equal(service.read().writer.status, 'ready')
  await service.check({ trustedOffline: true })
  const restart = open().read()
  assert.equal(restart.writers[0].model, model.name)
  assert.equal(restart.writers[0].availability.status, 'unknown')
  assert.deepEqual(paths, ['/api/tags', '/openapi.json'])
  now = 30_000
  assert.equal(service.read().writer.status, 'unknown')
  await service.check({ trustedOffline: true })
  assert.equal(paths.length, 4)
})

test('empty PC, missing weights, incompatible service and provider exit remain independent', async () => {
  let state = 'empty'
  const service = createInventory({
    ollama: async () => {
      if (state === 'empty') throw Error('private', { cause: { code: 'ECONNREFUSED' } })
      if (state === 'exit') throw Error('private')
      return reply({ models: state === 'ready' ? [model] : [] })
    },
    pocket: async () => reply(state === 'empty' ? {} : speech),
  })
  const check = () => service.check({ trustedOffline: true, retry: true })
  const empty = await check()
  assert.equal(empty.writer.status, 'absent')
  assert.equal(empty.voice.status, 'incompatible')
  state = 'missing'
  assert.equal((await check()).writer.status, 'needs-assets')
  state = 'ready'
  assert.equal((await check()).writer.status, 'ready')
  state = 'exit'
  const unavailable = await check()
  assert.equal(unavailable.writer.status, 'unavailable')
  assert.equal(unavailable.voice.status, 'ready')
  assert.doesNotMatch(JSON.stringify(unavailable), /private/)
})

test('loopback transport permits only fixed methods and paths and rejects oversized or redirected responses', async () => {
  const observed: string[] = []
  const request: typeof fetch = async (url, init) => {
    observed.push(String(url))
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.credentials, 'omit')
    return new Response('abc')
  }
  const ollama = createDeviceTransport('ollama', request)
  const pocket = createDeviceTransport('pocket', request)
  const chat = { signal, maxBytes: 3, path: '/api/chat', method: 'POST' as const, body: '{}' }
  await assert.rejects(ollama({ ...chat, path: '//elsewhere' }))
  await assert.rejects(ollama({ ...chat, signal: AbortSignal.abort() }))
  await assert.rejects(pocket(chat))
  assert.equal(observed.length, 0)
  assert.equal((await ollama(chat)).bytes.length, 3)
  await pocket({ ...chat, path: '/tts', body: new FormData() })
  assert.deepEqual(observed, ['http://127.0.0.1:11434/api/chat', 'http://127.0.0.1:8000/tts'])
  await assert.rejects(ollama({ ...chat, maxBytes: 2 }), /too large/)
  const redirect = createDeviceTransport('ollama', async () => new Response(null, { status: 302 }))
  await assert.rejects(redirect(chat), /Redirect/)
})

function fixture(dir: string, name: string) {
  const gguf = Buffer.alloc(128)
  gguf.write('GGUF')
  gguf.writeUInt32LE(3, 4)
  gguf.writeBigUInt64LE(1n, 8)
  gguf.write(name, 64)
  const header = JSON.stringify({ voice: { dtype: 'F32', shape: [1], data_offsets: [0, 4] } })
  const voice = Buffer.alloc(8 + header.length + 4)
  voice.writeBigUInt64LE(BigInt(header.length))
  voice.write(header, 8)
  const asset = (kind: string, label: string, bytes: Buffer) => ({
    kind, name: label, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  })
  writeFileSync(join(dir, 'model.gguf'), gguf)
  writeFileSync(join(dir, 'voice.safetensors'), voice)
  const path = join(dir, 'set.json')
  const assets = [asset('ollama', name, gguf), asset('pocket', 'default', voice)]
  writeFileSync(path, JSON.stringify({ format: 'heysimp.assets', version: 1, assets }))
  return { path, gguf, voice }
}

test('prepared assets survive restart and an interrupted or changed installation leaves the prior set active', async t => {
  const dir = profile(t)
  const profileDir = join(dir, 'profile')
  mkdirSync(profileDir)
  const { path } = fixture(dir, 'first')
  assert.deepEqual(readAssets(profileDir), [])
  await assert.rejects(previewAssets(path, profileDir, () => 1), /free space/)
  const plan = await previewAssets(path, profileDir)
  assert.equal(plan.downloadBytes, 0)
  assert.deepEqual(readAssets(profileDir), [])
  await plan.install()
  const old = readAssets(profileDir)
  assert.deepEqual(old.map(a => a.name), ['first', 'default'])
  assert.equal(old[0].bytes + old[1].bytes, plan.storageBytes)
  const replacement = fixture(dir, 'second')
  const update = await previewAssets(path, profileDir)
  const abort = new AbortController()
  const installing = update.install(abort.signal)
  abort.abort()
  await assert.rejects(installing)
  assert.deepEqual(readAssets(profileDir), old)
  replacement.voice[replacement.voice.length - 1] = 1
  writeFileSync(join(dir, 'voice.safetensors'), replacement.voice)
  await assert.rejects(update.install(), /checksum/)
  assert.deepEqual(readAssets(profileDir), old)
  replacement.gguf[4] = 9
  writeFileSync(join(dir, 'model.gguf'), replacement.gguf)
  await assert.rejects(previewAssets(path, profileDir), /complete/)
  const estimate = previewAcquisition(1024, 512, 900)
  assert.deepEqual(estimate, { enoughSpace: false, storageBytes: 1024, downloadBytes: 512 })
})

test('simulated IPC opens no output before start, releases on loss and silences on disposal', async () => {
  const ipc = new EventEmitter()
  const frame = {}
  const commands = new EventEmitter()
  const renderer = Object.assign(commands, {
    send(channel: string, id: string, status: string) { ipc.emit(channel, { senderFrame: frame }, id, status) },
  })
  const browser = {
    webContents: {
      ipc, mainFrame: frame, isDestroyed: () => false,
      send(channel: string, command: AudioCommand) { commands.emit(channel, {}, command) },
    },
  } as unknown as BrowserWindow
  const driver = createDesktopPlayback(browser)
  const events: string[] = []
  const audio = {
    async play() { events.push('play') }, pause() { events.push('pause') },
    load() {}, removeAttribute() {}, onplaying: null as (() => void) | null,
  }
  const mediaDevices = new EventTarget()
  const scope = Object.assign(new EventTarget(), { navigator: { mediaDevices } }) as unknown as Window & typeof globalThis
  const dispose = installAudioOutput(renderer, () => audio as unknown as HTMLAudioElement, scope)
  const prepare = () => driver.prepare({ format: 'wav', bytes: new Uint8Array(32) }, signal)
  const first = await prepare()
  assert.equal(events.length, 0)
  first.start(status => events.push(status))
  audio.onplaying?.()
  mediaDevices.dispatchEvent(new Event('devicechange'))
  assert.deepEqual(events, ['play', 'started', 'pause', 'output-lost'])
  const next = await prepare()
  next.start(status => events.push(status))
  first.stop()
  assert.equal(events.at(-1), 'play')
  driver.dispose()
  assert.equal(events.at(-1), 'pause')
  dispose()
  assert.equal(ipc.listenerCount(output.state), 0)
  assert.equal(commands.listenerCount(output.command), 0)
})

test('a fictional acquisition reports storage and transfer before approval and never loads the provider', async t => {
  const dir = profile(t)
  const profileDir = join(dir, 'profile')
  mkdirSync(profileDir)
  const acquire = t.mock.fn(() => fixture(dir, 'local'))
  const load = t.mock.fn(async () => reply({ models: [model] }))
  const service = createInventory({ profileDir, ollama: load, pocket: load })
  const preview = previewAcquisition(1024, 512, 2048)
  assert.deepEqual(preview, { enoughSpace: true, storageBytes: 1024, downloadBytes: 512 })
  assert.equal(acquire.mock.callCount(), 0)
  const { path } = acquire()
  const plan = await previewAssets(path, profileDir)
  const install = t.mock.fn(plan.install)
  await install()
  assert.equal(install.mock.callCount(), 1)
  assert.equal(acquire.mock.callCount(), 1)
  assert.equal(readAssets(profileDir).length, 2)
  assert.equal(service.read().writer.status, 'unknown')
  assert.equal(load.mock.callCount(), 0)
})

test('rechecking a selected writer after restart skips speech, and a voice check skips the writer', async () => {
  const paths: string[] = []
  const transport: DeviceTransport = async ({ path }) => {
    paths.push(path)
    return reply(path === '/api/tags' ? { models: [model] } : speech)
  }
  const result = await checkWriters(transport, signal)
  assert.equal(result.writers[0].model, model.name)
  assert.deepEqual(paths.splice(0), ['/api/tags'])
  assert.equal((await checkVoice(transport, signal)).status, 'ready')
  assert.deepEqual(paths, ['/openapi.json'])
})
