import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { forbidden, setup } from '../../fixtures/index.ts'
import type { ModuleManifest, Offer, TurnRef } from '../contracts/index.ts'
import { parseSetup } from '../packs/index.ts'
import { openSceneStore } from '../storage/index.ts'
import { openLibrary, shareSetup, type Confirmation, type LibraryOptions } from './index.ts'

const id = 'example.studio.harbor'
const harbor: ModuleManifest = {
  format: 'heysimp.module', version: 1, publisherId: 'example.studio', moduleId: 'harbor',
  edition: 'preview', assets: [], hostVersions: [1], access: [], capabilities: ['portrait'],
}
const one = { ...harbor, edition: '1', assets: ['one.png'] }
const two: ModuleManifest = { ...one, edition: '2', assets: ['two.png'], access: ['speech'] }
const full: ModuleManifest = { ...two, edition: 'full', capabilities: ['portrait', 'voice'] }
const options: LibraryOptions = {
  inventory: () => ({ providers: [{ kind: 'writer', id: 'script' }] }),
  rights: manifest => manifest.edition === 'full' ? undefined : 'full',
}
const share = { name: setup.name, creator: setup.creator, fields: ['role', 'opening'], capabilities: setup.capabilities } as const

function fixture(t: TestContext, config = options) {
  const root = mkdtempSync(join(tmpdir(), 'companion-library-'))
  const path = join(root, 'profile.sqlite')
  let current = openSceneStore(path)
  t.after(() => {
    current.close()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    store: current, library: openLibrary(current, config),
    reopen(updated = config) {
      current.close()
      current = openSceneStore(path)
      return { store: current, library: openLibrary(current, updated) }
    },
  }
}

function applied(result: Confirmation) {
  assert.equal(result.status, 'applied')
  return result
}

function importIris(library: ReturnType<typeof openLibrary>) {
  const { sceneId } = applied(library.confirm(library.preview(setup).id))
  assert.ok(sceneId)
  return sceneId
}

test('A11 · A single public character crosses profiles without local IDs, private writing or restricted files', t => {
  const { store, library } = fixture(t)
  applied(library.confirm(library.preview({ ...one, assets: ['PRIVATE-art.png'] }).id))
  store.saveCharacter({ id: 'PRIVATE-character', ...setup.character, description: 'PRIVATE-bio', portrait: 'PRIVATE-asset' })
  const scene = store.createScene({ id: 'PRIVATE-scene', characterId: 'PRIVATE-character', title: 'PRIVATE-title' })
  store.switchWriter(scene.id, scene.revision, {
    id: 'PRIVATE-writer', mode: 'bound', destination: { id: 'PRIVATE-session', kind: 'remote' },
    firstSequence: 1, transfer: { kind: 'none' },
  })
  const ref: TurnRef = { sceneId: scene.id, turnId: 'PRIVATE-turn', operationId: 'PRIVATE-op', generation: 1 }
  store.beginTurn(ref, 'PRIVATE-text')
  store.markDispatched(ref)
  store.stageReply(ref, 'PRIVATE-reply')
  store.finishTurn(ref)
  store.savePins(scene.id, [{ id: 'PRIVATE-pin', text: 'PRIVATE-fact', approved: true }])
  store.saveDraft(scene.id, 'PRIVATE-draft')
  store.updateGrant({ id: 'PRIVATE-grant', revoked: false, categories: ['text'], capability: 'writer',
    destination: { id: 'PRIVATE-session', kind: 'remote' } })
  const preview = library.share(scene.id, share)
  assert.doesNotMatch(JSON.stringify(preview), /PRIVATE/)
  const { file } = applied(library.confirm(preview.id))
  assert.ok(file)
  assert.doesNotMatch(file, /PRIVATE|receipt|grant|portrait.png|binding|draft|pins/i)
  assert.deepEqual(parseSetup(file), setup)
  const { store: clean, library: recipient } = fixture(t)
  const review = recipient.preview(file)
  assert.match(review.dependencies!.join(' '), /voice optional.*portrait optional.*activity optional/)
  const { sceneId } = applied(recipient.confirm(review.id))
  assert.ok(sceneId)
  const imported = clean.readScene(sceneId)
  assert.equal(imported.character.name, 'Iris')
  assert.notEqual(imported.character.id, scene.character.id)
  assert.deepEqual(imported.exchanges, [])
  assert.deepEqual(imported.pins, [])
  assert.equal(imported.draft, '')
  assert.equal(imported.writer, null)
  assert.deepEqual(clean.readGrants(), [])
  assert.deepEqual(recipient.choices(imported.character.id), setup.capabilities)
  assert.deepEqual(shareSetup(clean.exportSnapshot([sceneId]), { ...share, fields: [] }).character,
    { name: 'Iris', role: '', opening: '' })
})

test('Missing dependencies allow character or text only and the reviewed file is detached from the caller', t => {
  const { library, store } = fixture(t, {})
  const bytes = new TextEncoder().encode(JSON.stringify(setup))
  const preview = library.preview(bytes)
  bytes.fill(0)
  assert.equal(preview.canConfirm, false)
  assert.equal(preview.characterOnly, true)
  assert.throws(() => library.confirm(preview.id), /unavailable/)
  const { sceneId } = applied(library.confirm(preview.id, 'character'))
  const person = store.readScene(sceneId!).character
  assert.equal(person.name, 'Iris')
  assert.deepEqual(library.choices(person.id), [])
  assert.throws(() => library.confirm(preview.id, 'character'), /again/)
  const text = fixture(t)
  const review = text.library.preview(setup)
  assert.equal(review.textOnly, true)
  const saved = applied(text.library.confirm(review.id, 'text'))
  assert.deepEqual(text.library.choices(text.store.readScene(saved.sceneId!).character.id), [setup.capabilities[0]])
})

test('Alternatives require another review and change only the selected public preference', t => {
  const { library, store } = fixture(t)
  applied(library.confirm(library.preview({ ...harbor, moduleId: 'dock' }).id))
  const initial = library.preview(setup)
  const choiceId = initial.alternatives![0].id
  assert.equal(choiceId, 'portrait:example.studio.dock')
  const changed = library.alternative(initial.id, choiceId)
  assert.notEqual(changed.id, initial.id)
  assert.throws(() => library.confirm(initial.id), /again/)
  assert.equal(store.listScenes().length, 0)
  const { sceneId } = applied(library.confirm(changed.id))
  const choices = library.choices(store.readScene(sceneId!).character.id)
  assert.deepEqual(choices[2], { ...setup.capabilities[2], pack: 'example.studio.dock' })
  assert.equal(library.state().installed[0].enabled, false)
})

test('A12 · Cancellation, interruption, reopen, successful update and rollback preserve edits', t => {
  let interrupted = false
  const f = fixture(t, { ...options, afterStage: () => { if (interrupted) throw new Error('interruption') } })
  const { library, store } = f
  applied(library.confirm(library.preview(one).id))
  const sceneId = importIris(library)
  const edited = { ...store.readScene(sceneId).character, role: 'Keeper and clockmaker' }
  store.saveCharacter(edited)
  const other = store.createScene({ id: 'other', characterId: edited.id, title: 'Another evening' })
  store.saveDraft(other.id, 'Unrelated draft')
  const unsupported = library.preview({ ...two, edition: '3', hostVersions: [3] })
  assert.equal(unsupported.canConfirm, false)
  assert.throws(() => library.confirm(unsupported.id), /unavailable/)
  assert.throws(() => library.preview({ ...two, startup: 'launch' }), /startup/)
  const update = library.preview(two)
  assert.match(update.changes!.join(' '), /Replaces edition 1.*New access requested.*speech/)
  assert.equal(update.permissions![0].id, 'speech')
  library.cancel(update.id)
  assert.throws(() => library.confirm(update.id), /again/)
  assert.equal(store.recoverEdition(id).staged, null)
  interrupted = true
  const attempt = library.preview(two)
  assert.throws(() => library.confirm(attempt.id), /interruption/)
  assert.equal(store.recoverEdition(id).current?.edition, '1')
  assert.equal(store.recoverEdition(id).staged?.edition, '2')
  interrupted = false
  const next = f.reopen()
  assert.deepEqual(next.library.recovered, [id])
  assert.equal(next.store.recoverEdition(id).staged, null)
  assert.equal(next.library.state().installed[0].edition, '1')
  assert.deepEqual(next.library.choices(edited.id), setup.capabilities)
  applied(next.library.confirm(next.library.preview(two).id))
  assert.equal(next.library.state().installed[0].canActivate, false)
  next.store.savePins(sceneId, [{ id: 'late', text: 'Keep this edit', approved: true }])
  const latest = f.reopen()
  assert.equal(latest.library.state().installed[0].edition, '2')
  assert.equal(latest.library.state().installed[0].canRollback, true)
  applied(latest.library.confirm(latest.library.review(id, 'rollback').id))
  const restored = f.reopen()
  assert.equal(restored.library.state().installed[0].edition, '1')
  assert.equal(restored.library.state().installed[0].canRollback, false)
  assert.deepEqual(restored.store.readScene(sceneId).character, edited)
  assert.equal(restored.store.readScene(sceneId).pins[0].text, 'Keep this edit')
  assert.equal(restored.store.readScene(other.id).draft, 'Unrelated draft')
})

test('An interrupted first installation is discoverable on reopen and rolls back to an empty library', t => {
  const f = fixture(t, { ...options, afterStage: () => { throw new Error('interruption') } })
  assert.throws(() => f.library.confirm(f.library.preview(one).id), /interruption/)
  const { library, store } = f.reopen()
  assert.deepEqual(library.recovered, [id])
  assert.deepEqual(library.state().installed, [])
  assert.deepEqual(store.recoverEdition(id), { current: null, staged: null })
})

test('A public preview, price or fabricated grant cannot unlock a restricted edition', t => {
  const offer: Offer = { seller: 'Example studio', moduleId: id, edition: 'full', billing: 'permanent',
    capabilities: full.capabilities, price: '7 credits' }
  let allowed = false
  const { library, store } = fixture(t, {
    rights: manifest => allowed || manifest.edition === 'preview' ? 'full' : undefined,
    offers: () => [offer],
  })
  applied(library.confirm(library.preview(harbor).id))
  const locked = library.preview(full)
  assert.deepEqual(locked.offers, [offer])
  assert.equal(locked.canConfirm, false)
  assert.match(locked.changes!.join(' '), /Public preview only/)
  assert.throws(() => library.confirm(locked.id, 'standard', ['speech']), /separate/)
  assert.throws(() => library.confirm(locked.id), /unavailable/)
  allowed = true
  const update = library.preview(full)
  assert.equal(update.canConfirm, true)
  allowed = false
  const stale = library.confirm(update.id)
  assert.equal(stale.status, 'refreshed')
  assert.equal(stale.preview.canConfirm, false)
  assert.notEqual(stale.preview.id, update.id)
  assert.equal(store.recoverEdition(id).current?.edition, 'preview')
  assert.equal(store.recoverEdition(id).staged, null)
  assert.deepEqual(store.readGrants(), [])
})

test('A rights change during staging clears the candidate before committing an update', t => {
  let fullAccess = true
  const { library, store } = fixture(t, {
    rights: item => item.edition === 'preview' || fullAccess ? 'full' : 'preview',
    afterStage: entry => { if (entry.edition === 'full') fullAccess = false },
  })
  applied(library.confirm(library.preview(harbor).id))
  const result = library.confirm(library.preview(full).id)
  assert.equal(result.status, 'refreshed')
  assert.equal(result.preview.canConfirm, false)
  assert.equal(store.recoverEdition(id).staged, null)
  assert.equal(store.recoverEdition(id).current?.edition, 'preview')
})

test('Only the previous committed edition can roll back and a rollback never re-enables a module', t => {
  const f = fixture(t)
  const { library } = f
  applied(library.confirm(library.preview(one).id))
  applied(library.confirm(library.preview({ ...one, edition: '2' }).id))
  applied(library.confirm(library.review(id, 'activate').id))
  applied(library.confirm(library.preview({ ...one, edition: '3' }).id))
  assert.equal(library.state().installed[0].enabled, false)
  applied(library.confirm(library.review(id, 'rollback').id))
  const { library: reopened } = f.reopen()
  assert.equal(reopened.state().installed[0].edition, '2')
  assert.equal(reopened.state().installed[0].enabled, false)
  assert.equal(reopened.state().installed[0].canRollback, false)
  assert.throws(() => reopened.review(id, 'rollback'), /no longer available/)
})

test('Changing inventory or public character text refreshes a stale review instead of importing or exporting', t => {
  let writer = true
  const { library, store } = fixture(t, { inventory: () => writer ? options.inventory!() : {} })
  const initial = library.preview(setup)
  writer = false
  const refreshed = library.confirm(initial.id)
  assert.equal(refreshed.status, 'refreshed')
  assert.equal(refreshed.preview.canConfirm, false)
  assert.equal(store.listCharacters().length, 0)
  const saved = applied(library.confirm(refreshed.preview.id, 'character'))
  const person = store.readScene(saved.sceneId!).character
  const sharing = library.share(saved.sceneId!, share)
  store.saveCharacter({ ...person, opening: 'Changed opening.' })
  const revised = library.confirm(sharing.id)
  assert.equal(revised.status, 'refreshed')
  assert.match(revised.preview.fields!.join(' '), /Changed opening/)
  assert.match(applied(library.confirm(revised.preview.id)).file!, /Changed opening/)
})

test('Disable and removal review every linked scene, retain edits and persist across reopen', t => {
  const f = fixture(t)
  const { library, store } = f
  applied(library.confirm(library.preview(one).id))
  const sceneId = importIris(library)
  const person = store.readScene(sceneId).character
  store.saveCharacter({ ...person, name: 'Iris, edited' })
  applied(library.confirm(library.review(id, 'activate').id))
  const reopened = f.reopen()
  assert.equal(reopened.library.state().installed[0].enabled, true)
  const remove = reopened.library.review(id, 'remove')
  assert.deepEqual(remove.affectedScenes, [setup.name])
  reopened.library.cancel(remove.id)
  assert.equal(reopened.library.state().installed[0].enabled, true)
  const disable = reopened.library.review(id, 'disable')
  reopened.store.createScene({ id: 'two', characterId: person.id, title: 'New scene' })
  const refreshed = reopened.library.confirm(disable.id)
  assert.equal(refreshed.status, 'refreshed')
  assert.deepEqual(refreshed.preview.affectedScenes, [setup.name, 'New scene'])
  applied(reopened.library.confirm(refreshed.preview.id))
  const off = f.reopen()
  assert.equal(off.library.state().installed[0].enabled, false)
  applied(off.library.confirm(off.library.review(id, 'remove').id))
  const after = f.reopen()
  assert.deepEqual(after.library.state().installed, [])
  assert.equal(after.store.readScene(sceneId).character.name, 'Iris, edited')
  assert.equal(after.store.listScenes().length, 2)
  assert.deepEqual(after.store.recoverEdition(id).current?.assets, [])
})

test('Import and installation produce no provider calls, discovery, grants or activations', t => {
  const { library, store } = fixture(t)
  const guard = forbidden()
  t.mock.method(globalThis, 'fetch', () => guard.hit('remoteCalls'))
  t.mock.method(globalThis, 'setInterval', () => guard.hit('discoveryTimers'))
  const grants = t.mock.method(store, 'updateGrant')
  const preferences = t.mock.method(store, 'savePreferences')
  applied(library.confirm(library.preview(harbor).id))
  const sceneId = importIris(library)
  assert.equal(store.readScene(sceneId).writer, null)
  assert.equal(library.state().installed.filter(item => item.enabled).length, 0)
  assert.equal(grants.mock.callCount(), 0)
  assert.equal(preferences.mock.callCount(), 0)
  assert.deepEqual(guard.counts, { remoteCalls: 0, discoveryTimers: 0, microphoneStarts: 0, plays: 0 })
})
