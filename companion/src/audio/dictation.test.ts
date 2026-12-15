import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { openSceneStore } from '../storage/index.ts'
import { capturePCM, createDictation, linuxCapture, type CaptureDriver } from './dictation.ts'

function fixture(t: TestContext) {
  const store = openSceneStore(':memory:')
  t.after(() => store.close())
  store.saveCharacter({ id: 'iris', name: 'Iris', role: 'Keeper', opening: 'Hello' })
  store.createScene({ id: 'room', title: 'Room', characterId: 'iris' })
  store.saveDraft('room', 'Typed')
  const f = {
    scene: 'room', focused: true, inputs: 0, tracks: 0, supported: true,
    lost: () => {}, calls: [] as Request[], samples: Float32Array.of(0.3, -0.4),
    health: async () => Response.json({ status: 'ok' }), recognize: async () => Response.json({ text: 'Dictated' }),
  }
  const capture: CaptureDriver = {
    supported: () => f.supported,
    open(lost) {
      f.lost = lost
      f.inputs++
      f.tracks++
      return {
        release() { f.tracks--; return f.samples },
        cancel() { f.tracks-- },
      }
    },
  }
  const mic = createDictation({
    store, capture, scene: () => f.scene, focused: () => f.focused, change() {},
    async request(url, init) {
      f.calls.push(new Request(url, init))
      return String(url).endsWith('/health') ? f.health() : f.recognize()
    },
  })
  t.after(() => mic.stop(true))
  function act(phase: Parameters<typeof mic.act>[0]['phase'], operationId = 'hold') {
    return mic.act({ type: 'dictate', phase, operationId })
  }
  return Object.assign(f, { mic, act, store, read: () => store.readScene('room') })
}

test('only an approved hold starts input, release closes before local transcription into an editable draft', async t => {
  const f = fixture(t)
  await f.act('press')
  assert.equal(f.calls.length + f.inputs, 0)
  await f.act('enable')
  assert.equal(f.inputs, 0)
  assert.equal(f.mic.view().dictation, 'ready')
  await f.act('press')
  await f.act('press', 'newer')
  await f.act('release', 'newer')
  assert.equal(f.tracks, 1)
  assert.equal(f.mic.view().dictation, 'listening')
  const release = f.act('release')
  assert.equal(f.tracks, 0)
  assert.equal(f.mic.view().dictation, 'transcribing')
  await f.act('release')
  await release
  assert.equal(f.mic.view().dictation, 'ready')
  assert.equal(f.read().draft, 'Typed Dictated')
  f.store.saveDraft('room', 'Corrected')
  assert.equal(f.read().draft, 'Corrected')
  assert.equal(f.read().exchanges.length, 0)
  assert.equal(f.samples.every(value => value === 0), true)
  assert.deepEqual(f.calls.map(r => r.url), ['/health', '/health', '/inference'].map(path => 'http://127.0.0.1:8178' + path))
  assert.ok(f.calls.every(r => r.credentials === 'omit' && r.redirect === 'error' && r.cache === 'no-store'))
  const form = await f.calls[2].formData()
  const file = form.get('file')
  assert.ok(file instanceof Blob)
  assert.equal(file.size, 48)
  assert.equal(form.get('response_format'), 'json')
})

test('unsupported input or recognizer gives setup guidance with zero captures', async t => {
  for (const unsupported of ['capture', 'offline']) {
    const f = fixture(t)
    f.supported = unsupported !== 'capture'
    f.health = async () => Response.json({ status: 'loading' })
    await f.act('enable')
    await f.act('press')
    assert.equal(f.mic.view().dictation, 'unavailable')
    assert.match(f.mic.view().guidance ?? '', /8178/)
    assert.equal(f.inputs, 0)
    assert.equal(f.calls.length, f.supported ? 1 : 0)
  }
})

test('late availability after revocation, Stop or lost focus cannot enable capture', async t => {
  for (const action of ['revoke', 'stop', 'blur']) {
    const f = fixture(t)
    let resume!: (r: Response) => void
    f.health = () => new Promise(resolve => { resume = resolve })
    const enabling = f.act('enable')
    if (action === 'revoke') await f.act('revoke')
    if (action === 'stop') f.mic.stop()
    if (action === 'blur') f.focused = false
    resume(Response.json({ status: 'ok' }))
    await enabling
    f.focused = true
    await f.act('press')
    assert.equal(f.inputs, 0)
    assert.equal(f.mic.busy(), false)
  }
})

test('capture loss, blur, timeout, Stop, revoke and navigation discard a held recording', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const action of ['lost', 'blur', 'timeout', 'stop', 'revoke', 'scene', 'cancel']) {
    const f = fixture(t)
    await f.act('enable')
    await f.act('press')
    assert.equal(f.tracks, 1)
    if (action === 'lost') f.lost()
    if (action === 'blur') f.focused = false
    if (action === 'timeout') t.mock.timers.tick(30_000)
    if (action === 'stop') f.mic.stop()
    if (action === 'revoke' || action === 'cancel') await f.act(action)
    if (action === 'scene') f.scene = 'other'
    await f.act('release')
    assert.equal(f.tracks, 0)
    assert.equal(f.calls.length, 1)
    assert.equal(f.read().draft, 'Typed')
    assert.equal(f.mic.busy(), false)
  }
})

test('late recognition after stop, cancellation, revoke, blur, scene change or draft edit never overwrites or sends', async t => {
  for (const action of ['stop', 'cancel', 'revoke', 'blur', 'scene', 'edit']) {
    const f = fixture(t)
    await f.act('enable')
    await f.act('press')
    let resume!: (r: Response) => void
    let started!: () => void
    const starting = new Promise<void>(resolve => { started = resolve })
    f.recognize = () => new Promise(resolve => { resume = resolve; started() })
    const pending = f.act('release')
    await starting
    if (action === 'stop') f.mic.stop()
    if (action === 'cancel' || action === 'revoke') await f.act(action)
    if (action === 'blur') f.focused = false
    if (action === 'scene') f.scene = 'other'
    if (action === 'edit') f.store.saveDraft('room', 'Edited')
    resume(Response.json({ text: 'Late' }))
    await pending
    assert.equal(f.tracks, 0)
    assert.equal(f.read().draft, action === 'edit' ? 'Edited' : 'Typed')
    assert.equal(f.read().exchanges.length, 0)
    assert.equal(f.mic.busy(), false)
  }
})

test('the host bounds raw PCM and terminates an injected recorder on release, loss and overflow', () => {
  if (process.env.COMPANION_MUTED) assert.equal(linuxCapture.supported(), false)
  for (const action of ['release', 'cancel', 'lost', 'overflow', 'empty']) {
    let stops = 0
    let lost = 0
    const recorder = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), kill(signal: string) { assert.equal(signal, 'SIGKILL'); stops++; return true },
    })
    const capture = capturePCM(recorder, () => { lost++ })
    if (action !== 'empty') recorder.stdout.write(Buffer.from([0, 128, 0, 64]))
    if (action === 'overflow') recorder.stdout.write(Buffer.alloc(16_000 * 30 * 2))
    if (action === 'lost') recorder.emit('exit', 1)
    if (action === 'cancel') capture.cancel()
    if (action === 'release') assert.deepEqual(Array.from(capture.release()), [-1, 0.5])
    else assert.throws(capture.release, /Missing/)
    capture.cancel()
    assert.equal(stops, 1)
    assert.equal(lost, Number(action === 'lost' || action === 'overflow'))
    assert.equal(recorder.stdout.destroyed, true)
  }
})
