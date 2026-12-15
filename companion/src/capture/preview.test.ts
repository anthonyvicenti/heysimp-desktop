import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import { captureSupport } from './index.ts'

// Exercise the shipped preload against a synthetic media stream, with no Electron process or display.
const preload = buildSync({
  entryPoints: [fileURLToPath(new URL('./capture-preload.ts', import.meta.url))],
  platform: 'node', target: 'node24', format: 'cjs', external: ['electron'], bundle: true, write: false,
}).outputFiles[0].text
const html = readFileSync(new URL('./capture.html', import.meta.url), 'utf8')

async function picker(t: TestContext, surfaces: (string | undefined)[], audio = false, accepted = true) {
  const { window } = new JSDOM(html)
  const { document } = window
  const button = (id: string) => document.querySelector<HTMLButtonElement>('#' + id)!
  const status = document.querySelector('[role=status]')!
  const video = document.querySelector('video')!
  const played: unknown[] = []
  video.play = async () => { played.push(video.srcObject) }
  video.pause = () => {}
  const track = (surface?: string) => Object.assign(new window.EventTarget(), {
    readyState: 'live', enabled: true, getSettings: () => ({ displaySurface: surface }),
    stop() { this.readyState = 'ended' },
  })
  const videos = surfaces.map(track)
  const sound = audio ? [track()] : []
  const stream = {
    getVideoTracks: () => videos, getAudioTracks: () => sound, getTracks: () => [...videos, ...sound],
  }
  const requested: DisplayMediaStreamOptions[] = []
  const mediaDevices = {
    async getDisplayMedia(options: DisplayMediaStreamOptions) { requested.push(options); return stream },
  }
  const choices: unknown[][] = []
  const sent: string[] = []
  const ipcRenderer = Object.assign(new EventEmitter(), {
    async invoke(...args: unknown[]) { choices.push(args); return accepted },
    send(channel: string) { sent.push(channel) },
  })
  const started: unknown[] = []
  class Processor {
    readonly readable = new ReadableStream()
    constructor(options: { track: unknown }) { started.push(options.track) }
  }
  t.after(() => { ipcRenderer.emit('capture:stop'); window.close() })
  runInNewContext(preload, {
    window, document, Option: window.Option, navigator: { platform: 'Win32', mediaDevices },
    MediaStreamTrackProcessor: Processor,
    require(name: string) {
      assert.equal(name, 'electron')
      return { ipcRenderer }
    },
  })
  await new Promise<void>(resolve => window.addEventListener('DOMContentLoaded', () => resolve(), { once: true }))
  ipcRenderer.emit('capture:list', {}, ['Example recording'])
  assert.equal(requested.length, 0)
  assert.equal(button('select').hidden, true)
  button('preview').click()
  await flush()
  assert.deepEqual(choices, [['capture:choose', 0]])
  assert.equal(requested.length, Number(accepted))
  if (accepted) assert.equal(requested[0].audio, false)
  return { ipcRenderer, status, video, played, stream, videos, started, sent, button }
}

for (const [reason, surfaces, audio] of [
  ['audio', ['window'], true],
  ['two video tracks', ['window', 'window'], false],
  ['no video', [], false],
  ['an entire monitor', ['monitor'], false],
  ['a browser tab', ['browser'], false],
  ['an unknown surface', [undefined], false],
] as [string, (string | undefined)[], boolean][]) {
  test('window preview rejects ' + reason + ' before playback and releases all tracks', async t => {
    const { status, video, played, stream, button, started, sent } = await picker(t, surfaces, audio)
    assert.match(status.textContent ?? '', /preview unavailable/i)
    assert.ok(stream.getTracks().every(track => track.readyState === 'ended'))
    assert.equal(video.srcObject, null)
    assert.equal(button('select').hidden, true)
    assert.deepEqual(played, [])
    assert.deepEqual(started, [])
    assert.deepEqual(sent, [])
  })
}

test('a rejected window selection never asks for a display stream', async t => {
  const { status, sent } = await picker(t, ['window'], false, false)
  assert.match(status.textContent ?? '', /preview unavailable/i)
  assert.deepEqual(sent, [])
})

test('Windows offers a muted local preview, then waits for Allow once before starting analysis', async t => {
  assert.equal(captureSupport('win32', '', false).available, true)
  const { status, video, played, stream, videos, button, started, sent, ipcRenderer } = await picker(t, ['window'])
  assert.deepEqual(played, [stream])
  assert.equal(video.muted, true)
  assert.equal(button('select').hidden, false)
  assert.match(status.textContent ?? '', /Use this window/)
  assert.deepEqual(sent, [])
  assert.equal(started.length, 0)
  button('select').click()
  assert.deepEqual(sent, ['capture:selected'])
  assert.equal(videos[0].enabled, false)
  assert.equal(started.length, 0)
  ipcRenderer.emit('capture:start', {}, true)
  assert.equal(videos[0].enabled, true)
  assert.deepEqual(started, [videos[0]])
  ipcRenderer.emit('capture:stop')
  assert.equal(videos[0].readyState, 'ended')
  assert.deepEqual(sent, ['capture:selected'])
})

test('canceling a verified preview makes a late start harmless', async t => {
  const { sent, started, videos, button, ipcRenderer } = await picker(t, ['window'])
  button('cancel').click()
  ipcRenderer.emit('capture:start', {}, true)
  assert.equal(videos[0].readyState, 'ended')
  assert.deepEqual(sent, ['capture:cancel'])
  assert.equal(started.length, 0)
})
