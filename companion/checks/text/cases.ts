import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { assertCounts, deferred, harbor, orchard } from '../../fixtures/index.ts'
import type { DeviceTransport, SceneStore } from '../../src/contracts/index.ts'
import { openSceneStore } from '../../src/storage/index.ts'
import { desktopTest } from './desktop.ts'

const model = 'lighthouse:local'
export const writerId = 'ollama:' + model
const wire = (text: string) => ({
  status: 200,
  bytes: new TextEncoder().encode(JSON.stringify({ model, done: true, message: { role: 'assistant', content: text } })),
})

function setup() {
  const test = desktopTest()
  const requests: { role: string; content: string }[][] = []
  const send = { reply: async () => wire(harbor.turns[requests.length - 1].assistant) }
  const transport: DeviceTransport = async request => {
    assert.equal(request.path, '/api/chat')
    assert.equal(request.method, 'POST')
    const payload = JSON.parse(String(request.body))
    assert.equal(payload.model, model)
    requests.push(payload.messages)
    return send.reply()
  }
  const writer = {
    model, transport, availability: {
      status: 'ready' as const, destination: { id: writerId, kind: 'device' as const },
      offline: true, reason: 'Installed',
    },
  }
  const choose = { type: 'selectWriter', choiceId: writerId } as const
  return { ...test, writer, choose, send, requests }
}

function report(id: string, counts: Record<string, number>, trace: string[]) {
  assertCounts(id, counts)
  return { case: id, counts, trace }
}

async function preview(bundled: boolean) {
  const f = desktopTest()
  const { guard } = f
  const old = globalThis.fetch
  globalThis.fetch = async () => guard.hit('remoteCalls')
  const app = f.open({}, bundled)
  try {
    assert.match(app.doc.body.textContent, /Meet Iris/)
    app.click('Try a sample')
    const sampleOpens = Number(app.view().sample !== undefined)
    assert.match(app.doc.body.textContent, /Scripted preview/)
    for (const pair of harbor.turns) {
      app.type(pair.user)
      app.click('Send')
      await app.idle()
      assert.ok(app.doc.body.textContent.includes(pair.assistant))
    }
    f.time.advance(100)
    app.click('Close preview')
    assert.equal(app.view().sample, undefined)
    assert.equal(app.view().voice.mode, 'off')
    await app.close()
    const db = openSceneStore(f.file)
    const committedPairs = db.listScenes().flatMap(s => db.readScene(s.id).exchanges).length
    assert.deepEqual(db.readGrants(), [])
    db.close()
    return report('A01', { sampleOpens, committedPairs, ...guard.counts }, f.trace)
  } finally {
    globalThis.fetch = old
    await app.close()
    f.clean()
  }
}

async function restart(bundled: boolean) {
  const f = setup()
  const { guard } = f
  const original = globalThis.fetch
  globalThis.fetch = async () => guard.hit('remoteCalls')
  let app = f.open({ writer: f.writer }, bundled)
  try {
    app.click('Choose Ollama · ' + model)
    for (const [index, pair] of harbor.turns.entries()) {
      if (index) {
        await app.close()
        app = f.open({ writer: f.writer }, bundled)
        assert.equal(app.view().scene?.exchanges.length, 1)
      }
      app.type(pair.user)
      app.click('Send')
      await app.idle()
      assert.equal(app.view().scene?.exchanges[index].assistant, pair.assistant)
      assert.ok(app.doc.body.textContent.includes(pair.assistant))
    }
    const second = f.requests[1]
    assert.deepEqual(second.slice(1), [
      { role: 'user', content: harbor.turns[0].user },
      { role: 'assistant', content: harbor.turns[0].assistant },
      { role: 'user', content: harbor.turns[1].user },
    ])
    const harborPairs = app.view().scene!.exchanges.length
    await app.act({ type: 'newScene', title: orchard.title, characterId: 'iris' })
    app.type(orchard.draft!)
    await app.close()
    app = f.open({ writer: f.writer })
    assert.equal(app.view().scene?.draft, orchard.draft)
    return report('A02', {
      writerCalls: f.requests.length, priorPairsInSecondRequest: second.filter(m => m.role === 'assistant').length,
      harborPairs, orchardPairs: app.view().scene!.exchanges.length,
      remoteCalls: guard.counts.remoteCalls,
    }, f.trace)
  } finally { globalThis.fetch = original; await app.close(); f.clean() }
}

async function denial() {
  const f = setup()
  let app = f.open({ writer: f.writer })
  try {
    await app.act(f.choose)
    const db = openSceneStore(f.file)
    db.updateGrant({ ...db.readGrants()[0], revoked: true })
    db.close()
    app.type('A')
    const revision = app.view().revision
    const double = [1, 2].map(i => app.dispatch({ type: 'send', id: 'double' + i, revision, text: 'A' }))
    f.time.advance(1)
    app.type('B')
    await Promise.all(double)
    await app.close()
    let broken = true
    app = f.open({ writer: f.writer, openStore(path) {
      if (broken) throw Error('Locked')
      return openSceneStore(path)
    } })
    const falseEmptyHistories = Number(app.view().history === 'empty')
    assert.match(app.doc.body.textContent, /unavailable/)
    broken = false
    app.click('Retry')
    const { recovery, scene } = app.view()
    assert.match(app.doc.body.textContent, /Retry sending/)
    return report('A03', {
      pendingA: Number(recovery?.state === 'draft' && recovery.text === 'A'), draftB: Number(scene?.draft === 'B'),
      writerCalls: f.requests.length, committedPairs: scene!.exchanges.length, falseEmptyHistories,
    }, f.trace)
  } finally { await app.close(); f.clean() }
}

