import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { HostView } from '../contracts/index.ts'
import { createHeadlessDesktop, isHostAction, type DesktopBridge, type OpenDesktop } from './index.ts'
import { channels, installBridge } from './preload.ts'

function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'companion-desktop-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function state(revision = 0): HostView {
  return {
    revision, screen: 'setup', history: 'empty', scene: null, scenes: [],
    character: { id: 'iris', name: 'Iris', role: 'Keeper', opening: 'Hello' },
    writers: [], voices: [], writerId: null, voice: { mode: 'off' }, localOnly: true,
  }
}

test('headless cold boot and reopen use only the selected temporary directory and dispose once', async t => {
  const profileDir = temp(t)
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network'))
  const audio = t.mock.fn(() => assert.fail('Unexpected audio'))
  const capture = t.mock.fn(() => assert.fail('Unexpected capture'))
  const paths: string[] = []
  const visibility: boolean[] = []
  const file = join(profileDir, 'fixture.txt')
  let closed = 0
  const open: OpenDesktop = context => {
    paths.push(context.profileDir)
    assert.equal(context.now(), 25)
    if (!context.muted) audio()
    if (context.window) capture()
    context.publish({ ...state(), history: existsSync(file) ? 'ready' : 'empty' })
    return {
      dispatch(action) {
        if (action.type === 'draft') writeFileSync(file, action.text)
      },
      visibility(visible) { visibility.push(visible) },
      close() { closed++ },
    }
  }
  const start = () => createHeadlessDesktop({ profileDir, open, now: () => 25 })
  const first = start()
  first.subscribe(view => assert.equal(view.history, 'empty'))
  first.dispatch({ type: 'draft', text: '🌊', revision: 0, id: '1' })
  first.setVisible(false)
  first.setVisible(false)
  first.setVisible(true)
  assert.equal(first.close(), first.close())
  assert.equal(await first.close(), 'closed')
  assert.equal(first.listenerCount, 0)
  const second = start()
  assert.equal(second.view().history, 'ready')
  assert.equal(readFileSync(file, 'utf8'), '🌊')
  await second.close()
  assert.equal(closed, 2)
  assert.deepEqual(paths, [profileDir, profileDir])
  assert.deepEqual(visibility, [false, true, false, false])
  for (const probe of [network, audio, capture]) assert.equal(probe.mock.callCount(), 0)
})

test('failed open stays unavailable until explicit retry, preserves files and rejects late views', async t => {
  const profileDir = temp(t)
  const file = join(profileDir, 'existing')
  writeFileSync(file, 'preserve')
  const attempts: ((view: HostView) => void)[] = []
  const shell = createHeadlessDesktop({
    profileDir, open({ publish, startingRevision }) {
      attempts.push(publish)
      if (!startingRevision) throw Error('Locked /private/path')
      publish(state(startingRevision))
      return { dispatch() {}, close() {} }
    },
  })
  assert.equal(shell.view().history, 'unavailable')
  assert.doesNotMatch(shell.view().notice!, /private/)
  shell.dispatch({ type: 'retryOpen', revision: 1, id: 'a' })
  assert.equal(attempts.length, 1)
  shell.dispatch({ type: 'retryOpen', revision: 0, id: 'b' })
  attempts[0](state(99))
  assert.equal(shell.view().history, 'empty')
  assert.equal(shell.view().revision, 1)
  await shell.close()
  attempts[1](state(100))
  assert.equal(shell.view().revision, 1)
  assert.equal(readFileSync(file, 'utf8'), 'preserve')
})

test('known production profiles and non-temporary paths are refused before the host opens', t => {
  const dir = temp(t)
  for (const name of ['HeySimp', 'heysimp-open-companion']) {
    const path = join(dir, name)
    mkdirSync(path)
    assert.throws(() => createHeadlessDesktop({ profileDir: path, open: () => assert.fail() }), /disposable/)
  }
  assert.throws(() => createHeadlessDesktop({ profileDir: tmpdir(), open: () => assert.fail() }), /disposable/)
})

test('Stop reaches a pending writer immediately and a stalled drain releases its timer after 1500 ms', async t => {
  const calls: string[] = []
  let tick!: () => void
  let canceled = false
  const shell = createHeadlessDesktop({
    profileDir: temp(t),
    schedule(callback, ms) {
      assert.equal(ms, 1500)
      tick = callback
      return () => { canceled = true }
    },
    open({ publish }) {
      publish(state())
      let finish!: () => void
      return {
        async dispatch(action) {
          calls.push(action.type)
          if (action.type === 'send') await new Promise<void>(resolve => { finish = resolve })
          if (action.type === 'stop') finish()
        },
        close: () => new Promise<void>(() => {}),
      }
    },
  })
  const send = shell.dispatch({ type: 'send', id: '1', revision: 0, text: 'Hello' })
  shell.dispatch({ type: 'draft', id: '2', revision: 0, text: 'later' })
  shell.dispatch({ type: 'stop', id: '3', revision: 0 })
  assert.deepEqual(calls, ['send', 'draft', 'stop'])
  await send
  const closing = shell.close()
  tick()
  assert.equal(await closing, 'timeout')
  assert.ok(canceled)
})

