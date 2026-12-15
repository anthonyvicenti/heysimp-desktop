import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { assertCounts, deferred, harbor } from '../../fixtures/index.ts'
import { openSceneStore } from '../../src/storage/index.ts'
import { edit, off, rig } from './rig.ts'

export async function personal(bundled: boolean) {
  const f = rig()
  let app = f.launch(bundled)
  try {
    app.click('Import offline assets')
    await app.idle()
    assert.equal(app.view().installs?.length, 2)
    assert.equal(f.requests.length, 0)
    await f.configure(app)
    const original = app.view().scene!.id
    app.click('Characters')
    edit(app, '[name=name]', 'Iris • 海')
    edit(app, '[name=description]', 'Glass & clocks')
    app.click('Save character')
    edit(app, '[data-kind=fact]', 'Sea green')
    edit(app, '[data-kind=private]', 'Notebook only')
    app.click('Save facts and notes')
    app.click('Conversation')
    const requests: string[] = []
    f.service.reply = async body => {
      requests.push(body)
      return harbor.turns[requests.length - 1].assistant
    }
    for (const pair of harbor.turns) {
      app.type(pair.user)
      app.click('Send')
      await app.idle()
    }
    assert.equal(requests.length, 2)
    for (const body of requests) {
      assert.ok(body.includes('Sea green') && body.includes('Iris • 海'))
      assert.ok(!body.includes('Notebook only'))
    }
    app.click('Characters')
    edit(app, '[name=name]', 'Iris after the storm')
    app.click('Save character')
    await app.act({ type: 'newScene', title: 'Excluded orchard', characterId: 'iris' })
    const disposable = app.view().scene!.id
    app.type('Private excluded draft')
    await app.act({ type: 'selectScene', sceneId: original })
    app.type('Unsubmitted next line')
    const source = app.view().scene!
    app.click('Personal backup')
    app.click('Review export')
    assert.match(app.doc.body.textContent, /readable private text/)
    app.click('Save backup')
    await app.idle()
    const bytes = statSync(f.archive).size
    const raw = readFileSync(f.archive, 'utf8')
    for (const marker of ['Excluded orchard', 'Private excluded draft', 'Unsubmitted next line', 'writerId',
      'ollama:', 'pocket', original, disposable, 'playback', 'credential']) assert.ok(!raw.includes(marker))
    const parsed = JSON.parse(raw)
    assert.deepEqual(Object.keys(parsed).sort(), ['characters', 'format', 'scenes', 'version'])
    await app.act({ type: 'selectVoice', voice: off })
    await app.close()
    const beforeRestart = f.requests.length
    app = f.launch(bundled)
    assert.equal(app.view().voice.mode, 'off')
    const assetsOnRelaunch = app.view().installs?.length
    assert.equal(assetsOnRelaunch, 2)
    assert.equal(f.requests.length, beforeRestart)
    const before = app.view().scenes.length
    app.click('Personal backup')
    app.click('Restore from file')
    await app.idle()
    assert.equal(app.view().backup?.kind, 'restore')
    app.click('Restore as new')
    await app.idle()
    const count = app.view().scenes.length
    const restored = app.view().scenes.at(-1)!.id
    await app.act({ type: 'selectScene', sceneId: restored })
    const copy = app.view().scene!
    const pairs = copy.exchanges.map(({ user, assistant }) => ({ user, assistant }))
    assert.deepEqual(pairs, harbor.turns)
    assert.deepEqual(copy.exchanges.map(p => p.speaker), ['Iris • 海', 'Iris • 海'])
    assert.equal(copy.character.name, 'Iris after the storm')
    assert.equal(copy.character.description, source.character.description)
    assert.equal(copy.draft, '')
    assert.equal(copy.writer, null)
    assert.deepEqual(copy.pins.map(p => [p.text, p.approved]), source.pins.map(p => [p.text, p.approved]))
    const ids = new Set([source.id, source.character.id, ...source.exchanges.map(p => p.turnId), ...source.pins.map(p => p.id)])
    const reusedIds = [copy.id, copy.character.id, ...copy.exchanges.map(p => p.turnId), ...copy.pins.map(p => p.id)]
      .filter(id => ids.has(id)).length
    assert.equal(app.doc.querySelector('.stage-initials')?.textContent, 'IA')
    const sql = new DatabaseSync(f.file)
    sql.exec("CREATE TRIGGER interrupt BEFORE INSERT ON messages WHEN NEW.role='assistant' BEGIN SELECT RAISE(ABORT,'interrupted'); END")
    await app.act({ type: 'previewRestore' })
    await app.act({ type: 'confirmBackup', previewId: app.view().backup!.id })
    assert.match(app.view().notice!, /failed/)
    sql.exec('DROP TRIGGER interrupt')
    sql.close()
    writeFileSync(f.archive, JSON.stringify({ ...parsed, version: 999 }))
    await app.act({ type: 'previewRestore' })
    assert.equal(app.view().backup, undefined)
    assert.match(app.view().notice!, /version/)
    await app.close()
    app = f.launch(bundled)
    const partialScenes = app.view().scenes.length - count
    assert.equal(app.view().characters?.length, 2)
    assert.equal(f.requests.length, beforeRestart)
    const db = openSceneStore(f.file)
    assert.equal(db.readScene(original).character.name, 'Iris after the storm')
    assert.equal(db.readScene(original).draft, 'Unsubmitted next line')
    assert.equal(db.readPlayback(restored).length, 0)
    db.close()

    await app.act({ type: 'selectScene', sceneId: disposable })
    app.click('Characters')
    app.click('Delete local scene')
    app.click('Cancel')
    const deletionsAfterCancel = count - app.view().scenes.length
    assert.equal(app.view().scene?.draft, 'Private excluded draft')
    await app.act({ type: 'checkDevices' })
    await app.act({ type: 'selectWriter', choiceId: 'ollama:iris:latest' })
    const pending = deferred<string>()
    const dispatched = deferred<void>()
    f.service.reply = async () => { dispatched.resolve(); return pending.promise }
    const sending = app.act({ type: 'send', text: 'Goodbye' })
    await dispatched.promise
    app.click('Characters')
    assert.equal(app.view().turn?.stage, 'writing')
    app.click('Delete local scene')
    app.click('Confirm deletion')
    pending.resolve('A late reply')
    await sending
    await app.close()
    app = f.launch()
    assert.equal(app.view().scenes.length, count - 1)
    const counts = {
      newScenes: count - before, restoredPairs: pairs.length, reusedIds, partialScenes,
      grants: parsed.grants?.length ?? 0, externalBindings: copy.exchanges.filter(pair => pair.writerId !== null).length,
      receipts: parsed.receipts?.length ?? 0, deletionsAfterCancel,
      resurrections: app.view().scenes.filter(s => s.id === disposable).length,
    }
    assertCounts('A08', counts)
    return { case: 'A08', counts, requests: f.requests, trace: f.trace, backup: {
      bytes, before, after: count, exactUnicode: true, historicalSpeakers: copy.exchanges.length,
      restoredPins: copy.pins.length, excludedScene: !raw.includes('Excluded orchard'), assetsOnRelaunch,
    } }
  } finally { await app.close(); f.clean() }
}
