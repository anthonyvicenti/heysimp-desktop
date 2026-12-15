import assert from 'node:assert/strict'
import { assertCounts, assertFields } from '../../fixtures/index.ts'
import { createSessionFixture } from '../../src/writers/session/index.ts'
import { edit, model, rig, type App } from '../voice/rig.ts'

export const south = 'story-south'
const local = 'ollama:' + model

export function select(app: App, name: string, value: string) {
  const field = app.doc.querySelector<HTMLSelectElement>('select[name=' + name + ']')
  assert.ok(field)
  field.value = value
  assert.equal(field.value, value)
  field.dispatchEvent(new app.doc.defaultView!.Event('change'))
}

export function bindSouth(app: App) {
  app.click('Setup')
  if (app.view().localOnly) app.click('Local only')
  app.click('Choose South · Simulated')
  assert.equal(app.view().preview?.binding.id, south)
  assert.equal(app.view().preview?.binding.mode, 'bound')
  assert.deepEqual(app.view().preview?.categories, ['text'])
  assert.match(app.doc.body.textContent, /Only your next message/)
  app.click('Confirm writer')
  assert.equal(app.view().writerId, south)
}

export async function line(app: App, text: string) {
  app.type(text)
  app.click('Send')
  await app.idle()
}

export async function oneStory(bundled: boolean) {
  const f = rig()
  const session = createSessionFixture()
  const app = f.launch(bundled, { stories: session.offers })
  try {
    const other = app.view().scene!.id
    await app.act({ type: 'newScene', title: 'Crossing', characterId: 'iris' })
    await app.act({ type: 'savePins', pins: [
      { id: 'a', text: 'Approved local fact', approved: true },
      { id: 'b', text: 'Private local note', approved: false },
    ] })
    app.click('Setup')
    await f.configure(app, false)
    await line(app, 'Earlier writing')
    app.click('Setup')
    app.click('Choose Pocket TTS · Preloaded voice')
    assert.match(app.doc.body.textContent, /Remote · fixture:story-south/)
    assert.match(app.doc.body.textContent, /Blocked by local-only mode/)
    await app.act({ type: 'selectWriter', choiceId: south })
    assert.equal(app.view().writerId, local)
    assert.equal(app.view().preview, undefined)
    bindSouth(app)
    assert.equal(session.calls.length, 0)
    await line(app, 'Hello')
    assert.equal(app.view().scene?.exchanges.length, 2)
    assert.equal(app.view().scene?.exchanges[1].assistant, 'Welcome back to South.')
    assert.equal(session.calls.length, 1)
    const first = session.calls[0]
    assert.equal(first.sessionId, south)
    assert.equal(first.input.text, 'Hello')
    assertFields(first.input, ['text', 'signal'])
    assert.equal(f.calls('/tts'), 1)
    assert.deepEqual(f.sink.trace.map(e => e.status), ['started', 'finished'])
    const before = session.calls.length
    app.click('Setup')
    app.click('Local only')
    app.click('Conversation')
    await line(app, 'Hello')
    assert.equal(app.view().turn?.reason, 'local-only')
    assert.equal(app.view().recovery?.state, 'draft')
    assert.equal(f.calls('/api/chat'), 1)
    assert.equal(f.calls('/tts'), 1)
    app.click('Setup')
    app.click('Choose Ollama · ' + model)
    assert.equal(app.view().preview?.binding.id, local)
    app.click('Confirm writer')
    assert.equal(app.view().writerId, local)
    assert.equal(app.view().scene?.exchanges.length, 2)
    await app.act({ type: 'selectScene', sceneId: other })
    assert.equal(app.view().scene!.exchanges.length, 0)
    const fields = Object.keys(first.input).sort()
    const counts = {
      southCalls: session.calls.filter(x => x.sessionId === south).length,
      northCalls: session.calls.filter(x => x.sessionId === 'story-north').length,
      extraPromptFields: fields.filter(k => k !== 'text' && k !== 'signal').length,
      deviceOnlyRemoteCalls: session.calls.length - before,
      tasks: session.calls.filter(x => 'task' in x.input || 'tools' in x.input).length + f.guard.counts.remoteCalls,
    }
    assertCounts('A09', counts)
    return { case: 'A09', counts, fields, requests: f.requests, trace: f.trace, playback: f.sink.trace.map(e => e.status) }
  } finally { await app.close(); f.clean() }
}

