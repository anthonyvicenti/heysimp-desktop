import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import type { TurnRef, WriterBinding } from '../contracts/index.ts'
import { openSceneStore } from './index.ts'

const iris = { id: 'iris', name: 'Iris', role: 'Keeper', opening: 'Welcome.', portrait: 'harbor' }
const writer: WriterBinding = {
  id: 'writer', mode: 'fresh', destination: { id: 'local', kind: 'device' },
  firstSequence: 1, transfer: { kind: 'none' },
}
const first: TurnRef = { sceneId: 'one', generation: 0, turnId: 'A', operationId: 'attempt' }
const answer = '🚪 Turquoise.\n\n{The wind whistles.}'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'companion-storage-'))
  const file = join(root, 'profile.sqlite')
  const store = openSceneStore(file)
  let current = store
  t.after(() => {
    current.close()
    rmSync(root, { recursive: true, force: true })
  })
  store.saveCharacter(iris)
  for (const id of ['one', 'two']) store.createScene({ id, title: id, characterId: iris.id })
  return {
    file, store,
    reopen() {
      current.close()
      current = openSceneStore(file)
      return current
    },
    sql(statement: string) {
      const db = new DatabaseSync(file)
      try { db.exec(statement) } finally { db.close() }
    },
    count() {
      const db = new DatabaseSync(file)
      try { return db.prepare('SELECT count(*) AS n FROM messages').get()?.n } finally { db.close() }
    },
  }
}

test('reopen each boundary and retry commits once', t => {
  const f = fixture(t)
  const { profileId } = f.store
  const check = (state: string, count: number) => {
    const store = f.reopen()
    assert.equal(store.profileId, profileId)
    assert.equal(store.reconcile('one').state, state)
    assert.equal(f.count(), count)
    return store
  }
  assert.deepEqual(f.store.readPreferences(), { localOnly: true, voice: { mode: 'off' } })
  f.store.saveDraft('one', 'A')
  check('none', 0).beginTurn(first, 'A')
  const started = check('draft', 0)
  assert.equal(started.readScene('one').draft, '')
  assert.throws(() => started.stageReply(first, answer))
  started.saveDraft('one', 'next')
  started.markDispatched(first)
  check('uncertain', 0).stageReply(first, answer)
  const staged = check('staged', 0)
  assert.deepEqual(staged.reconcile('one'), { state: 'staged', ref: first, text: 'A', reply: answer })
  assert.throws(() => staged.switchWriter('one', 0, writer))
  const saved = staged.finishTurn(first)
  const committed = check('committed', 2)
  assert.deepEqual(committed.finishTurn(first), saved)
  assert.equal(f.count(), 2)
  assert.equal(committed.readScene('one').draft, 'next')
  assert.deepEqual(committed.readScene('one').exchanges, [
    { turnId: 'A', sequence: 1, writerId: null, user: 'A', assistant: answer, speaker: 'Iris' },
  ])
  committed.close()
  committed.close()
})

test('failed second insert leaves no half pair, stale generation cannot commit after Stop', t => {
  const { store, sql, reopen, count } = fixture(t)
  store.beginTurn(first, 'A')
  store.markDispatched(first)
  store.stageReply(first, answer)
  sql(`CREATE TRIGGER fail_reply BEFORE INSERT ON messages WHEN NEW.role='assistant'
       BEGIN SELECT RAISE(ABORT,'failed second insert'); END;`)
  assert.throws(() => store.finishTurn(first), /failed second insert/)
  assert.equal(count(), 0)
  sql('DROP TRIGGER fail_reply')
  const again = reopen()
  assert.equal(again.reconcile('one').state, 'staged')
  again.cancelTurn(first)
  assert.throws(() => again.finishTurn(first))
  assert.throws(() => again.beginTurn({ ...first, generation: 1, turnId: 'new' }, 'B'))
  const restored = reopen()
  const pending = restored.reconcile('one')
  assert.equal(pending.state, 'staged')
  assert.equal(restored.finishTurn(pending.ref).assistant, answer)
  assert.equal(count(), 2)
})

test('unsent retry reuses the turn, preserves a newer draft and refuses stale writes', t => {
  const { store, reopen } = fixture(t)
  store.beginTurn(first, 'A')
  store.saveDraft('one', 'B')
  store.cancelTurn(first)
  const retry = { ...first, generation: 1, operationId: 'retry' }
  const next = reopen()
  assert.equal(next.reconcile('one').state, 'draft')
  assert.throws(() => next.beginTurn(retry, 'C'))
  next.beginTurn(retry, 'A')
  assert.equal(next.readScene('one').draft, 'B')
  assert.throws(() => next.markDispatched(first))
  next.markDispatched(retry)
  next.cancelTurn(retry)
  assert.throws(() => next.stageReply(retry, answer))
  const after = reopen()
  assert.equal(after.reconcile('one').state, 'uncertain')
  assert.throws(() => after.beginTurn({ ...retry, generation: 2, operationId: 'again' }, 'A'))
  const fresh = { ...first, generation: 2, turnId: 'B', operationId: 'other' }
  after.beginTurn(fresh, 'B')
  assert.throws(() => after.cancelTurn(retry))
  assert.equal(after.reconcile('one', 'A').state, 'uncertain')
  assert.equal(after.reconcile('one').state, 'draft')
})

