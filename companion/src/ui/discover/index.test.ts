import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import { copy, installed, release, run, update } from '../../../fixtures/modules/index.ts'
import type { ModuleAction, ModuleReview, ModulesView, RegistryEntry } from '../../contracts/index.ts'
import { button } from '../base/index.ts'
import { Discover, Review, type CatalogAction, type CatalogView } from './index.ts'

const listing: RegistryEntry = {
  ...release, title: installed.title, summary: installed.summary,
  tags: ['auto battler', 'Endgame'], changelog: 'Finish line reactions.',
}
const link = { qualifiedId: listing.qualifiedId, edition: listing.edition }
const catalog: CatalogView = { entries: [listing], checkedAt: 1704067200000, expired: false }

function setup(t: TestContext) {
  const { window } = new JSDOM('<aside></aside><main></main>')
  const doc = window.document
  const root = doc.querySelector('aside')!
  const main = doc.querySelector('main')!
  const sent: CatalogAction[] = []
  const actions: ModuleAction[] = []
  let revision = 0
  const discover = Discover(root, action => sent.push(action))
  t.after(() => { discover.dispose(); window.close() })
  function draw(changes: Partial<CatalogView> = {}, modules: ModulesView = { installed: [] }) {
    discover.update({ revision: ++revision, screen: 'library', modules, catalog: { ...catalog, ...changes } })
  }
  function review(item: ModuleReview, changes: Partial<CatalogView> = {}, pinned?: string) {
    main.replaceChildren(Review(doc, item, [installed, copy],
      (label, _key, make) => button(doc, label, () => actions.push(make())), { ...catalog, ...changes }, pinned))
  }
  function find(label: string) {
    const target = [...doc.querySelectorAll('button')].find(item => item.textContent === label)
    assert.ok(target, label)
    return target
  }
  const click = (label: string) => find(label).click()
  function input(text: string) {
    const search = root.querySelector('input')!
    search.value = text
    search.dispatchEvent(new window.Event('input'))
    return search
  }
  function filter(key: string) {
    const select = root.querySelector('select')!
    select.value = key
    select.dispatchEvent(new window.Event('change'))
  }
  return { discover, root, main, doc, draw, review, click, find, input, filter, sent, actions }
}

test('opening and searching a cached snapshot stay local, preserve focus and retain the query offline', t => {
  const { doc, root, draw, click, input, sent } = setup(t)
  draw()
  click('Discover')
  assert.match(root.textContent!, /Last checked/)
  const search = input('round ' + listing.publisherId + ' ENDGAME')
  assert.equal(doc.activeElement, search)
  assert.equal(root.querySelector('h3')?.textContent, listing.title)
  input('missing title')
  assert.match(root.textContent!, /No matching releases/)
  search.setSelectionRange(3, 5)
  draw({ offline: true, expired: true })
  const after = root.querySelector('input')!
  assert.equal(doc.activeElement, after)
  assert.equal(after.selectionStart, 3)
  assert.equal(after.value, 'missing title')
  assert.match(root.textContent!, /Offline/)
  assert.match(root.textContent!, /Expired/)
  assert.equal(sent.length, 0)
  click('Refresh')
  click('Refresh')
  assert.deepEqual(sent, [{ type: 'refresh' }])
})

test('a link requires one exact preview, interruption offers cancellation and retry never substitutes a later edition', t => {
  const { doc, root, discover, draw, find, click, sent } = setup(t)
  draw({ pending: link, entries: [] })
  assert.match(root.textContent!, /Shared link/)
  assert.equal(doc.activeElement, root.querySelector('h2'))
  assert.equal(sent.length, 0)
  const load = find('Load preview')
  load.click()
  load.click()
  draw({ working: 'Verifying the file…' })
  assert.ok(root.querySelector('progress'))
  const cancel = find('Cancel download')
  assert.equal(doc.activeElement, cancel)
  load.click()
  cancel.click()
  discover.update({ revision: 1, screen: 'library', catalog })
  assert.ok(root.querySelector('progress'))
  draw({ error: 'File unavailable', retry: link, entries: [{ ...listing, edition: '50.0.0' }] })
  cancel.click()
  click('Retry')
  assert.deepEqual(sent, [{ type: 'load', ...link }, { type: 'cancel' }, { type: 'load', ...link }])
  draw({ pending: link })
  const dismiss = find('Dismiss')
  dismiss.click()
  discover.dispose()
  dismiss.click()
  assert.equal(sent.length, 4)
  assert.equal(sent[3].type, 'dismiss')
})

test('tool and compatibility filters separate unknown readiness, missing tools and incompatible editions', t => {
  const { root, draw, click, filter, input, sent } = setup(t)
  const incompatible = { ...listing, edition: '9.0.0', title: 'Too new', hostVersions: [3], digest: 'e'.repeat(64) }
  const ready = { ...listing, edition: '1.2.0', title: 'Ready', digest: 'd'.repeat(64) }
  const unknown = { ...listing, edition: '1.4.0', title: 'Unknown', digest: 'c'.repeat(64) }
  draw({ entries: [listing, incompatible, ready, unknown],
    assessments: { [listing.digest]: { needs: ['Window reader'] }, [ready.digest]: { needs: [] } } })
  click('Discover')
  assert.match(root.textContent!, /Needs setup · Window reader/)
  input('Too new')
  assert.match(root.textContent!, /Incompatible/)
  assert.equal(root.querySelector('article button'), null)
  input('')
  filter('compatible')
  assert.equal(root.querySelectorAll('article').length, 3)
  filter('ready')
  assert.equal(root.querySelectorAll('article').length, 1)
  assert.equal(root.querySelector('h3')?.textContent, 'Ready')
  assert.equal(sent.length, 0)
})