export async function switching(bundled: boolean) {
  const f = rig()
  const session = createSessionFixture()
  const app = f.launch(bundled, { stories: session.offers })
  try {
    app.click('Check this PC')
    await app.idle()
    bindSouth(app)
    await line(app, 'Leave this line behind')
    await line(app, 'Share only this line')
    app.click('Characters')
    select(app, 'recipient', local)
    app.click('Preview transfer')
    const stale = app.view()
    const pairsSharedByDefault = stale.preview!.history.length
    assert.equal(stale.preview?.binding.transfer.kind, 'none')
    assert.match(app.doc.body.textContent, /No previous exchanges/)
    edit(app, '[name=description]', 'After the storm')
    app.click('Save character')
    assert.ok(app.view().scene!.revision > stale.scene!.revision)
    await app.dispatch({ type: 'confirmSwitch', id: 'stale', revision: stale.revision, writerId: local })
    await app.act({ type: 'confirmSwitch', writerId: local })
    const staleApprovalsAccepted = Number(app.view().writerId !== south)
    assert.equal(app.view().preview, undefined)
    assert.equal(f.calls('/api/chat'), 0)
    select(app, 'recipient', local)
    select(app, 'transfer', 'range')
    edit(app, '[name=from]', '2')
    edit(app, '[name=to]', '2')
    app.click('Preview transfer')
    assert.deepEqual(app.view().preview?.history.map(p => p.user), ['Share only this line'])
    assert.match(app.doc.querySelector('.character-transfer')!.textContent, /After the storm/)
    app.click('Confirm writer')
    assert.equal(app.view().writerId, local)
    const bodies: string[] = []
    f.service.reply = async body => { bodies.push(body); return 'One local reply.' }
    await line(app, 'A local detour')
    assert.equal(bodies.length, 1)
    const { messages } = JSON.parse(bodies[0]) as { messages: { role: string; content: string }[] }
    assert.deepEqual(messages.map(m => m.role), ['system', 'user', 'assistant', 'user'])
    assert.deepEqual(messages.slice(1).map(m => m.content), ['Share only this line', 'Welcome back to South.', 'A local detour'])
    assert.ok(!bodies[0].includes('Leave this line behind'))
    const before = session.calls.length
    app.click('Setup')
    app.click('Choose South · Simulated')
    const gap = app.view().preview!.missed
    assert.equal(gap, 1)
    assert.equal(app.view().preview!.history.length, 0)
    assert.match(app.doc.body.textContent, /missed 1 exchange/)
    app.click('Confirm writer')
    assert.equal(app.view().writerId, south)
    app.click('Write a recap')
    edit(app, '[name=story-text]', 'This is my own summary.')
    const automaticRecaps = session.calls.length - before
    app.click('Send recap')
    await app.idle()
    const recap = session.calls.at(-1)!.input
    assert.equal(recap.text, 'This is my own summary.')
    assertFields(recap, ['text', 'signal'])
    assert.equal(session.calls.length, before + 1)
    assert.equal(app.view().scene?.exchanges.length, 4)
    const counts = { staleApprovalsAccepted, pairsSharedByDefault, selectedPairsShared: (messages.length - 2) / 2, automaticRecaps }
    assertCounts('A10', counts)
    return { case: 'A10', counts, gap, explicitRecaps: session.calls.length - before, trace: f.trace,
      boundFields: Object.keys(recap).sort(), localFields: Object.keys(JSON.parse(bodies[0])).sort(),
      localRoles: messages.map(m => m.role), requests: f.requests }
  } finally { await app.close(); f.clean() }
}