test('retry by ID leaves the next draft intact even if it repeats the line verbatim', t => {
  const { store, reopen } = fixture(t)
  store.saveDraft('one', 'same')
  store.beginTurn(first, 'same')
  store.saveDraft('one', 'same')
  store.cancelTurn(first)
  const after = reopen()
  after.beginTurn({ ...first, generation: 1, operationId: 'retry' }, 'same')
  assert.equal(after.readScene('one').draft, 'same')
})

test('two scenes stay separate across writer switch, archive and scoped deletion', t => {
  const { store, reopen } = fixture(t)
  store.beginTurn(first, 'A')
  store.markDispatched(first)
  store.savePins('one', [{ id: 'door', text: 'blue', approved: false }])
  assert.throws(() => store.switchWriter('one', 0, writer))
  assert.equal(store.readScene('one').generation, 0)
  const switched = store.switchWriter('one', 1, writer)
  assert.equal(switched.generation, 1)
  assert.deepEqual(switched.writer, writer)
  assert.throws(() => store.stageReply(first, answer))
  store.saveDraft('two', 'private')
  store.savePreferences({ localOnly: true, voice: { mode: 'on', voiceId: 'v' }, sceneId: 'one' })
  store.archiveCharacter('iris')
  const next = reopen()
  assert.deepEqual(next.readScene('one').writer, writer)
  assert.equal(next.readScene('two').character.archived, true)
  assert.equal(next.readScene('two').writer, null)
  assert.deepEqual(next.readScene('two').pins, [])
  next.deleteScene('one')
  assert.throws(() => next.stageReply(first, answer))
  assert.throws(() => next.readScene('one'))
  assert.equal(next.readScene('two').draft, 'private')
  assert.deepEqual(next.readPreferences(), { localOnly: true, voice: { mode: 'on', voiceId: 'v' } })
})

test('snapshots preserve order, historical speaker and approved pins without playback or provider state', t => {
  const { store, reopen } = fixture(t)
  const scene = store.switchWriter('one', 0, writer)
  const ref = { ...first, generation: scene.generation }
  for (const id of ['A', 'B']) {
    const turn = { ...ref, turnId: id, operationId: id }
    store.beginTurn(turn, 'same')
    store.markDispatched(turn)
    store.stageReply(turn, answer)
    store.finishTurn(turn)
  }
  store.saveCharacter({ ...iris, name: 'Edited' })
  store.savePins('one', [{ id: 'p', text: 'blue', approved: true }])
  store.saveDraft('one', 'draft')
  store.updateGrant({ ...writer, capability: 'writer', categories: ['text'], revoked: false })
  const clip = { ...ref, playbackId: 'clip' }
  store.recordPlayback({ ...clip, status: 'started' })
  store.recordPlayback({ ...clip, status: 'stopped' })
  store.recordPlayback({ ...clip, status: 'finished' })
  assert.deepEqual(store.readPlayback('one').map(event => event.status), ['started', 'stopped'])
  const snapshot = store.exportSnapshot(['one'])
  assert.equal(snapshot.characters[0].name, 'Edited')
  assert.equal('portrait' in snapshot.characters[0], false)
  assert.deepEqual(snapshot.scenes[0].exchanges.map(pair => pair.speaker), ['Iris', 'Iris'])
  assert.equal('writerId' in snapshot.scenes[0].exchanges[0], false)
  assert.throws(() => store.importSnapshot({
    ...snapshot, scenes: [...snapshot.scenes, { ...snapshot.scenes[0], characterId: 'missing' }],
  }))
  assert.equal(store.listCharacters().length, 1)
  assert.equal(store.listScenes().length, 2)
  const [id] = store.importSnapshot(snapshot)
  const next = reopen()
  const restored = next.readScene(id)
  assert.equal(restored.writer, null)
  assert.equal(restored.draft, '')
  assert.notEqual(restored.character.id, 'iris')
  assert.notEqual(restored.pins[0].id, 'p')
  assert.deepEqual(restored.exchanges.map(pair => pair.sequence), [1, 2])
  assert.equal(restored.exchanges[1].assistant, answer)
  assert.deepEqual(next.readPlayback(id), [])
  assert.equal(next.readPlayback('one').length, 2)
  assert.equal(next.readGrants().length, 1)
  next.deleteScene('one')
  assert.equal(next.readPlayback('one').length, 0)
})

test('interrupted edition is recoverable across reopen and does not own personal edits', t => {
  const { store, reopen } = fixture(t)
  const one = { moduleId: 'm', edition: '1', assets: ['harbor'] }
  const two = { ...one, edition: '2' }
  store.stageEdition(one)
  store.commitEdition('m')
  store.stageEdition(two)
  const next = reopen()
  assert.deepEqual(next.recoverEdition('m'), { current: one, staged: two })
  next.rollbackEdition('m')
  assert.deepEqual(next.recoverEdition('m'), { current: one, staged: null })
  next.stageEdition(two)
  next.commitEdition('m')
  const final = reopen()
  final.rollbackEdition('m')
  assert.deepEqual(final.recoverEdition('m'), { current: one, staged: null })
  assert.deepEqual(final.listCharacters(), [iris])
})

test('newer database is refused without modifying bytes', t => {
  const { file, sql, store } = fixture(t)
  store.close()
  sql('PRAGMA user_version = 88')
  const before = readFileSync(file)
  assert.throws(() => openSceneStore(file), /Unsupported database version/)
  assert.deepEqual(readFileSync(file), before)
})
