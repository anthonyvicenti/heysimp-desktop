import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { openSceneStore } from '../storage/index.ts'
import { previewExport, previewRestore, restoreBackup, writeBackup } from './index.ts'

const iris = {
  id: 'source-character', name: 'Iris', role: 'Keeper', opening: 'The light is on.',
  portrait: 'source-portrait', personality: 'Dry wit', description: 'Repairs clocks',
}
const lines = [
  ['  Café 🌊\n\n{A bell rings.}', '*Iris looks up.*\n\nThe paint!'],
  ['Ame\u0301lie', '🛟 Turquoise.  '],
]

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'companion-backup-'))
  const path = join(root, 'selected.json')
  const file = join(root, 'destination.sqlite')
  const source = openSceneStore(join(root, 'source.sqlite'))
  let current = openSceneStore(file)
  t.after(() => {
    source.close()
    current.close()
    rmSync(root, { recursive: true, force: true })
  })
  current.saveCharacter({ ...iris, name: 'Original' })
  current.createScene({ id: 'existing', characterId: iris.id, title: 'Old work' })
  source.saveCharacter(iris)
  for (const title of ['Harbor', 'Lantern room', 'Unselected']) {
    source.createScene({ id: 'source-' + title, characterId: iris.id, title })
  }
  const sceneId = 'source-Harbor'
  const destination = { id: 'source-destination', kind: 'device' } as const
  source.updateGrant({ id: 'source-grant', capability: 'writer', destination, categories: ['text'], revoked: false })
  source.savePins(sceneId, [{ id: 'source-pin', text: 'private note', approved: false }])
  const { generation } = source.switchWriter(sceneId, 1, {
    id: 'source-writer', mode: 'fresh', destination, firstSequence: 1, transfer: { kind: 'none' },
  })
  for (const [index, [user, assistant]] of lines.entries()) {
    const ref = { sceneId, generation, turnId: 'source-turn' + index, operationId: 'source-operation' + index }
    source.beginTurn(ref, user)
    source.markDispatched(ref)
    source.stageReply(ref, assistant)
    source.finishTurn(ref)
    source.recordPlayback({ ...ref, playbackId: 'source-clip' + index, status: 'started' })
  }
  source.saveCharacter({ ...iris, name: 'Edited Iris' })
  source.beginTurn({ sceneId, generation, turnId: 'pending', operationId: 'pending' }, 'source-pending')
  source.saveDraft(sceneId, 'source-draft')
  const prepare = () => previewExport(source, [sceneId, 'source-Lantern room'])
  return {
    root, file, path, source, destination: current, prepare,
    reopen() {
      current.close()
      current = openSceneStore(file)
      return current
    },
  }
}

test('offline restore preserves exact Unicode, order, historical speaker and existing work', t => {
  const { source, destination, path, prepare, reopen } = fixture(t)
  const preview = prepare()
  assert.deepEqual(preview.counts, { scenes: 2, characters: 1, exchanges: 2, pins: 1 })
  assert.match(preview.summary, /readable private text/)
  assert.match(preview.summary, /Excludes drafts/)
  assert.equal(writeBackup(path, preview), preview.bytes)
  assert.throws(() => writeBackup(path, preview), /Review/)
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600)
  const review = previewRestore(path)
  assert.match(review.summary, /Optional portraits and voices/)
  assert.equal(destination.listScenes().length, 1)
  writeFileSync(path, 'replaced after review')
  assert.throws(() => restoreBackup(destination, { ...review }), /Review/)
  const { sceneIds, counts } = restoreBackup(destination, review)
  assert.deepEqual(counts, preview.counts)
  assert.throws(() => restoreBackup(destination, review), /Review/)
  const after = reopen()
  assert.deepEqual(after.listScenes().map(item => item.title), ['Old work', 'Harbor', 'Lantern room'])
  assert.equal(after.readScene('existing').character.name, 'Original')
  const restored = after.readScene(sceneIds[0])
  assert.equal(restored.character.name, 'Edited Iris')
  assert.notEqual(restored.character.id, iris.id)
  assert.equal(after.readScene(sceneIds[1]).character.id, restored.character.id)
  assert.equal(restored.character.personality, iris.personality)
  assert.equal(restored.pins[0].text, 'private note')
  assert.equal(restored.pins[0].approved, false)
  assert.equal(restored.writer, null)
  assert.deepEqual(restored.exchanges.map(p => [p.user, p.assistant]), lines)
  assert.deepEqual(restored.exchanges.map(p => p.speaker), ['Iris', 'Iris'])
  assert.equal(after.readGrants().length, 0)
  assert.equal(after.readPlayback(restored.id).length, 0)
  assert.equal(source.reconcile('source-Harbor').state, 'draft')
  assert.equal(source.readScene('source-Harbor').draft, 'source-draft')
})

