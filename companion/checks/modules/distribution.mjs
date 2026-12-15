// Run from companion/ under Node 24. All mutable state belongs to one private temporary profile.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const source = (path) => import(pathToFileURL(resolve(path)).href)
const { openSceneStore } = await source('src/storage/index.ts')
const { openModuleLibrary } = await source('src/library/index.ts')
const { distributor, moduleLink, registryHTTP } = await source('src/distribution/index.ts')
const { encodeModule } = await source('src/packs/module.ts')
const { localCatalog } = await source('../catalog-worker/scripts/local.mjs')
const { publishExamples, publishExample } = await source('../catalog-worker/scripts/fixtures.mjs')

async function exercise(local, directory) {
  const { origin, keys } = local
  const profile = join(directory, 'profile.sqlite')
  const [match, cooking] = await publishExamples(local)
  const original = readFileSync('examples/match/battlegrounds.heymod')
  const link = moduleLink('heysimp://module/' + match.qualifiedId + '?version=' + match.edition)
  assert(link)
  async function moderate(row, decision) {
    const response = await fetch(origin + '/v1/reviews/' + row.submissionId, {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + local.reviewer, 'content-type': 'application/json' },
      body: JSON.stringify({ digest: row.digest, decision, reason: 'Sample withdrawn', rights: true }),
    })
    assert.equal(response.status, 200)
    return response.json()
  }

  let store, library, client, interrupt, offline, stale
  let attempts = 0
  const port = registryHTTP(origin, async (url, options) => {
    assert.equal(new URL(url).origin, origin)
    assert.equal(options.credentials, 'omit')
    attempts++
    if (offline) throw Error('Disconnected')
    if (stale && url.endsWith('/v1/index')) return Response.json(stale)
    return fetch(url, options)
  })
  function reopen() {
    const before = attempts
    store?.close()
    store = openSceneStore(profile)
    library = openModuleLibrary(store, {
      afterStage() {
        if (interrupt) throw Error('Interrupted after staging')
      },
    })
    client = distributor(library, { origin, keys, port })
    assert.equal(attempts, before)
  }
  const installed = (id) => library.state().installed.find((row) => row.installationId === id)
  try {
    reopen()
    assert.equal(client.snapshot().entries.length, 0)
    assert.equal(attempts, 0)
    await client.refresh()
    const initial = client.snapshot()
    assert.deepEqual(initial.entries.map((entry) => entry.digest).sort(), [match.digest, cooking.digest].sort())
    const firstIndex = library.registry.read(origin).signedIndex
    offline = true
    reopen()
    assert.equal(attempts, 1)
    assert.deepEqual(client.snapshot(), initial)
    await assert.rejects(client.refresh(), /Disconnected/)
    assert.deepEqual(client.snapshot(), initial)

    offline = false
    const interrupted = await client.load(link)
    offline = true
    await assert.rejects(client.confirm(interrupted.reviewId), /Disconnected/)
    assert.deepEqual(library.state().installed, [])
    library.cancel(interrupted.reviewId)

    offline = false
    const withdrawing = await client.load(cooking)
    await moderate(cooking, 'withdraw')
    await assert.rejects(client.confirm(withdrawing.reviewId), /unavailable/)
    assert.deepEqual(library.state().installed, [])
    library.cancel(withdrawing.reviewId)
    await assert.rejects(client.load(cooking), /unavailable/)

    const preview = await client.load(link)
    assert.equal(preview.digest, match.digest)
    const verifiedId = await client.confirm(preview.reviewId)
    assert.equal(installed(verifiedId).origin, 'catalog')
    const beforeFile = attempts
    const localId = library.confirm(library.preview(original).reviewId)
    assert.equal(attempts, beforeFile)
    assert.notEqual(localId, verifiedId)
    assert.equal(installed(localId).origin, 'local')
    assert.equal(installed(localId).digest, installed(verifiedId).digest)

    const next = join(directory, 'next.heymod')
    writeFileSync(next, encodeModule({ ...JSON.parse(original), edition: '1.10.0' }))
    const update = await publishExample(local, 'publisher', next, 'Updated example')
    await client.refresh()
    assert.deepEqual(
      client.updates().map((item) => item.installationId),
      [verifiedId],
    )
    const staged = await client.load(update, verifiedId)
    interrupt = true
    await assert.rejects(client.confirm(staged.reviewId), /Interrupted after staging/)
    interrupt = false
    reopen()
    assert.deepEqual(library.recovered, [verifiedId])
    assert.equal(installed(verifiedId).digest, match.digest)

    const pin = library.pin(verifiedId)
    const replacement = await client.load(update, verifiedId)
    assert.equal(await client.confirm(replacement.reviewId), verifiedId)
    assert.equal(installed(verifiedId).digest, update.digest)
    assert.equal(installed(verifiedId).previousEdition, match.edition)
    assert.equal(pin.digest, match.digest)
    assert.equal(pin.valid(), true)
    pin.release()

    const rollback = library.review(verifiedId, 'rollback')
    const localPin = library.pin(localId)
    await moderate(match, 'revoke')
    await client.refresh()
    assert.equal(localPin.valid(), false)
    localPin.release()
    assert.throws(() => library.confirm(rollback.reviewId), /revoked/)
    library.cancel(rollback.reviewId)
    assert.equal(installed(verifiedId).previousEdition, undefined)
    assert.equal(installed(verifiedId).digest, update.digest)
    assert.equal(installed(localId).revoked, 'Sample withdrawn')
    const latest = client.snapshot()
    stale = firstIndex
    await assert.rejects(client.refresh(), /Stale/)
    assert.deepEqual(client.snapshot(), latest)

    offline = true
    const beforeRestart = attempts
    reopen()
    assert.deepEqual(client.snapshot(), latest)
    assert.throws(() => library.review(verifiedId, 'rollback'), /revoked/)
    assert.throws(() => library.pin(localId), /revoked/)
    assert.throws(() => library.preview(original), /revoked/)
    const ok = library.pin(verifiedId)
    assert.equal(ok.digest, update.digest)
    ok.release()
    assert.equal(attempts, beforeRestart)
    console.log(
      JSON.stringify({
        startupRequests: 0,
        creators: 2,
        blockedConfirmations: 2,
        recoveredUpdates: 1,
        blockedRollback: true,
        blockedLocalCopy: true,
        retainedEdition: installed(verifiedId).edition,
        requestsAttempted: attempts,
      }),
    )
  } finally {
    store?.close()
  }
}

const folder = mkdtempSync(join(tmpdir(), 'hs-dist-'))
try {
  const local = await localCatalog()
  try {
    await exercise(local, folder)
  } finally {
    await local.close()
  }
} finally {
  rmSync(folder, { recursive: true, force: true })
}