async function storageFaults() {
  const trace: string[] = []
  const durable: number[] = []
  const calls: number[] = []
  let pairsAfterUnstagedCrash = -1
  let writerCallsDuringRecovery = 0
  for (const fault of ['stage', 'stage-ack', 'commit', 'ack']) {
    const f = setup()
    let app = f.open({
      writer: f.writer,
      openStore(path): SceneStore {
        const db = openSceneStore(path)
        return {
          ...db,
          stageReply(ref, text) {
            if (fault === 'stage') throw Error('disk full')
            db.stageReply(ref, text)
            if (fault === 'stage-ack') throw Error('after stage')
          },
          finishTurn(ref) {
            const result = db.finishTurn(ref)
            if (fault === 'ack') throw Error('after commit')
            return result
          },
        }
      },
    })
    try {
      await app.act(f.choose)
      if (fault === 'commit') {
        const db = new DatabaseSync(f.file)
        db.exec("CREATE TRIGGER fail BEFORE INSERT ON messages WHEN NEW.role='assistant' BEGIN SELECT RAISE(ABORT,'test'); END")
        db.close()
      }
      await app.act({ type: 'send', text: harbor.turns[0].user })
      assert.ok(app.doc.body.textContent.includes(harbor.turns[0].assistant))
      if (fault === 'stage') assert.match(app.doc.body.textContent, /Unsaved reply/)
      if (fault === 'commit') {
        const db = new DatabaseSync(f.file)
        assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get()!.n, 0)
        db.exec('DROP TRIGGER fail')
        db.close()
      }
      await app.close()
      const sent = f.requests.length
      calls.push(sent)
      app = f.open({ writer: f.writer })
      const recovery = app.view().recovery
      if (fault === 'stage') {
        assert.equal(recovery?.state, 'uncertain')
        pairsAfterUnstagedCrash = app.view().scene!.exchanges.length
      } else {
        if (fault !== 'ack') {
          assert.equal(recovery?.state, 'staged')
          app.click('Retry saving')
          await app.idle()
          await app.act({ type: 'retrySave', turnId: recovery.ref.turnId })
        }
        await app.close()
        app = f.open({ writer: f.writer })
        const pairs = app.view().scene!.exchanges
        assert.equal(pairs[0].assistant, harbor.turns[0].assistant)
        durable.push(pairs.length)
      }
      writerCallsDuringRecovery += f.requests.length - sent
      trace.push(fault + ': ' + f.trace.join(' → '))
    } finally { await app.close(); f.clean() }
  }
  assert.deepEqual(calls, [1, 1, 1, 1])
  return report('A04', {
    writerCallsPerRun: calls[0], pairsAfterUnstagedCrash, pairsPerDurableRunAfterRecovery: Math.min(...durable),
    duplicatePairs: durable.reduce((sum, count) => sum + Math.max(0, count - 1), 0), writerCallsDuringRecovery,
  }, trace)
}

async function interrupt() {
  const f = setup()
  const gate = deferred<ReturnType<typeof wire>>()
  let app = f.open({ writer: f.writer })
  try {
    await app.act(f.choose)
    const a = app.view().scene!.id
    f.send.reply = () => gate.promise
    const slow = app.act({ type: 'send', text: 'A' })
    await app.act({ type: 'send', text: 'A' })
    assert.equal(f.requests.length, 1)
    f.time.advance(1)
    app.click('Stop')
    assert.equal(app.view().recovery?.state, 'uncertain')
    f.time.advance(1)
    await app.act({ type: 'newScene', title: orchard.title, characterId: 'iris' })
    await app.act(f.choose)
    f.send.reply = async () => wire('B answered')
    await app.act({ type: 'send', text: 'B' })
    const before = app.view()
    f.time.advance(1)
    gate.resolve(wire('A answered late'))
    await slow
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.deepEqual(app.view(), before)
    const lateUpdates = app.view().revision - before.revision
    const pairsB = app.view().scene!.exchanges.length
    await app.act({ type: 'selectScene', sceneId: a })
    const pairsA = app.view().scene!.exchanges.length
    f.send.reply = async () => { throw Error('Transport lost') }
    await app.act({ type: 'send', text: 'C' })
    const prior = f.requests.length
    assert.equal(prior, 3)
    await app.close()
    app = f.open({ writer: f.writer })
    assert.equal(app.view().recovery?.state, 'uncertain')
    app.click('Check session')
    assert.match(app.doc.body.textContent, /Nothing was resent/)
    return report('A05', { pairsA, pairsB, automaticResends: f.requests.length - prior, lateUpdates }, f.trace)
  } finally { await app.close(); f.clean() }
}

export const textCases = [preview, restart, denial, storageFaults, interrupt]