test('excluded scene and grants absent, source IDs and post-preview edits do not leak', t => {
  const { path, source, prepare } = fixture(t)
  const preview = prepare()
  source.saveCharacter({ ...iris, name: 'Changed later' })
  writeBackup(path, preview)
  const data = readFileSync(path, 'utf8')
  assert.doesNotMatch(data, /Unselected|source-|Changed later|grant|writer|portrait|receipt|draft|playback|operationId/)
  assert.match(data, /Edited Iris/)
  assert.throws(() => previewExport(source, []))
  assert.throws(() => previewExport(source, ['source-Harbor', 'source-Harbor']))
})

test('truncated or newer archive makes no changes, invalid records and oversized files also fail', t => {
  const { path, prepare, reopen } = fixture(t)
  writeBackup(path, prepare())
  const contents = readFileSync(path, 'utf8')
  for (const invalid of [
    contents.slice(0, -8),
    contents.replace('"version":1', '"version":2'),
    contents.replace('heysimp.backup', 'heysimp.setup'),
    contents.replace('"s2"', '"s1"'),
    contents.replace('"t2"', '"t1"'),
    contents.replace('"characterId":"c1"', '"characterId":"c2"'),
    contents.replace('"sequence":1', '"sequence":2'),
    contents.replace('"approved":false', '"approved":"false"'),
    contents.replace('"name":', '"secret":"hidden","name":'),
    contents.replace('"speaker":"Iris"', '"speaker":null'),
    contents.replace('"user":', '"writerId":"unexpected","user":'),
    contents.replace('private note', 'x'.repeat(1_048_577)),
    Buffer.from([0xff]),
  ]) {
    writeFileSync(path, invalid)
    assert.throws(() => previewRestore(path), /backup/)
  }
  truncateSync(path, 16 * 1024 * 1024 + 1)
  assert.throws(() => previewRestore(path), /size/)
  const after = reopen()
  assert.equal(after.listScenes().length, 1)
  assert.equal(after.listCharacters().length, 1)
})

test('mid-import failure rolls back both scenes, all pairs and the new character', t => {
  const { path, file, prepare, destination, reopen } = fixture(t)
  writeBackup(path, prepare())
  const preview = previewRestore(path)
  const db = new DatabaseSync(file)
  try {
    db.exec(`CREATE TRIGGER interrupt BEFORE INSERT ON scenes WHEN NEW.title='Lantern room'
      BEGIN SELECT RAISE(ABORT,'interrupted second insert'); END`)
  } finally {
    db.close()
  }
  assert.throws(() => restoreBackup(destination, preview), /interrupted second insert/)
  const after = reopen()
  assert.deepEqual(after.listScenes().map(item => item.id), ['existing'])
  assert.equal(after.listCharacters().length, 1)
  const reopened = new DatabaseSync(file)
  try {
    assert.equal(reopened.prepare('SELECT count(*) AS n FROM messages').get()?.n, 0)
    reopened.exec('DROP TRIGGER interrupt')
  } finally {
    reopened.close()
  }
  assert.equal(restoreBackup(after, preview).sceneIds.length, 2)
  assert.equal(reopen().listScenes().length, 3)
})

test('an existing destination survives publication and incomplete siblings are removed', t => {
  const { root, path, prepare } = fixture(t)
  writeFileSync(path, 'earlier work')
  const before = readdirSync(root)
  const preview = prepare()
  assert.throws(() => writeBackup(path, preview), { code: 'EEXIST' })
  assert.deepEqual(readdirSync(root), before)
  assert.equal(readFileSync(path, 'utf8'), 'earlier work')
  const second = join(root, 'second.json')
  writeBackup(second, preview)
  assert.deepEqual(previewRestore(second).counts, preview.counts)
})
