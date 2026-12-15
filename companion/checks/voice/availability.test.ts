import assert from 'node:assert/strict'
import { renameSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { harbor } from '../../fixtures/index.ts'
import { openSceneStore } from '../../src/storage/index.ts'
import { model, rig } from './rig.ts'

test('a slow reply survives discovery expiry, but the next send checks the model again', async () => {
  const f = rig()
  let app = f.launch()
  try {
    await f.configure(app, false)
    f.service.reply = async () => {
      f.time.advance(30_000)
      return harbor.turns[0].assistant
    }
    await app.act({ type: 'send', text: harbor.turns[0].user })
    assert.equal(app.view().turn?.stage, 'saved')
    assert.equal(app.view().scene?.exchanges[0].assistant, harbor.turns[0].assistant)
    assert.equal(app.view().writers[0].availability.status, 'unknown')
    assert.equal(f.calls('/api/tags'), 1)
    const installed = f.service.models
    f.service.models = [{ ...installed[0], name: 'other:latest' }]
    await app.act({ type: 'send', text: harbor.turns[1].user })
    assert.equal(f.calls('/api/tags'), 2)
    assert.equal(f.calls('/api/chat'), 1)
    const pending = app.view().recovery
    assert.ok(pending?.state === 'draft')
    app.type('Next draft')
    f.service.models = installed
    f.service.reply = async () => harbor.turns[1].assistant
    app.click('Retry sending')
    await app.idle()
    assert.equal(f.calls('/api/tags'), 3)
    assert.equal(f.calls('/api/chat'), 2)
    assert.equal(f.calls('/openapi.json'), 1)
    assert.equal(f.calls('/tts'), 0)
    await app.close()
    app = f.launch()
    const scene = app.view().scene!
    assert.equal(scene.draft, 'Next draft')
    assert.equal(scene.exchanges[1].turnId, pending.ref.turnId)
    assert.deepEqual(scene.exchanges.map(({ user, assistant }) => ({ user, assistant })), harbor.turns)
  } finally { await app.close(); f.clean() }
})

test('revocation still rejects a valid local response after the device check expires', async () => {
  const f = rig()
  const app = f.launch()
  try {
    await f.configure(app)
    f.service.reply = async () => {
      const db = openSceneStore(f.file)
      try {
        const grant = db.readGrants().find(g => g.capability === 'writer')!
        db.updateGrant({ ...grant, revoked: true })
      } finally { db.close() }
      f.time.advance(31_000)
      return 'A late reply'
    }
    await app.act({ type: 'send', text: 'Hello' })
    assert.equal(app.view().turn?.reason, 'revoked')
    assert.equal(app.view().scene?.exchanges.length, 0)
    assert.equal(f.calls('/api/chat'), 1)
    assert.equal(f.calls('/tts'), 0)
  } finally { await app.close(); f.clean() }
})

test('Setup discloses saved device choices before rechecking on use, including after restart', async () => {
  const f = rig()
  let app = f.launch()
  try {
    await f.configure(app)
    f.time.advance(30_001)
    for (const restart of [false, true]) {
      if (restart) {
        await app.close()
        app = f.launch()
      }
      app.click('Setup')
      const summary = app.doc.querySelector('.setup-data')!.textContent
      assert.ok(summary.includes('Ollama · ' + model))
      assert.match(summary, /checks this writer before sending/)
      assert.match(summary, /Pocket TTS.*may play aloud/)
      assert.doesNotMatch(summary, /Choose a writer|Text only/)
      assert.equal(app.view().writers[0].decision?.allowed, false)
      assert.equal(app.view().voices[0].decision?.allowed, false)
      assert.equal(f.requests.length, 2)
      assert.equal(f.sink.trace.length, 0)
    }
    app.click('Resume')
    await app.act({ type: 'send', text: 'Hello' })
    assert.deepEqual(f.requests.slice(2).map(r => r.path), ['/api/tags', '/api/chat', '/openapi.json', '/tts'])
    assert.deepEqual(f.sink.trace.map(e => e.status), ['started', 'finished'])
  } finally { await app.close(); f.clean() }
})

test('losing the optional model cache hides neither the saved selection nor the need to check it', async () => {
  const f = rig()
  let app = f.launch()
  try {
    await f.configure(app)
    await app.close()
    renameSync(join(f.profileDir, 'last-models.json'), join(f.profileDir, 'missing'))
    app = f.launch()
    assert.ok(app.doc.querySelector('.chat-writer')!.textContent.includes(model))
    app.click('Setup')
    const summary = app.doc.querySelector('.setup-data')!.textContent
    assert.ok(summary.includes(model))
    assert.match(summary, /checks this writer before sending/)
    assert.equal(f.requests.length, 2)
    app.click('Text only')
    app.click('Resume')
    await app.act({ type: 'send', text: 'Hello' })
    assert.deepEqual(f.requests.slice(2).map(r => r.path), ['/api/tags', '/api/chat'])
    assert.equal(app.view().scene?.exchanges.length, 1)
    assert.equal(f.sink.trace.length, 0)
  } finally { await app.close(); f.clean() }
})

test('Read aloud immediately rechecks a recovered voice without calling the writer again', async () => {
  const f = rig()
  let available = true
  const app = f.launch(false, { request: async (url, init) => {
    if (!available && String(url).endsWith('/openapi.json')) return new Response(null, { status: 503 })
    return f.request(url, init)
  } })
  try {
    await f.configure(app)
    f.time.advance(30_000)
    available = false
    await app.act({ type: 'send', text: harbor.turns[0].user })
    assert.equal(app.view().turn?.stage, 'speech-failed')
    assert.equal(app.view().scene?.exchanges.length, 1)
    assert.equal(f.calls('/tts'), 0)
    available = true
    app.click('Read aloud')
    await app.idle()
    assert.equal(f.calls('/api/chat'), 1)
    assert.equal(f.calls('/tts'), 1)
    assert.deepEqual(f.sink.trace.map(e => e.status), ['started', 'finished'])
  } finally { await app.close(); f.clean() }
})
