import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { desktopTest } from '../text/desktop.ts'
import { harbor, wav } from '../../fixtures/index.ts'
import { createMutedSink } from '../../src/audio/index.ts'
import type { HostOptions } from '../../src/host/index.ts'

export type App = ReturnType<ReturnType<typeof desktopTest>['open']>
export const model = 'iris:latest'
export const voice = { mode: 'on' as const, voiceId: 'pocket' }
export const off = { mode: 'off' as const }

function prepared(dir: string) {
  const modelBytes = Buffer.alloc(64)
  modelBytes.write('GGUF')
  modelBytes.writeUInt32LE(3, 4)
  modelBytes.writeBigUInt64LE(1n, 8)
  const header = Buffer.from('{"sample":{"dtype":"F32","shape":[1],"data_offsets":[0,4]}}')
  const voiceBytes = Buffer.alloc(header.length + 12)
  voiceBytes.writeBigUInt64LE(BigInt(header.length))
  header.copy(voiceBytes, 8)
  function asset(kind: string, name: string, path: string, data: Buffer) {
    writeFileSync(join(dir, path), data)
    return { kind, name, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }
  }
  const path = join(dir, 'fixture.json')
  writeFileSync(path, JSON.stringify({ format: 'heysimp.assets', version: 1, assets: [
    asset('ollama', model, 'model.gguf', modelBytes),
    asset('pocket', 'default', 'voice.safetensors', voiceBytes),
  ] }))
  return path
}

export function rig() {
  const f = desktopTest()
  const requests: { path: string; sent: number; received: number; atMs: number }[] = []
  const calls = (path: string) => requests.filter(item => item.path === path).length
  const sink = createMutedSink()
  const archive = join(f.profileDir, 'selected.json')
  const service = {
    models: [{ name: model, details: { format: 'gguf' }, size: 64 }],
    async reply(_body: string): Promise<string> { return harbor.turns[(calls('/api/chat') - 1) % 2].assistant },
    async read(_text: string): Promise<Uint8Array> { return wav() },
  }
  const request: typeof fetch = async (url, init) => {
    const { origin, pathname: path } = new URL(String(url))
    const writer = path === '/api/tags' || path === '/api/chat'
    assert.equal(origin, writer ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:8000')
    assert.equal(init?.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    const body = String(init.body ?? '')
    const item = { path, sent: Buffer.byteLength(body), received: 0, atMs: f.time.now() }
    requests.push(item)
    let data: Uint8Array
    const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
    switch (path) {
      case '/api/tags': data = json({ models: service.models }); break
      case '/openapi.json': data = json({
        info: { title: 'Kyutai Pocket TTS API' }, paths: { '/tts': { post: {} } },
      }); break
      case '/api/chat':
        assert.equal(JSON.parse(body).model, model)
        data = json({ done: true, model, message: { role: 'assistant', content: await service.reply(body) } })
        break
      case '/tts': {
        const form = new URLSearchParams(body)
        assert.deepEqual([...form.keys()], ['text'])
        data = await service.read(form.get('text')!)
        break
      }
      default: return f.guard.hit('remoteCalls')
    }
    item.received = data.byteLength
    return new Response(new Uint8Array(data), {
      headers: { 'content-type': path === '/tts' ? 'audio/wav' : 'application/json' },
    })
  }
  const files = {
    async choose(kind: string) { return kind === 'assets' ? prepared(f.profileDir) : archive },
    async confirmAssets(summary: string) { return summary.includes('no download') },
  }
  return {
    ...f, archive, requests, calls, service, sink, request,
    launch(bundled = false, extra: HostOptions = {}) { return f.open({ files, sink, request, ...extra }, bundled) },
    async configure(app: App, enable = true) {
      app.click('Check this PC')
      await app.idle()
      if (enable) app.click('Choose Pocket TTS · Preloaded voice')
      app.click('Choose Ollama · ' + model)
      assert.equal(app.view().screen, 'chat')
      assert.equal(app.view().voice.mode, enable ? 'on' : 'off')
    },
  }
}

export function edit(app: App, selector: string, text: string) {
  const input = app.doc.querySelector<HTMLInputElement>(selector)
  assert.ok(input, selector)
  input.value = text
  input.dispatchEvent(new app.doc.defaultView!.Event('input'))
}
