import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { deferred, harbor, wav } from '../../fixtures/index.ts'
import { openSceneStore } from '../../src/storage/index.ts'
import { rig } from './rig.ts'

test('interrupted availability check preserves A next to a newer identical draft on restart', async () => {
  const f = rig()
  const hold = deferred<void>()
  let app = f.launch()
  try {
    await f.configure(app, false)
    await app.close()
    const path = f.file
    const delay = deferred<void>()
    const blocked = f.open({ request: async url => {
      assert.match(String(url), /api\/tags$/)
      delay.resolve()
      await hold.promise
      return Response.json({ models: f.service.models })
    } })
    app = blocked
    assert.equal(app.view().writers[0].availability.status, 'unknown')
    app.type('A')
    app.click('Send')
    await delay.promise
    assert.equal(app.doc.querySelector<HTMLTextAreaElement>('textarea')?.value, '')
    app.type('A')
    app.click('Stop')
    assert.equal(app.view().turn, undefined)
    const before = app.view().revision
    hold.resolve()
    await app.idle()
    assert.equal(app.view().revision, before)
    await app.close()
    const db = openSceneStore(path)
    const id = db.listScenes()[0].id
    const recovery = db.reconcile(id)
    assert.ok(recovery.state === 'draft' && recovery.text === 'A')
    assert.equal(db.readScene(id).draft, 'A')
    db.close()
    app = f.launch()
    const probes = f.calls('/openapi.json')
    app.click('Retry sending')
    await app.idle()
    const { scene } = app.view()
    assert.equal(scene?.exchanges[0].turnId, recovery.ref.turnId)
    assert.equal(scene?.draft, 'A')
    assert.equal(f.calls('/api/chat'), 1)
    assert.equal(f.calls('/openapi.json'), probes)
    assert.equal(f.calls('/tts'), 0)
  } finally { await app.close(); f.clean() }
})

test('a Stop issued during model refresh still cancels that turn after dispatch', async () => {
  const f = rig()
  const app = f.launch()
  const hold = deferred<string>()
  const started = deferred<void>()
  try {
    await f.configure(app, false)
    f.time.advance(30_001)
    app.click('Setup')
    assert.equal(app.view().writers[0].availability.status, 'unknown')
    app.click('Conversation')
    f.service.reply = async () => { started.resolve(); return hold.promise }
    const send = app.act({ type: 'send', text: 'Cancel me' })
    const revision = app.view().revision
    assert.equal(app.view().turn?.stage, 'draft')
    await started.promise
    await app.dispatch({ id: 'stop-refresh', revision, type: 'stop' })
    hold.resolve('Late')
    await send
    assert.equal(app.view().turn?.stage, 'stopped')
    assert.equal(app.view().scene!.exchanges.length, 0)
  } finally { await app.close(); f.clean() }
})

test('hiding a pending voice sample releases the controls and blocks late audio', async () => {
  const f = rig()
  const app = f.launch()
  const clip = deferred<Uint8Array>()
  const started = deferred<void>()
  try {
    await f.configure(app)
    app.click('Setup')
    f.service.read = async () => { started.resolve(); return clip.promise }
    app.click('Test voice')
    await started.promise
    const backup = [...app.doc.querySelectorAll('button')].find(b => b.textContent === 'Personal backup')
    assert.equal(backup?.disabled, true)
    assert.ok([...app.doc.querySelectorAll('button')].some(b => b.textContent === 'Stop' && !b.disabled))
    app.setVisible(false)
    app.setVisible(true)
    assert.equal(app.view().turn, undefined)
    clip.resolve(wav())
    await app.idle()
    assert.equal(f.sink.trace.length, 0)
    assert.equal(app.doc.querySelector('[aria-busy=true]'), null)
  } finally { await app.close(); f.clean() }
})

test('a failed stage keeps its answer and prevents replay hiding the Stop control', async () => {
  const f = rig()
  let fail = false
  const app = f.launch(false, { openStore(path) {
    const db = openSceneStore(path)
    return { ...db, stageReply(ref, text) {
      if (fail) throw Error('disk full')
      db.stageReply(ref, text)
    } }
  } })
  try {
    await f.configure(app)
    await app.act({ type: 'send', text: 'First' })
    fail = true
    await app.act({ type: 'send', text: 'Second' })
    assert.equal(app.view().turn?.stage, 'unsaved')
    app.click('Read aloud')
    assert.equal(f.calls('/tts'), 1)
    assert.ok(app.doc.body.textContent.includes(harbor.turns[1].assistant))
    fail = false
    app.click('Retry saving')
    await app.idle()
    assert.equal(app.view().scene?.exchanges.length, 2)
    assert.equal(f.calls('/api/chat'), 2)
    assert.equal(f.calls('/tts'), 1)
  } finally { await app.close(); f.clean() }
})

test('archiving the last character and deleting its scene never revives its data', async () => {
  const f = rig()
  const app = f.launch()
  try {
    const before = app.view().scene!
    app.click('Characters')
    app.click('Archive character')
    app.click('Confirm archive')
    app.click('Delete local scene')
    app.click('Confirm deletion')
    const after = app.view().scene!
    assert.notEqual(before.id, after.id)
    assert.notEqual(before.character.id, after.character.id)
    assert.ok(app.view().characters?.find(c => c.id === before.character.id)?.archived)
    assert.equal(app.view().savedCharacterId, undefined)
  } finally { await app.close(); f.clean() }
})

test('an empty local model list explains recovery without dispatch or loss of text-only mode', async () => {
  const f = rig()
  f.service.models = []
  const app = f.launch()
  try {
    app.click('Check this PC')
    await app.idle()
    assert.match(app.doc.body.textContent, /no installed models/)
    assert.equal(app.view().voice.mode, 'off')
    assert.equal(f.calls('/api/chat') + f.calls('/tts'), 0)
    app.click('Try a sample')
    assert.match(app.doc.body.textContent, /Scripted preview/)
  } finally { await app.close(); f.clean() }
})

test('missing staged voice on reopen explains how to repair it without probing or downloading', async () => {
  const f = rig()
  let app = f.launch()
  try {
    app.click('Import offline assets')
    await app.idle()
    await app.close()
    const dir = join(f.profileDir, 'assets')
    const file = readdirSync(dir).find(name => name.endsWith('-voice.safetensors'))
    assert.ok(file)
    renameSync(join(dir, file), join(dir, 'absent'))
    app = f.launch()
    assert.match(app.doc.body.textContent, /Missing or damaged offline files.+Import/)
    app.click('Import offline assets')
    await app.idle()
    assert.equal(app.view().installs?.length, 2)
    assert.ok(existsSync(join(dir, file)))
    assert.equal(f.requests.length, 0)
  } finally { await app.close(); f.clean() }
})

test('backup requested during device checks gives a visible retry and only writes after fresh review', async () => {
  const f = rig()
  const hold = deferred<void>()
  const app = f.launch(false, { request: async (url, init) => {
    await hold.promise
    return f.request(url, init)
  } })
  try {
    app.click('Check this PC')
    app.click('Personal backup')
    app.click('Review export')
    assert.match(app.doc.body.textContent, /Finish the current operation/)
    assert.equal(app.view().backup, undefined)
    hold.resolve()
    await app.idle()
    assert.equal(existsSync(f.archive), false)
    app.click('Personal backup')
    app.click('Review export')
    app.click('Save backup')
    await app.idle()
    assert.ok(existsSync(f.archive))
  } finally { hold.resolve(); await app.close(); f.clean() }
})
