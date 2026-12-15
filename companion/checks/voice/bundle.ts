import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { deferred, harbor } from '../../fixtures/index.ts'
import { rig, model } from './rig.ts'

async function waitFor(event: Promise<void>, description: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([event, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('Timed out waiting for ' + description)), 5000)
    })])
  } finally {
    clearTimeout(timer)
  }
}

/** Load the actual three bundles. Simulate the window, IPC, HTTP peers and speaker. */
export async function checkEntries() {
  const f = rig()
  const dist = resolve('dist')
  const index = join(dist, 'index.html')
  const { window } = new JSDOM(readFileSync(index, 'utf8'), { runScripts: 'outside-only' })
  const doc = window.document
  const requireNode = createRequire(import.meta.url)
  const mainFrame = {}
  const ipc = new EventEmitter()
  const ipcRenderer = Object.assign(new EventEmitter(), {
    send(channel: string, ...args: unknown[]) {
      const copied = structuredClone(args)
      queueMicrotask(() => ipc.emit(channel, { senderFrame: mainFrame }, ...copied))
    },
  })
  const ready = deferred<void>()
  const ended = deferred<void>()
  const playing = deferred<void>()
  const setup = deferred<void>()
  const listed = deferred<void>()
  const selectedVoice = deferred<void>()
  const conversation = deferred<void>()
  const paused = deferred<void>()
  const noop = () => {}
  let starts = 0
  let pauses = 0
  class MutedAudio {
    onplaying?: () => void
    async play() {
      starts++
      this.onplaying?.()
    }
    pause() { pauses++; paused.resolve() }
    load = noop
    removeAttribute = noop
  }

  class BrowserWindow extends EventEmitter {
    constructor(options: { webPreferences: { preload: string; sandbox: boolean; contextIsolation: boolean } }) {
      super()
      const prefs = options.webPreferences
      assert.ok(prefs.sandbox && prefs.contextIsolation)
      assert.equal(prefs.preload, join(dist, 'preload.cjs'))
    }
    webContents = Object.assign(new EventEmitter(), {
      ipc, mainFrame, isDestroyed: () => false, setWindowOpenHandler: noop,
      session: { setPermissionRequestHandler: noop, setPermissionCheckHandler: noop, webRequest: { onBeforeRequest: noop } },
      send(channel: string, data: unknown) {
        const copied = structuredClone(data)
        queueMicrotask(() => {
          ipcRenderer.emit(channel, {}, copied)
          if (doc.body.textContent.includes('Check this PC')) setup.resolve()
          if (doc.body.textContent.includes('Ollama · ' + model)) listed.resolve()
          if (doc.body.textContent.includes('Test voice')) selectedVoice.resolve()
          if (doc.querySelector('.chat-input')) conversation.resolve()
          if (doc.querySelector('.stage-face[data-speaking=true]')) playing.resolve()
        })
      },
    })
    isDestroyed = () => false
    destroy() { window.dispatchEvent(new window.Event('pagehide')) }
    show() { ready.resolve() }
    async loadFile(path: string) {
      assert.equal(path, index)
      const script = doc.querySelector('script[defer]')?.getAttribute('src')
      assert.equal(script, 'renderer.js')
      const styles = Array.from(doc.querySelectorAll('link[rel=stylesheet]'), tag => tag.getAttribute('href'))
      assert.deepEqual(styles, ['base.css', 'renderer.css'])
      for (const file of styles) assert.ok(readFileSync(join(dist, file!)).length)
      const policy = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')
      assert.match(policy?.getAttribute('content') ?? '', /media-src blob:/)
      const require = (name: string) => {
        assert.equal(name, 'electron')
        return { ipcRenderer, contextBridge: { exposeInMainWorld(key: string, value: unknown) {
          Object.defineProperty(window, key, { value })
        } } }
      }
      runInNewContext(readFileSync(join(dist, 'preload.cjs'), 'utf8'), { window, require, URL, Blob, Audio: MutedAudio })
      window.eval(readFileSync(join(dist, script), 'utf8'))
    }
  }

  const app = Object.assign(new EventEmitter(), {
    getPath: () => f.profileDir, setPath: noop, setName: noop, setAppUserModelId: noop,
    requestSingleInstanceLock: () => true, commandLine: { appendSwitch: noop },
    whenReady: async () => {}, quit: () => ended.resolve(),
  })
  function click(label: string) {
    const control = [...doc.querySelectorAll('button')].find(b => !b.disabled && !b.hidden
      && (b.textContent === label || b.getAttribute('aria-label') === label))
    assert.ok(control, label)
    control.click()
  }
  try {
    const main = readFileSync(join(dist, 'main.cjs'), 'utf8')
    assert.doesNotMatch(main, /createMutedSink|fakeTransport|node:test|jsdom/)
    runInNewContext(main, {
      __dirname: dist, fetch: f.request, setTimeout, clearTimeout, structuredClone, crypto, console,
      AbortController, AbortSignal, TextEncoder, TextDecoder, URLSearchParams, FormData, Buffer,
      require(name: string) {
        if (name === 'electron') return { app, BrowserWindow }
        assert.match(name, /^node:/)
        return requireNode(name)
      },
    })
    await waitFor(ready.promise, 'window load')
    await waitFor(setup.promise, 'first setup view')
    assert.equal(f.requests.length, 0)
    click('Check this PC')
    await waitFor(listed.promise, 'installed writer')
    click('Choose Pocket TTS · Preloaded voice')
    await waitFor(selectedVoice.promise, 'selected voice')
    click('Choose Ollama · ' + model)
    await waitFor(conversation.promise, 'conversation')
    const draft = doc.querySelector<HTMLTextAreaElement>('.chat-input')!
    draft.value = harbor.turns[0].user
    draft.dispatchEvent(new window.Event('input'))
    click('Send')
    await waitFor(playing.promise, 'playback and stage')
    assert.ok(doc.body.textContent.includes(harbor.turns[0].assistant))
    assert.equal(doc.querySelector('.stage-face')?.getAttribute('data-speaking'), 'true')
    click('Stop')
    await waitFor(paused.promise, 'Stop at output')
    assert.equal(doc.querySelector('.stage-face')?.getAttribute('data-speaking'), 'false')
    assert.equal(starts, 1)
    assert.equal(pauses, 1)
    assert.equal(f.calls('/api/chat'), 1)
    assert.equal(f.calls('/tts'), 1)
    return { bundled: ['main.cjs', 'preload.cjs', 'renderer.js'], starts, pauses, requests: f.requests }
  } finally {
    try {
      if (app.emit('before-quit')) {
        await waitFor(ended.promise, 'desktop shutdown')
        assert.deepEqual(ipc.eventNames(), [])
        assert.deepEqual(ipcRenderer.eventNames(), [])
      }
    } finally {
      window.close()
      f.clean()
    }
  }
}