test('preload exposes only view subscriptions and actions, stripping IPC event objects', () => {
  const ipc = Object.assign(new EventEmitter(), { send: (...args: unknown[]) => { sent.push(args) } })
  const sent: unknown[][] = []
  let bridge!: DesktopBridge
  installBridge({
    contextBridge: { exposeInMainWorld(name, value) {
      assert.equal(name, 'companion')
      bridge = value
    } },
    ipcRenderer: ipc,
  })
  assert.deepEqual(Object.keys(bridge).sort(), ['dispatch', 'subscribe'])
  const received: HostView[] = []
  const unsubscribe = bridge.subscribe(view => received.push(view))
  const stop = { id: 'a', type: 'stop', revision: 0 } as const
  bridge.dispatch(stop)
  ipc.emit(channels.view, { hidden: true }, state())
  unsubscribe()
  assert.deepEqual(received, [state()])
  assert.deepEqual(sent, [[channels.ready], [channels.action, stop]])
  assert.equal(ipc.listenerCount(channels.view), 0)
})

test('invalid intent, path, nested fields and incomplete actions never reach the host', async t => {
  const open: OpenDesktop = ({ publish }) => {
    publish(state())
    return { dispatch() { assert.fail() }, close() {} }
  }
  const desktop = createHeadlessDesktop({ profileDir: temp(t), open })
  for (const bad of [
    { type: 'run' }, { type: 'retryOpen', path: '/private' }, { type: 'send' }, { type: 'stop', revision: -1 },
    { type: 'savePins', pins: [{ id: 'one', text: 'wrong', approved: 'no' }] },
    { type: 'selectVoice', voice: { mode: 'off', voiceId: 'other' } },
    { type: 'previewExport', sceneIds: ['../private'] },
    { type: 'saveCharacter', character: { ...state().character, command: 'run' } },
  ]) {
    const action = { id: 'a', revision: 1, ...bad }
    assert.equal(isHostAction(action), false)
    // @ts-expect-error Emulate an untyped IPC sender.
    assert.throws(() => desktop.dispatch(action), /Invalid desktop action/)
  }
  assert.ok(isHostAction({ id: 'a', revision: 1, type: 'saveCharacter', character: state().character }))
  await desktop.close()
})

test('story actions require an explicit choice or a reply for a single turn', () => {
  const envelope = { id: 'one', revision: 3 }
  const paste = { ...envelope, type: 'manualReply', turnId: 'pending', text: 'Line one\n海' }
  const revoke = { ...envelope, type: 'revokeStory', writerId: 'story-south' }
  assert.ok(isHostAction(paste))
  assert.ok(isHostAction(revoke))
  for (const invalid of [
    { ...paste, turnId: '' }, { ...paste, text: ' ' }, { ...paste, text: ['reply'] },
    { ...paste, writerId: 'other' }, { ...paste, clipboard: true }, { ...revoke, writerId: '../other' },
    { ...revoke, enabled: true }, { ...envelope, type: 'revokeStory' },
  ]) assert.equal(isHostAction(invalid), false)
})

test('library and watcher actions accept only scoped choices and opaque handles', () => {
  const send = (type: string, action: unknown) => isHostAction({ id: 'a', revision: 7, type, action })
  const confirm = { type: 'confirm', previewId: 'one', mode: 'text', grants: [] }
  assert.ok(send('library', confirm))
  assert.ok(send('watch', { type: 'allow', runId: 'r' }))
  assert.ok(!send('library', { ...confirm, grants: ['read', 'read'] }))
  assert.ok(!send('library', { type: 'import', path: 'unreviewed' }))
  assert.ok(!send('watch', { type: 'start', runId: 'r' }))
  assert.ok(!send('watch', { type: 'stop', runId: '../x' }))
})

test('catalog reviews use only listing handles and restoration accepts no inline proof', () => {
  const action = { id: 'id', revision: 1, type: 'reviewListing' }
  assert.ok(isHostAction({ ...action, choiceId: 'offer' }))
  assert.ok(!isHostAction({ ...action, choiceId: 'folder/file' }))
  assert.ok(!isHostAction({ ...action, type: 'restorePurchase', receipt: 'unreviewed' }))
  assert.ok(isHostAction({ ...action, type: 'disconnectServices' }))
})
