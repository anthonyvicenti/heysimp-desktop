import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deferred } from '../../fixtures/index.ts'
import { createSessionFixture } from '../../src/writers/session/index.ts'
import { edit, model, rig } from '../voice/rig.ts'
import { bindSouth, line, south } from './cases.ts'

test('a revoked story stays off after restart, discards late replies and requires a fresh preview', async () => {
  const f = rig()
  const session = createSessionFixture()
  const options = { stories: session.offers }
  let app = f.launch(false, options)
  const delayed = deferred<string>()
  try {
    bindSouth(app)
    await line(app, 'Keep this one')
    session.answer = async ticket => ({ ...ticket, role: 'assistant', final: true, text: await delayed.promise })
    app.type('Cancel this one')
    app.click('Send')
    assert.equal(app.view().turn?.stage, 'writing')
    await app.act({ type: 'revokeStory', writerId: 'story-north' })
    assert.equal(session.calls[1].input.signal.aborted, false)
    app.click('Revoke story access')
    assert.ok(session.calls[1].input.signal.aborted)
    delayed.resolve('Late reply')
    await app.idle()
    assert.equal(app.view().scene?.exchanges.length, 1)
    assert.equal(app.view().recovery?.state, 'uncertain')
    await app.close()
    app = f.launch(false, options)
    assert.match(app.doc.body.textContent, /Story access is off/)
    await line(app, 'Not allowed')
    assert.equal(app.view().turn?.reason, 'revoked')
    assert.equal(session.calls.length, 2)
    app.click('Review story access')
    assert.equal(app.view().writerId, south)
    app.click('Confirm writer')
    assert.equal(session.calls.length, 2)
    app.click('Retry sending')
    await app.idle()
    assert.equal(session.calls.length, 3)
    assert.equal(session.calls[2].input.text, 'Not allowed')
    assert.deepEqual(app.view().scene?.exchanges.map(pair => pair.user), ['Keep this one', 'Not allowed'])
  } finally { delayed.resolve('discard'); await app.close(); f.clean() }
})

test('lost acknowledgment and disconnect remain visible across restart without guessing another session', async () => {
  const f = rig()
  const session = createSessionFixture()
  let app = f.launch(false, { stories: session.offers })
  try {
    bindSouth(app)
    await line(app, 'Retained')
    const hold = deferred<string>()
    session.answer = () => hold.promise
    app.type('No acknowledgment')
    app.click('Send')
    session.disconnect(south)
    await app.idle()
    assert.match(app.doc.body.textContent, /Delivery is uncertain/)
    assert.equal(app.view().recovery?.state, 'uncertain')
    app.click('Check session')
    assert.match(app.doc.body.textContent, /Nothing was resent/)
    await app.close()
    hold.resolve('too late')
    app = f.launch(false, { stories: [session.offers[0]] })
    assert.match(app.doc.body.textContent, /Story unavailable/)
    assert.equal(app.view().scene?.exchanges[0].user, 'Retained')
    assert.equal(app.view().recovery?.state, 'uncertain')
    await line(app, 'Unsent follow-up')
    assert.equal(app.view().turn?.reason, 'unavailable')
    app.click('Setup')
    app.click('Choose North · Simulated')
    app.click('Confirm writer')
    app.click('Retry sending')
    await app.idle()
    assert.match(app.doc.body.textContent, /writer changed/)
    assert.deepEqual(session.calls.map(c => c.sessionId), [south, south])
    assert.equal(app.view().scene?.exchanges.length, 1)
  } finally { await app.close(); f.clean() }
})

test('a changed processing destination must be deliberately rebound even if its ID stayed the same', async () => {
  const f = rig()
  const session = createSessionFixture()
  let app = f.launch(false, { stories: session.offers })
  try {
    bindSouth(app)
    await app.close()
    app = f.launch(false, { stories: [{ ...session.offers[1], provider: 'replacement' }] })
    assert.equal(app.view().writerId, null)
    await line(app, 'Do not relay this')
    assert.equal(session.calls.length, 0)
    app.click('Setup')
    app.click('Choose South · Simulated')
    assert.equal(app.view().preview?.binding.destination.id, 'replacement:story-south')
    app.click('Confirm writer')
    await line(app, 'New recipient')
    assert.deepEqual(session.calls.map(c => c.input.text), ['New recipient'])
  } finally { await app.close(); f.clean() }
})

test('repeated story IDs stay unavailable and a source without reply correlation is manual only', async () => {
  const f = rig()
  const session = createSessionFixture()
  const [north, offer] = session.offers
  const app = f.launch(false, { stories: [north, north, {
    ...offer, capabilities: { ...offer.capabilities, correlated: false },
  }] })
  try {
    app.click('Local only')
    assert.equal(app.view().writers.some(w => w.id === north.id), false)
    assert.match(app.doc.body.textContent, /manual copy and paste/)
    await app.act({ type: 'selectWriter', choiceId: south })
    assert.equal(app.view().preview, undefined)
    assert.equal(session.calls.length, 0)
  } finally { await app.close(); f.clean() }
})

