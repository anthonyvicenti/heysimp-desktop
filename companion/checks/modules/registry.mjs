import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync, createReadStream } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { localCatalog } from '../../../catalog-worker/scripts/local.mjs'
import { publishExample, publishExamples } from '../../../catalog-worker/scripts/fixtures.mjs'
import { isolatedPackage } from '../../scripts/catalog-demo.mjs'
const { _electron } = createRequire(resolve('package.json'))('../connect-worker/node_modules/playwright')
assert.match(process.env.HOME, /^\/tmp\/oc-ux-home-[A-Za-z0-9]+$/)
assert.match(process.env.DISPLAY, /^:2\d\d$/)
assert.ok(!process.env.WAYLAND_DISPLAY)
const [out, root] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const archive = resolve(root) + '.tar.gz'
const local = await localCatalog({ assets: true, archive })
const trace = []
const errors = []
const uri = 'heysimp://module/example.studio.battlegrounds?version=1.3.0'
const source = resolve('examples/match/battlegrounds.heymod')
const flags = [
  '--mute-audio',
  '--disable-gpu',
  '--disable-background-networking',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
]
let demo,
  app,
  page,
  closed = false
const ui = (name) => page.getByRole('button', { name, exact: true }).first()
async function click(name) {
  await ui(name).click()
  trace.push(String(name))
}
async function shot(name) {
  await page.screenshot({ path: join(out, name + '.png'), animations: 'disabled' })
}
async function open(executable, arg, profile) {
  const env = { ...process.env, XDG_CONFIG_HOME: join(process.env.HOME, profile) }
  app = await _electron.launch({
    executablePath: executable,
    args: [...flags, ...(arg ? [arg] : [])],
    env,
    timeout: 15000,
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5000)
  await page.locator('main button').first().waitFor({ state: 'attached' })
  trace.push({
    packaged: await app.evaluate(
      ({ app }, exe) => app.getPath('exe') === exe && app.getAppPath() === exe.slice(0, -8) + 'resources/app',
      executable,
    ),
    profile,
  })
  assert.equal(trace.at(-1).packaged, true)
  return async (next) => {
    const child = spawn(join(dirname(executable), 'HeySimp'), [...flags, next], { env, stdio: 'ignore' })
    const [code] = await once(child, 'exit')
    assert.equal(code, 0)
  }
}
const check = (text) => page.getByText(text, { exact: true }).first().waitFor()
async function digest(iterable) {
  const hash = createHash('sha256')
  for await (const part of iterable) hash.update(part)
  return hash.digest('hex')
}
try {
  const [first, second] = await publishExamples(local)
  const initial = await local.stats()
  trace.push({ published: [first.digest, second.digest] })
  const warm = await open(join(root, 'electron'), source, 'offline')
  await check('Unverified local copy')
  await warm(uri)
  await check('Unverified local copy')
  await click('Install')
  await check('Installed · Off')
  await warm(uri)
  await check('Shared link')
  await shot('offline-link')
  assert.equal((await local.stats()).requests, initial.requests)
  await app.close()
  app = undefined
  demo = await isolatedPackage(root, local)
  const again = await open(demo.executable, uri, 'demo')
  await check('Shared link')
  await shot('link')
  assert.equal((await local.stats()).requests, initial.requests)
  trace.push({ startupCatalogRequests: 0 })
  await click('Load preview')
  await check('Verified catalog release')
  await again(uri)
  await check('Verified catalog release')
  await shot('verified')
  await click('Install')
  await check('Installed · Off')
  const count = (await local.stats()).requests
  await again(source)
  await check('Unverified local copy')
  await click('Cancel')
  assert.equal((await local.stats()).requests, count)
  await click('Try a replay')
  await click('Allow once')
  await click('Next step')
  await again(uri)
  await page.waitForTimeout(150)
  assert.equal(await page.getByText('Shared link', { exact: true }).count(), 0)
  const document = JSON.parse(readFileSync(source))
  const [major, minor] = document.edition.split('.')
  document.edition = major + '.' + (Number(minor) + 1) + '.0'
  document.title = 'Second round'
  document.recipe.reader.fields.round = { type: 'integer', min: 1, max: 100 }
  const next = join(process.env.HOME, 'update.heymod')
  writeFileSync(next, JSON.stringify(document))
  const update = await publishExample(local, 'publisher', next, 'Read round number when visible')
  if (await ui('Discover').isVisible()) await click('Discover')
  await click('Refresh')
  await click(/Review update.*Second round/)
  await check('New fields · round')
  await shot('update')
  await click('Install update')
  await check('Second round')
  await click('Next step')
  await click('Stop')
  await click('Roll back')
  await click('Restore previous edition')
  await click('Remove')
  await click('Confirm removal')
  if (await ui('Discover').isVisible()) await click('Discover')
  await page.locator('[data-focus=discover-search]').fill('kitchen')
  await shot('search')
  await click(/Load preview.*Cooking/)
  await click('Install')
  await check('Installed · Off')
  await click('Try a replay')
  await click('Allow once')
  const response = await fetch(local.origin + '/v1/reviews/' + second.submissionId, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + local.reviewer },
    body: JSON.stringify({ decision: 'revoke', digest: second.digest, rights: true, reason: 'Rehearsal recall' }),
  })
  assert.ok(response.ok, await response.text())
  await click('Refresh')
  await check('Revoked')
  await page.waitForTimeout(130)
  assert.equal(app.windows().length, 1)
  await shot('revoked')
  await click('Remove')
  await click('Confirm removal')
  await page.locator('[data-focus=discover-search]').fill('battlegrounds')
  await click(/Load preview.*Second round/)
  await click('Install')
  await check('Installed · Off')
  trace.push({ updatedDigest: update.digest })
  const download = await fetch(local.origin + '/downloads/heysimp-linux-x64.tar.gz')
  assert.ok(download.ok)
  const sha256 = await digest(download.body)
  assert.equal(sha256, await digest(createReadStream(archive)))
  trace.push({ downloadSha256: sha256, registry: await local.stats() })
  await local.close()
  closed = true
  await click('Refresh')
  await ui('Retry').waitFor()
  await shot('outage')
  await click('Try a replay')
  await click('Allow once')
  await click('Next step')
  await click('Stop')
  assert.deepEqual(errors, [])
} catch (error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(0, 1600))
    await shot('failure')
  }
  throw error
} finally {
  await app?.close().catch(() => {})
  if (!closed) await local.close()
  demo?.dispose()
  console.log(JSON.stringify({ trace, errors }))
  writeFileSync(join(out, 'trace.json'), JSON.stringify({ trace, errors }, null, 2))
}