test('verified updates target the installed catalog copy only and a pinned run keeps its edition', t => {
  const { root, draw, click, filter, sent } = setup(t)
  const entries = [{ ...listing, edition: '1.10.0', digest: 'a'.repeat(64) }]
  const current = { ...installed, edition: '1.9.0' }
  draw({ entries }, { installed: [copy, current], run })
  click('Discover')
  filter('updates')
  assert.match(root.textContent!, /current run keeps/)
  assert.match(root.textContent!, /Update from 1.9.0/)
  click('Review update')
  assert.deepEqual(sent.pop(), { type: 'load', qualifiedId: listing.qualifiedId, edition: '1.10.0', installationId: current.installationId })
  draw({ entries }, { installed: [copy] })
  assert.equal(root.querySelectorAll('article').length, 0)
  filter('all')
  click('Load preview')
  assert.deepEqual(sent.pop(), { type: 'load', qualifiedId: listing.qualifiedId, edition: '1.10.0' })
})

test('bad status never offers a download and a disabled catalog never issues a request', t => {
  const { root, draw, click, sent } = setup(t)
  draw({ enabled: false }, { installed: [installed] })
  click('Discover')
  assert.match(root.textContent!, /Installed · Off/)
  draw({ assessments: { [listing.digest]: { revoked: 'Removed by publisher' } } })
  assert.match(root.textContent!, /Revoked/)
  assert.equal(root.querySelector('article button'), null)
  draw({ assessments: { [listing.digest]: { withdrawn: true } } }, { installed: [installed] })
  assert.equal(root.querySelector('article'), null)
  assert.match(root.textContent!, /withdrawn/)
  draw({ enabled: false, pending: link, entries: [] })
  assert.doesNotMatch(root.textContent!, /Load preview|Load this exact release/)
  assert.match(root.textContent!, /Import a file in Library/)
  assert.equal(sent.length, 0)
  click('Dismiss')
  assert.deepEqual(sent, [{ type: 'dismiss' }])
})

test('one review handles untrusted files, releases, permission differences, pinned rollback and removal', t => {
  const { main, review, find, click, actions } = setup(t)
  review({ ...update, title: '<img src=x>', needs: ['A local reader'] })
  assert.equal(main.querySelector('img'), null)
  assert.equal(main.querySelector('[data-focus="module-review"]')?.textContent, '<img src=x>')
  assert.match(main.textContent!, /Unverified local copy/)
  assert.match(main.textContent!, /A local reader/)
  assert.match(main.textContent!, /Possible costs/)
  assert.match(main.textContent!, /Where data goes/)
  assert.match(main.textContent!, /Reads turn/)
  assert.match(main.querySelector('td.changed')!.textContent!, /turn/)
  click('Preview replay')
  click('Install update')
  click('Cancel')
  assert.deepEqual(actions, ['preview', 'install', 'cancel'].map(type => ({ type, reviewId: update.reviewId })))
  const file: ModuleReview = { ...installed, operation: 'install', reviewId: 'exact' }
  review(file)
  assert.match(main.textContent!, /Verified catalog release/)
  assert.match(main.textContent!, /Start to connect Codex or Claude Code/)
  assert.match(main.textContent!, /AI replies use your own account/)
  assert.doesNotMatch(main.textContent!, /compatible reader/)
  assert.equal(main.querySelector('details')?.open, false)
  assert.match(main.querySelector('details')!.textContent!, /What it notices/)
  assert.match(main.textContent!, /Finish line reactions/)
  click('Install')
  assert.deepEqual(actions.at(-1), { type: 'install', reviewId: 'exact' })
  review(file, { assessments: { [file.digest]: { revoked: 'Unsupported' } } })
  assert.equal(find('Install').disabled, true)
  review({ ...file, operation: 'rollback' }, {}, installed.installationId)
  assert.equal(find('Restore previous edition').disabled, true)
  review({ ...file, operation: 'remove' })
  assert.match(main.textContent!, /both editions/)
  click('Confirm removal')
})

test('installing a module with an executable connector requires explicit trust confirmation', t => {
  const { main, review, find, click, actions } = setup(t)
  const withConnector: ModuleReview = {
    ...installed,
    operation: 'install',
    reviewId: 'conn-review',
    origin: 'local',
    connector: {
      name: 'league-connector.cjs',
      size: 42000,
      sha256: 'a'.repeat(64),
      source: 'community/heysimp-league@v1.0.0',
    },
  }
  review(withConnector)
  const warning = main.querySelector('[role="alert"]')
  assert.ok(warning)
  assert.match(warning.textContent!, /Executable local connector included/)
  assert.match(warning.textContent!, /league-connector\.cjs/)
  assert.match(warning.textContent!, /community\/heysimp-league@v1\.0\.0/)
  assert.equal(find('Install').disabled, true)

  const check = main.querySelector<HTMLInputElement>('[data-focus="module-connector-trust"]')!
  assert.ok(check)
  check.checked = true
  check.dispatchEvent(new main.ownerDocument.defaultView!.Event('change'))
  assert.equal(find('Install').disabled, false)
  click('Install')
  assert.deepEqual(actions.at(-1), { type: 'install', reviewId: 'conn-review' })
})
