import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { createHeadlessDesktop } from '../../src/desktop/index.ts'
import { createHost, type HostOptions } from '../../src/host/index.ts'
import { mount } from '../../src/host/screen.ts'
import type { Intent } from '../../src/contracts/index.ts'
import { clock, forbidden } from '../../fixtures/index.ts'

export function desktopTest() {
  const profileDir = mkdtempSync(join(tmpdir(), 'companion-check-'))
  const time = clock()
  const guard = forbidden()
  const trace: string[] = []
  const file = join(profileDir, 'scenes.sqlite')
  function open(options: HostOptions, bundled = false) {
    const shell = createHeadlessDesktop({ profileDir, now: time.now, open: createHost(options) })
    const { window } = new JSDOM('<div id="app"></div>', { runScripts: 'outside-only' })
    const doc = window.document
    Object.defineProperty(window.navigator, 'mediaDevices', {
      value: { getUserMedia: () => guard.hit('microphoneStarts') },
    })
    window.HTMLMediaElement.prototype.play = async () => guard.hit('plays')
    window.setInterval = () => guard.hit('discoveryTimers')
    window.fetch = async () => guard.hit('remoteCalls')
    const pending = new Set<Promise<void>>()
    const bridge = {
      subscribe: shell.subscribe,
      dispatch(action: Parameters<typeof shell.dispatch>[0]) {
        const task = shell.dispatch(action)
        if (task) {
          pending.add(task)
          void task.finally(() => pending.delete(task))
        }
      },
    }
    const unsub = shell.subscribe(v => {
      const state = v.turn?.stage ?? v.recovery?.state ?? v.history
      if (trace.at(-1) !== state) trace.push(state)
    })
    let dispose: () => void
    if (bundled) {
      window.companion = bridge
      window.eval(readFileSync('dist/renderer.js', 'utf8'))
      dispose = () => window.dispatchEvent(new window.Event('pagehide'))
    } else {
      dispose = mount(doc.getElementById('app')!, bridge)
    }
    function click(label: string) {
      const b = [...doc.querySelectorAll('button')].find(b =>
        !b.hidden && !b.disabled && (b.textContent === label || b.getAttribute('aria-label') === label))
      assert.ok(b, 'Expected enabled button ' + label)
      b.click()
    }
    function type(text: string) {
      const input = doc.querySelector('textarea.chat-input')
      assert.ok(input && 'value' in input)
      input.value = text
      input.dispatchEvent(new window.Event('input'))
    }
    let closed = false
    return {
      ...shell, doc, click, type,
      act: (intent: Intent) => shell.dispatch({ ...intent, id: crypto.randomUUID(), revision: shell.view().revision }),
      async idle() { await Promise.all([...pending]) },
      async close() {
        if (closed) return
        closed = true
        dispose()
        unsub()
        assert.equal(await shell.close(), 'closed')
        assert.equal(shell.listenerCount, 0)
        window.close()
      },
    }
  }
  return { profileDir, file, open, trace, time, guard, clean: () => rmSync(profileDir, { recursive: true, force: true }) }
}
