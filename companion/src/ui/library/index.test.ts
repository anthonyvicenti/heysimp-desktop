import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import type { HostView } from '../../contracts/index.ts'
import { LibraryView, type LibraryIntent, type LibraryModule, type LibraryPreview } from './index.ts'

const header: HostView = {
  revision: 1, screen: 'setup', localOnly: true, writerId: null, voice: { mode: 'off' },
  character: { id: 'one', name: 'Iris', role: 'Keeper', opening: 'Hello' },
  scene: null, history: 'empty', scenes: [], voices: [], writers: [],
  notice: 'PRIVATE NOTE', installs: ['private asset path'],
  grants: [{ capability: 'writer', destination: { id: 'private recipient', kind: 'remote' },
    categories: ['text'], id: 'private grant', revoked: false }],
}
const harbor: LibraryModule = {
  id: 'harbor', name: 'Harbor', publisher: 'Example studio', edition: '1', origin: 'direct',
  capabilities: ['portrait'], enabled: true,
}
const preview: LibraryPreview = {
  id: 'review-1', kind: 'install', name: 'Harbor · Edition 1', summary: 'Portrait by Example studio',
  canConfirm: true, downloadBytes: 0, compatibility: 'Works with this version',
  dependencies: [], destinations: ['This PC'], permissions: [],
}

function mount(t: TestContext, installed: readonly LibraryModule[] = []) {
  const { window } = new JSDOM()
  const root = window.document.body
  const actions: LibraryIntent[] = []
  const ui = LibraryView(root, intent => actions.push(intent))
  let revision = 0
  function show(preview?: LibraryPreview) {
    ui.update({ ...header, revision: ++revision, library: { catalog: 'unavailable', installed, preview } })
  }
  show()
  t.after(() => { ui.dispose(); window.close() })
  function find(label: string) {
    const found = [...root.querySelectorAll('button')].find(b => b.textContent === label)
    assert.ok(found, label)
    return found
  }
  return { root, show, find, actions, ui }
}

test('Direct import while catalog is down', t => {
  const { root, actions, show, find } = mount(t)
  assert.match(root.textContent, /Catalog unavailable/)
  assert.match(root.textContent, /No modules installed/)
  find('Import a file').click()
  find('Import a file').click()
  assert.deepEqual(actions, [{ type: 'import' }])
  show(preview)
  assert.match(root.textContent, /Works with this version/)
  assert.match(root.textContent, /No download/)
  assert.match(root.textContent, /Cost unknown/)
  assert.equal(root.querySelectorAll('input').length, 0)
  find('Install').click()
  assert.deepEqual(actions, [{ type: 'import' }, { type: 'confirm', previewId: 'review-1', mode: 'standard', grants: [] }])
})

test('Missing paid voice keeps text', t => {
  const { show, actions, root, find } = mount(t)
  show({
    ...preview, canConfirm: false, dependencies: ['Harbor voice missing'], characterOnly: true, textOnly: true,
    offers: [
      { seller: 'Studio', edition: 'Voice', moduleId: 'v', capabilities: ['voice'], price: '7 credits', billing: 'permanent' },
      { seller: 'Host', edition: 'Cloud', moduleId: 'c', capabilities: ['voice'], price: '4 credits', billing: 'subscription',
        allowance: '20 minutes', renewal: 'Monthly' },
    ],
  })
  assert.match(root.textContent, /Harbor voice missing/)
  assert.match(root.textContent, /One time · 7 credits/)
  assert.match(root.textContent, /Recurring · 4 credits · 20 minutes · Monthly/)
  assert.ok(find('Install').disabled)
  assert.ok(!find('Import character only').disabled)
  find('Keep text only').click()
  assert.deepEqual(actions, [{ type: 'confirm', previewId: 'review-1', mode: 'text', grants: [] }])
})

test('Expanded permissions remain pending', t => {
  const { show, actions, root, find } = mount(t, [harbor])
  const update: LibraryPreview = {
    ...preview, kind: 'update', name: 'Harbor · Edition 2', changes: ['New voice access'],
    destinations: ['Speaker on this PC'], permissions: [
      { id: 'audio', label: 'Play sound', reason: 'Read a reply aloud' },
      { id: 'facts', label: 'Match facts', reason: 'React to a game', optional: true, denied: true },
    ],
  }
  show(update)
  assert.match(root.textContent, /New voice access/)
  assert.match(root.textContent, /Speaker on this PC/)
  assert.match(root.textContent, /Pending separate approval/)
  assert.equal(root.querySelectorAll('input').length, 0)
  find('Install update').click()
  assert.deepEqual(actions, [{ type: 'confirm', previewId: 'review-1', mode: 'standard', grants: [] }])
  show({ ...update, kind: 'activate', id: 'review-2' })
  const [required, denied] = root.querySelectorAll('input')
  assert.ok(find('Enable with selected access').disabled)
  assert.equal(required.checked, false)
  assert.equal(denied.disabled, true)
  denied.click()
  required.click()
  find('Enable with selected access').click()
  assert.deepEqual(actions.at(-1), { type: 'confirm', previewId: 'review-2', mode: 'standard', grants: ['audio'] })
})

test('Sharing omits private data', t => {
  const { show, actions, root, find } = mount(t, [harbor])
  find('Share a setup').click()
  show({ ...preview, kind: 'share', summary: 'Iris and public preferences', fields: ['Character name', 'Role', 'Opening'] })
  assert.match(root.textContent, /Character name/)
  assert.match(root.textContent, /Private history, notes, story bindings, grants, receipts and restricted assets/)
  assert.doesNotMatch(root.textContent, /PRIVATE NOTE|private asset path|private recipient|private grant/)
  find('Save setup file').click()
  show()
  find('Personal backup').click()
  assert.deepEqual(actions, [
    { type: 'share' }, { type: 'confirm', previewId: 'review-1', mode: 'standard', grants: [] }, { type: 'backup' },
  ])
})

test('Canceled removal keeps the current edition', t => {
  const { show, actions, root, find } = mount(t, [harbor])
  assert.match(root.textContent, /Example studio · Edition 1 · Direct from creator/)
  find('Remove').click()
  show({
    ...preview, kind: 'remove', affectedScenes: ['The lantern room'], retained: ['Your edits to Iris'],
    alternatives: [{ id: 'other', label: 'Initials' }],
  })
  assert.match(root.textContent, /The lantern room/)
  assert.match(root.textContent, /Your edits to Iris/)
  assert.match(root.textContent, /Subscriptions continue/)
  assert.ok(find('Review Initials'))
  const stale = find('Confirm removal')
  find('Cancel').click()
  show()
  stale.click()
  assert.match(root.textContent, /Edition 1/)
  assert.match(root.textContent, /Enabled/)
  assert.deepEqual(actions, [{ type: 'review', moduleId: 'harbor', operation: 'remove' },
    { type: 'cancel', previewId: 'review-1' }])
})

test('a failed edition offers rollback and offline restoration only by explicit review', t => {
  const { show, actions, find, ui } = mount(t, [{ ...harbor, enabled: false, canRestore: true, canRollback: true }])
  find('Roll back').click()
  show()
  find('Restore purchase').click()
  show({ ...preview, kind: 'restore', canConfirm: false })
  assert.ok(find('Restore purchased edition').disabled)
  ui.dispose()
  assert.deepEqual(actions, [
    { type: 'review', moduleId: 'harbor', operation: 'rollback' },
    { type: 'review', moduleId: 'harbor', operation: 'restore' },
  ])
})
