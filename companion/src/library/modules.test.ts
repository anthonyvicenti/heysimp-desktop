import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { proof } from '../../fixtures/modules/signed.ts'
import { compileModule, encodeModule } from '../packs/index.ts'
import { openSceneStore } from '../storage/index.ts'
import { openModuleLibrary } from './index.ts'

const bytes = readFileSync(new URL('../../fixtures/modules/example.json', import.meta.url))
const { document } = compileModule(bytes)
const reader = document.recipe.reader
const update = encodeModule({
  ...document, edition: '1.10.0', recipe: {
    ...document.recipe, reader: { ...reader, fields: { ...reader.fields, turn: { type: 'integer', min: 1, max: 40 } } },
  },
})
const registryState = { sequence: 2, checkedAt: 200, signedIndex: proof }

function fixture(t: TestContext, afterStage?: () => void) {
  const dir = mkdtempSync(join(tmpdir(), 'module-library-'))
  const path = join(dir, 'profile.sqlite')
  let store = openSceneStore(path)
  const readers: DatabaseSync[] = []
  const closeReaders = () => {
    for (const reader of readers.splice(0)) {
      try { reader.close() } catch { /* already closed */ }
    }
  }
  t.after(() => {
    closeReaders()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    store, library: openModuleLibrary(store, { afterStage }),
    reopen() {
      closeReaders()
      store.close()
      store = openSceneStore(path)
      return openModuleLibrary(store)
    },
    db() {
      const db = new DatabaseSync(path)
      readers.push(db)
      return db
    },
  }
}

test('file and catalog share one preview, untouched bytes, one confirmation and no grants', t => {
  const { store, library } = fixture(t)
  assert.equal(openModuleLibrary(store), library)
  const canceled = library.preview(bytes)
  assert.equal(library.inspect(canceled.reviewId).document.edition, document.edition)
  assert.throws(() => library.previewVerified(bytes, proof, () => true), /Finish/)
  library.cancel(canceled.reviewId)
  assert.throws(() => library.confirm(canceled.reviewId), /Review/)
  assert.deepEqual(library.state().installed, [])
  const input = new Uint8Array(bytes)
  const review = library.preview(input)
  input.fill(0)
  const id = library.confirm(review.reviewId)
  assert.equal(library.confirm(review.reviewId), id)
  assert.equal(library.state().installed.length, 1)
  assert.deepEqual(store.modules!.read(review.digest), new Uint8Array(bytes))
  assert.throws(() => library.preview(bytes), /Already installed/)
  assert.deepEqual(store.readGrants(), [])
})

test('verified editions cannot be replaced by local namesakes or by unavailable offers', t => {
  const { library } = fixture(t)
  let available = true
  const pending = library.previewVerified(bytes, proof, () => available)
  available = false
  assert.throws(() => library.confirm(pending.reviewId), /no longer available/)
  library.cancel(pending.reviewId)
  assert.throws(() => library.previewVerified(update, proof, () => true), /match/)
  const verified = library.confirm(library.previewVerified(bytes, proof, () => true).reviewId)
  assert.throws(() => library.preview(update, verified), /same source/)
  const local = library.confirm(library.preview(bytes).reviewId)
  assert.notEqual(local, verified)
  assert.deepEqual(library.state().installed.map(item => item.origin), ['catalog', 'local'])
  assert.ok(!JSON.stringify(library.state()).includes(proof.signature))
  library.confirm(library.review(local, 'remove').reviewId)
  assert.equal(library.pin(verified).plan.document.title, document.title)
})

test('pinned runs keep original evidence, rollback survives restart, removal prunes both references', t => {
  const f = fixture(t)
  const { store, library } = f
  const id = library.confirm(library.preview(bytes).reviewId)
  const pinned = library.pin(id)
  assert.throws(() => library.review(id, 'remove'), /Stop/)
  const preview = library.preview(update, id)
  assert.ok(preview.changes?.some(line => line.includes('turn')))
  assert.equal(library.confirm(preview.reviewId), id)
  assert.equal(pinned.plan.document.edition, '1.0.0')
  assert.equal(pinned.valid(), true)
  pinned.release()
  assert.equal(pinned.valid(), false)
  assert.throws(() => library.preview(bytes, id), /newer/)
  assert.deepEqual(store.readGrants(), [])
  const next = f.reopen()
  assert.equal(next.state().installed[0].edition, '1.10.0')
  next.confirm(next.review(id, 'rollback').reviewId)
  assert.equal(next.state().installed[0].edition, '1.0.0')
  assert.throws(() => next.review(id, 'rollback'), /no earlier/)
  next.confirm(next.preview(update, id).reviewId)
  next.confirm(next.review(id, 'remove').reviewId)
  assert.equal(f.db().prepare('SELECT COUNT(*) AS n FROM module_blobs').get()?.n, 0)
  assert.deepEqual(f.reopen().state().installed, [])
})

test('a process interruption after staging preserves the previous edition and cleans the orphan on reopen', t => {
  let crash = false
  const f = fixture(t, () => { if (crash) throw Error('process interrupted') })
  const id = f.library.confirm(f.library.preview(bytes).reviewId)
  crash = true
  assert.throws(() => f.library.confirm(f.library.preview(update, id).reviewId), /interrupted/)
  assert.equal(f.library.state().installed[0].edition, '1.0.0')
  const reopened = f.reopen()
  assert.deepEqual(reopened.recovered, [id])
  assert.equal(reopened.pin(id).plan.document.edition, '1.0.0')
  assert.equal(f.db().prepare('SELECT COUNT(*) AS n FROM module_blobs').get()?.n, 1)
})

test('revalidate the staged blob within commit and reject a stale confirmation', t => {
  let change = () => {}
  const f = fixture(t, () => change())
  const id = f.library.confirm(f.library.preview(bytes).reviewId)
  const db = f.db()
  const next = f.library.preview(update, id)
  change = () => { db.prepare('UPDATE module_blobs SET bytes=zeroblob(size) WHERE digest=?').run(next.digest) }
  assert.throws(() => f.library.confirm(next.reviewId), /JSON/)
  assert.equal(f.library.state().installed[0].edition, '1.0.0')
  f.library.cancel(next.reviewId)
  const review = f.library.review(id, 'remove')
  db.prepare('DELETE FROM module_sources WHERE installation_id=?').run(id)
  assert.throws(() => f.library.confirm(review.reviewId), /no longer installed/)
})

test('registry high water and revocations persist and block active pins, local files and rollback', t => {
  const f = fixture(t)
  const { library } = f
  const id = library.confirm(library.preview(bytes).reviewId)
  const pin = library.pin(id)
  library.confirm(library.preview(update, id).reviewId)
  library.registry.save('test', registryState, [{ digest: pin.digest, reason: 'withdrawn' }])
  assert.equal(pin.valid(), false)
  pin.release()
  assert.throws(() => library.registry.save('test', { ...registryState, sequence: 1 }, []), /Stale/)
  const next = f.reopen()
  assert.deepEqual(next.registry.read('test'), registryState)
  assert.throws(() => next.review(id, 'rollback'), /revoked/)
  assert.throws(() => next.preview(bytes), /revoked/)
  next.registry.save('test', { ...registryState, sequence: 3 }, [])
  assert.equal(next.registry.revoked(pin.digest), 'withdrawn')
})

test('draft revisions reject concurrent edits and never appear in personal backup', t => {
  const f = fixture(t)
  const draft = { draftId: 'local', document, revision: 0 }
  const saved = f.library.drafts.save(draft)
  assert.equal(saved.revision, 1)
  assert.throws(() => f.library.drafts.save(draft), /changed/)
  assert.equal(f.library.drafts.save(saved).revision, 2)
  assert.throws(() => f.library.drafts.save(saved), /changed/)
  f.library.confirm(f.library.preview(bytes).reviewId)
  assert.deepEqual(f.store.exportSnapshot([]), { characters: [], scenes: [] })
  const next = f.reopen()
  assert.equal(next.drafts.read('local')?.revision, 2)
  assert.deepEqual(next.drafts.list()[0].document, document)
})
