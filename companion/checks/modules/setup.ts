import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { assertCounts, assertFields, harbor } from '../../fixtures/index.ts'
import { openSceneStore } from '../../src/storage/index.ts'
import { parseSetup } from '../../src/packs/index.ts'
import type { LibraryState } from '../../src/ui/library/types.ts'
import { rig, type App } from '../voice/rig.ts'
import { line } from '../sessions/cases.ts'

export const example = (name: string) => resolve('creator-kit/examples', name + '.json')
export function state(app: App) {
  const { library } = app.view() as { library?: LibraryState }
  assert.ok(library, app.view().notice ?? 'library state')
  return library
}
export async function press(app: App, label: string) {
  app.click(label)
  await app.idle()
}
export function filePicker(path: string, save: string) {
  return {
    path,
    async choose(kind: string) { return kind === 'setup' ? this.path : save },
    async confirmAssets() { return false },
  }
}

export async function sharing(bundled: boolean) {
  const f = rig()
  const recipient = rig()
  const path = join(f.profileDir, 'lighthouse.setup.json')
  const files = filePicker(example('free.setup'), path)
  const privateText = 'Private harbor journal'
  const pin = 'Keep this private pin'
  const credential = 'synthetic-proof-local-only'
  const app = f.launch(bundled, { files, library: {
    rights: manifest => manifest.edition === 'full' && manifest.assets.includes('reserved.png') && credential
      ? 'full' : 'preview',
  } })
  let other: App | undefined
  try {
    app.click('Check this PC')
    await app.idle()
    await press(app, 'Import a setup')
    assert.ok(state(app).preview?.characterOnly)
    await press(app, 'Install')
    assert.match(app.view().character.role, /maps the seabed/)
    app.click('Setup')
    await f.configure(app, false)
    await line(app, harbor.turns[0].user)
    await line(app, privateText)
    await app.act({ type: 'savePins', pins: [{ id: 'private-marker', text: pin, approved: true }] })
    const before = app.view().scene!
    assert.equal(before.exchanges.length, 2)
    assert.equal(before.pins[0].text, pin)
    app.click('Library')
    files.path = example('paid.module')
    await press(app, 'Import a file')
    assert.equal(state(app).preview?.canConfirm, false)
    assert.match(app.doc.body.textContent, /Public preview only/)
    await press(app, 'Cancel')
    files.path = join(f.profileDir, 'owned.json')
    writeFileSync(files.path, JSON.stringify({
      ...JSON.parse(readFileSync(example('paid.module'), 'utf8')), assets: ['reserved.png'],
    }))
    await press(app, 'Import a file')
    await press(app, 'Install')
    assert.equal(state(app).installed[0].edition, 'full')
    await press(app, 'Share a setup')
    assert.equal(state(app).preview?.kind, 'share')
    await press(app, 'Save setup file')
    const bytes = readFileSync(path, 'utf8')
    const data = parseSetup(bytes)
    assertFields(data, ['format', 'version', 'name', 'creator', 'character', 'capabilities'])
    assertFields(data.character, ['name', 'role', 'opening', 'personality'])
    assert.ok(data.capabilities.some(c => c.kind === 'portrait' && c.pack === 'example.studio.harbor'))
    other = recipient.launch(bundled, { files: filePicker(path, recipient.archive) })
    const initial = other.view().scenes.length
    await press(other, 'Import a setup')
    const missing = state(other).preview?.dependencies ?? []
    assert.match(missing.join(' '), /No voice|No compatible portrait/)
    assert.match(other.doc.body.textContent, /Import character only/)
    await press(other, 'Import character only')
    const imported = other.view().scene!
    assert.equal(imported.character.name, 'Iris')
    assert.equal(imported.character.role, before.character.role)
    assert.notEqual(imported.character.id, before.character.id)
    assert.equal(imported.writer, null)
    assert.deepEqual([imported.exchanges.length, imported.pins.length, recipient.requests.length], [0, 0, 0])
    const db = openSceneStore(recipient.file)
    const grants = db.readGrants().length
    db.close()
    const leaks = (...tokens: string[]) => tokens.filter(s => bytes.includes(s)).length
    const counts = {
      charactersImported: other.view().scenes.length - initial,
      privateMarkers: leaks(privateText, pin, harbor.turns[0].user, 'private-marker'),
      restrictedAssets: leaks('reserved.png', '"assets"'), privateIds: leaks(before.id, before.character.id, before.writer!.id),
      receipts: leaks(credential, '"receipt"'), grants,
      activations: state(app).installed.filter(m => m.enabled).length + recipient.guard.counts.discoveryTimers,
    }
    assertCounts('A11', counts)
    other.click('Setup')
    await recipient.configure(other, false)
    await line(other, 'A new conversation')
    assert.equal(other.view().scene?.exchanges.length, 1)
    return { case: 'A11', counts, fields: Object.keys(data), characterFields: Object.keys(data.character),
      capabilities: data.capabilities, missing, newPairs: 1 }
  } finally {
    await other?.close()
    await app.close()
    recipient.clean()
    f.clean()
  }
}

export async function rollback(bundled: boolean) {
  const f = rig()
  const files = filePicker(join(f.profileDir, 'test.json'), f.archive)
  const module = JSON.parse(readFileSync(example('preview.module'), 'utf8'))
  let fail = false
  const launch = () => f.launch(bundled, { files, library: {
    rights: () => 'full',
    afterStage() { if (fail) throw Error('Interrupted') },
  } })
  let app = launch()
  async function preview(edition: string, extras: object = {}) {
    writeFileSync(files.path, JSON.stringify({ ...module, edition, ...extras }))
    await press(app, 'Import a file')
  }
  try {
    app.click('Library')
    await preview('1')
    await press(app, 'Install')
    const edited = 'An edit independent of the pack'
    await app.act({ type: 'saveCharacter', character: { ...app.view().character, role: edited } })
    await preview('3', { hostVersions: [3] })
    assert.equal(state(app).preview?.canConfirm, false)
    await press(app, 'Cancel')
    writeFileSync(files.path, JSON.stringify({ ...JSON.parse(readFileSync(example('free.setup'), 'utf8')), startup: 'start' }))
    await press(app, 'Import a file')
    assert.match(app.view().notice ?? '', /startup/)
    assert.equal(state(app).preview, undefined)
    await preview('2')
    await press(app, 'Cancel')
    const editions = [state(app).installed[0].edition]
    fail = true
    await preview('2')
    await press(app, 'Install update')
    await app.close()
    const db = openSceneStore(f.file)
    assert.equal(db.recoverEdition('example.studio.harbor').staged?.edition, '2')
    db.close()
    fail = false
    app = launch()
    assert.match(app.view().notice ?? '', /Recovered/)
    app.click('Library')
    editions.push(state(app).installed[0].edition)
    await preview('2')
    await press(app, 'Install update')
    editions.push(state(app).installed[0].edition)
    await press(app, 'Roll back')
    await press(app, 'Restore previous edition')
    editions.push(state(app).installed[0].edition)
    assert.deepEqual(editions, ['1', '1', '2', '1'])
    const counts = {
      workingEditions: state(app).installed.length, lostEdits: Number(app.view().character.role !== edited),
      hooksRun: f.guard.counts.discoveryTimers + (app.view().activities?.length ?? 0),
      downloads: f.requests.length, purchases: f.guard.counts.remoteCalls,
    }
    assertCounts('A12', counts)
    return { case: 'A12', counts, editions, interrupted: '2' }
  } finally { await app.close(); f.clean() }
}
