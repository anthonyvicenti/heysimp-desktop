import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { initialize } from './schema.ts'
import { openSceneStore } from './index.ts'
import { moduleJournal } from './modules.ts'

test('additive migration opens a real earlier SQLite profile and preserves its draft and prior edition', t => {
  const dir = mkdtempSync(join(tmpdir(), 'module-upgrade-'))
  const path = join(dir, 'old.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prior = new DatabaseSync(path)
  const profileId = initialize(prior)
  assert.equal(prior.prepare("SELECT 1 FROM sqlite_schema WHERE name='module_blobs'").get(), undefined)
  prior.prepare('INSERT INTO characters VALUES (?,?)').run('iris', JSON.stringify({ id: 'iris', name: 'Iris' }))
  prior.prepare('INSERT INTO scenes(id,character_id,title,draft) VALUES (?,?,?,?)').run('scene', 'iris', 'Title', 'draft')
  const edition = { moduleId: 'legacy', edition: '1', assets: [] }
  prior.prepare('INSERT INTO editions(id,current) VALUES (?,?)').run('legacy', JSON.stringify(edition))
  prior.close()
  const after = openSceneStore(path)
  try {
    assert.equal(after.profileId, profileId)
    assert.deepEqual(after.modules?.list(), [])
    assert.deepEqual(after.recoverEdition('legacy').current, edition)
    assert.equal(after.readScene('scene').draft, 'draft')
  } finally { after.close() }
  const downgraded = new DatabaseSync(path)
  try { assert.equal(initialize(downgraded), profileId) } finally { downgraded.close() }
})

test('SQLite full during staging leaves the previous blob unchanged and no partial write', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  initialize(db)
  const journal = moduleJournal(db)
  journal.stage('first', 'first', 'a', Uint8Array.of(1, 2, 3))
  db.exec('PRAGMA max_page_count = 1')
  assert.throws(() => journal.stage('second', 'second', 'b', new Uint8Array(262144)), /full/)
  assert.deepEqual(journal.read('a'), Uint8Array.of(1, 2, 3))
  assert.throws(() => journal.read('b'), /Missing/)
  assert.equal(db.isTransaction, false)
})