test('manual copy and paste survives minimize, rejects a stale answer and reopens a canceled line', async () => {
  const f = rig()
  let app = f.launch()
  let clipboardReads = 0
  try {
    Object.defineProperty(app.doc.defaultView!.navigator, 'clipboard', {
      get() { clipboardReads++; throw Error('No clipboard access') },
    })
    app.click('Choose Manual exchange')
    app.click('Confirm writer')
    app.type('Copy my line')
    app.click('Send')
    const id = app.view().turn!.ref.turnId
    assert.equal(app.doc.querySelector<HTMLTextAreaElement>('[name=manual-line]')?.value, 'Copy my line')
    app.click('Select line')
    edit(app, '[name=story-text]', 'The answer 🌊\n\n  unchanged.')
    app.setVisible(false)
    app.setVisible(true)
    await app.act({ type: 'manualReply', turnId: 'old', text: 'Wrong reply' })
    assert.equal(app.view().scene?.exchanges.length, 0)
    assert.equal(app.view().turn?.ref.turnId, id)
    app.click('Save exchange')
    await app.idle()
    assert.equal(app.view().scene?.exchanges[0].assistant, 'The answer 🌊\n\n  unchanged.')
    await app.act({ type: 'manualReply', turnId: id, text: 'Duplicate' })
    await line(app, 'Saved draft')
    app.click('Cancel')
    assert.equal(app.view().recovery?.state, 'draft')
    assert.equal(clipboardReads, 0)
    await app.close()
    app = f.launch()
    app.click('Retry sending')
    assert.equal(app.doc.querySelector<HTMLTextAreaElement>('[name=manual-line]')?.value, 'Saved draft')
    edit(app, '[name=story-text]', 'Returned by hand')
    app.click('Save exchange')
    await app.idle()
    assert.deepEqual(app.view().scene?.exchanges.map(p => p.user), ['Copy my line', 'Saved draft'])
    assert.equal(f.requests.length, 0)
  } finally { await app.close(); f.clean() }
})

test('declining a transfer sends zero earlier pairs and keeps the previous transcript', async () => {
  const f = rig()
  const session = createSessionFixture()
  const app = f.launch(false, { stories: session.offers })
  try {
    bindSouth(app)
    await line(app, 'Excluded from the switch')
    app.click('Setup')
    app.click('Check this PC')
    await app.idle()
    app.click('Choose Ollama · ' + model)
    app.click('Confirm writer')
    const sent: string[] = []
    f.service.reply = async body => { sent.push(body); return 'Fresh answer' }
    await line(app, 'First new message')
    assert.equal(JSON.parse(sent[0]).messages.length, 2)
    assert.ok(!sent[0].includes('Excluded from the switch'))
    assert.equal(app.view().scene?.exchanges.length, 2)
    bindSouth(app)
    app.type('Next draft')
    app.click('Write a recap')
    edit(app, '[name=story-text]', 'Next draft')
    app.click('Send recap')
    assert.equal(session.calls.length, 1)
    edit(app, '[name=story-text]', 'A different summary')
    await app.act({ type: 'retryOpen' })
    app.click('Send recap')
    await app.idle()
    assert.equal(session.calls[1].input.text, 'A different summary')
    assert.equal(app.view().scene?.draft, 'Next draft')
  } finally { await app.close(); f.clean() }
})

test('confirming another story during a pending turn cancels the old attempt before the next send', async () => {
  const f = rig()
  const session = createSessionFixture()
  const app = f.launch(false, { stories: session.offers })
  const delayed = deferred<string>()
  try {
    bindSouth(app)
    const usual = session.answer
    session.answer = async ticket => ({ ...ticket, role: 'assistant', final: true, text: await delayed.promise })
    app.type('South only')
    app.click('Send')
    app.click('Characters')
    await app.act({ type: 'previewSwitch', writerId: 'story-north', transfer: { kind: 'none' } })
    assert.equal(session.calls[0].input.signal.aborted, false)
    app.click('Confirm writer')
    assert.equal(session.calls[0].input.signal.aborted, true)
    assert.equal(app.view().writerId, 'story-north')
    session.answer = usual
    delayed.resolve('Old answer')
    await line(app, 'North only')
    assert.deepEqual(session.calls.map(c => c.input.text), ['South only', 'North only'])
    assert.deepEqual(app.view().scene?.exchanges.map(p => p.assistant), ['Welcome back to North.'])
  } finally { delayed.resolve('Discard'); await app.close(); f.clean() }
})

test('a local-only change or missing story after review invalidates the pending approval', async () => {
  const f = rig()
  const session = createSessionFixture()
  const app = f.launch(false, { stories: session.offers })
  try {
    app.click('Local only')
    app.click('Choose South · Simulated')
    session.disconnect(south)
    app.click('Confirm writer')
    assert.equal(app.view().writerId, null)
    assert.equal(app.view().preview, undefined)
    session.reconnect(south)
    app.click('Setup')
    app.click('Choose South · Simulated')
    await app.act({ type: 'localOnly', enabled: true })
    await app.act({ type: 'confirmSwitch', writerId: south })
    assert.equal(app.view().writerId, null)
    assert.equal(app.view().preview, undefined)
    assert.equal(session.calls.length, 0)
  } finally { await app.close(); f.clean() }
})
