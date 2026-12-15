import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { desktopTest } from '../../checks/text/desktop.ts'
import type { HostView } from '../contracts/index.ts'

const model = (name: string) => ({ name, size: 124, details: { format: 'gguf' }, digest: '1'.repeat(64) })
function fixture(t: TestContext) {
  const f = desktopTest()
  const state = { models: [model('story')], checks: 0, beforeCheck: async () => {}, offline: false, requests: [] as string[], hold: async () => {} }
  const options = {
    request: async (url: string | URL | Request, init?: RequestInit) => {
      if (url === 'http://127.0.0.1:11434/api/tags') {
        state.checks++
        await state.beforeCheck()
        if (state.offline) throw Error('offline')
        return Response.json({ models: state.models })
      }
      state.requests.push(String(init?.body))
      assert.equal(url, 'http://127.0.0.1:11434/api/chat')
      await state.hold()
      return Response.json({ done: true, message: { role: 'assistant', content: 'fixture answer' } })
    },
  }
  const app = f.open(options)
  t.after(async () => { await app.close(); f.clean() })
  return { app, state, f, options }
}

function first(view: HostView, text: string) {
  const data = view.local
  assert.ok(view.scene && data?.state === 'ready')
  return { type: 'firstSend' as const, sceneId: view.scene.id, choiceId: data.choiceId, offerId: data.offerId,
    revision: view.revision, id: crypto.randomUUID(), text }
}

test('first visit and preview use no services, then a single first send excludes the sample and survives restart', async t => {
  const { app, f, options, state } = fixture(t)
  assert.equal(app.view().entry, 'welcome')
  await app.act({ type: 'sample' })
  await app.act({ type: 'send', text: 'Only in the sample' })
  assert.equal(state.checks, 0)
  assert.equal(state.requests.length, 0)
  await app.act({ type: 'checkText' })
  assert.equal(app.view().sample, undefined)
  assert.equal(app.view().writerId, null)
  assert.equal(app.view().scene?.exchanges.length, 0)
  const send = first(app.view(), 'A new line')
  const pending = app.dispatch(send)
  await app.dispatch({ ...send, id: crypto.randomUUID() })
  await pending
  assert.equal(state.requests.length, 1)
  assert.doesNotMatch(state.requests[0], /Only in the sample/)
  assert.equal(app.view().scene?.exchanges.length, 1)
  await app.act({ type: 'draft', text: 'next line' })
  await app.close()
  const before = state.checks
  const again = f.open(options)
  try {
    assert.equal(again.view().screen, 'chat')
    assert.equal(again.view().scene?.draft, 'next line')
    assert.equal(again.view().scene?.exchanges[0]?.assistant, 'fixture answer')
    assert.equal(state.checks, before)
    assert.equal(state.requests.length, 1)
  } finally { await again.close() }
})

for (const change of ['expiry', 'different model', 'different digest', 'scene', 'id', 'unavailable']) {
  test('first offer cannot authorize a changed destination or stale approval · ' + change, async t => {
    const { app, state, f } = fixture(t)
    await app.act({ type: 'checkText' })
    await app.act({ type: 'draft', text: 'unsent' })
    const send = first(app.view(), 'unsent')
    if (change === 'expiry') f.time.advance(30_000)
    if (change === 'different model') state.models = [model('other')]
    if (change === 'different digest') state.models[0].digest = '2'.repeat(64)
    if (change === 'scene') send.sceneId = 'another'
    if (change === 'id') send.offerId = 'another'
    if (change === 'unavailable') state.offline = true
    await app.dispatch(send)
    assert.equal(state.requests.length, 0)
    await app.act({ type: 'retryOpen' })
    assert.equal(app.view().scene?.draft, 'unsent')
    assert.equal(app.view().scene?.writer, null)
  })
}

test('multiple local choices need a decision, and a missing saved model stays selected', async t => {
  const { app, state } = fixture(t)
  state.models.push(model('other'))
  await app.act({ type: 'checkText' })
  assert.equal(app.view().local?.state, 'choose')
  assert.equal(app.view().writerId, null)
  await app.act({ type: 'selectWriter', choiceId: 'ollama:story' })
  state.models.shift()
  await app.act({ type: 'checkText' })
  assert.equal(app.view().scene?.writer?.id, 'ollama:story')
  assert.notEqual(app.view().local?.state, 'ready')
  assert.equal(state.requests.length, 0)
})

test('a revised view during discovery invalidates even an otherwise matching first approval', async t => {
  const { app, state } = fixture(t)
  await app.act({ type: 'checkText' })
  state.beforeCheck = async () => { await app.act({ type: 'retryOpen' }) }
  await app.dispatch(first(app.view(), 'Unsent'))
  assert.equal(state.requests.length, 0)
  assert.equal(app.view().scene?.draft, 'Unsent')
  assert.equal(app.view().scene?.writer, null)
})

test('cancel during the first check returns to welcome even when a late response arrives', async t => {
  const { app, state } = fixture(t)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  state.beforeCheck = () => gate
  const pending = app.act({ type: 'checkText' })
  assert.equal(app.view().local?.state, 'checking')
  await app.act({ type: 'stop' })
  release()
  await pending
  assert.equal(app.view().local?.state, 'idle')
  assert.equal(state.requests.length, 0)
})

test('first submission keeps its draft through a delayed failed check and unlocks on return', async t => {
  const { app, state, f, options } = fixture(t)
  await app.act({ type: 'checkText' })
  let release!: () => void
  state.beforeCheck = () => new Promise(resolve => { release = resolve })
  app.type('My line')
  app.click('Send')
  assert.equal(app.doc.querySelector<HTMLTextAreaElement>('.chat-input')?.readOnly, true)
  state.offline = true
  release()
  await app.idle()
  assert.equal(state.requests.length, 0)
  const back = [...app.doc.querySelectorAll('main button')].find(item => item.textContent === 'Back to conversation')
  assert.ok(back && 'click' in back && typeof back.click === 'function')
  back.click()
  await app.idle()
  const editor = app.doc.querySelector<HTMLTextAreaElement>('.chat-input')
  assert.equal(editor?.readOnly, false)
  assert.equal(editor?.value, 'My line')
  await app.close()
  const again = f.open(options)
  try {
    assert.equal(again.view().scene?.draft, 'My line')
    assert.equal(again.view().scene?.exchanges.length, 0)
  } finally { await again.close() }
})
