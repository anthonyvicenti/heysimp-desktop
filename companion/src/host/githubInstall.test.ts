import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { activityManager } from './activity.ts'
import { fetchGithubModule, parseGithubRepo } from './githubInstall.ts'
import { openModuleLibrary } from '../library/modules.ts'
import { openSceneStore } from '../storage/index.ts'

test('parseGithubRepo accepts owner/repo and GitHub HTTPS URLs and rejects unsafe inputs', () => {
  assert.deepEqual(parseGithubRepo('anthonyvicenti/heysimp-battlegrounds'), {
    owner: 'anthonyvicenti',
    repo: 'heysimp-battlegrounds',
    slug: 'anthonyvicenti/heysimp-battlegrounds',
  })
  assert.deepEqual(parseGithubRepo('https://github.com/anthonyvicenti/heysimp-cooking.git'), {
    owner: 'anthonyvicenti',
    repo: 'heysimp-cooking',
    slug: 'anthonyvicenti/heysimp-cooking',
  })
  assert.equal(parseGithubRepo('http://github.com/anthonyvicenti/heysimp-cooking'), null)
  assert.equal(parseGithubRepo('https://evil.example/anthonyvicenti/heysimp-cooking'), null)
  assert.equal(parseGithubRepo('../escape/repo'), null)
  assert.equal(parseGithubRepo('only-one-segment'), null)
})

test('fetchGithubModule downloads .heymod from GitHub Release assets and detects optional connector', async () => {
  const heymodBytes = Buffer.from('{"format":"heysimp.module","version":2}', 'utf8')
  const fakeFetch = (async (url: string | URL) => {
    const href = String(url)
    if (href === 'https://api.github.com/repos/anthonyvicenti/heysimp-battlegrounds/releases/latest') {
      return new Response(JSON.stringify({
        tag_name: 'v1.4.0',
        assets: [
          {
            name: 'battlegrounds.heymod',
            browser_download_url: 'https://github.com/anthonyvicenti/heysimp-battlegrounds/releases/download/v1.4.0/battlegrounds.heymod',
            size: heymodBytes.length,
          },
          {
            name: 'battlegrounds-connector.cjs',
            browser_download_url: 'https://github.com/anthonyvicenti/heysimp-battlegrounds/releases/download/v1.4.0/battlegrounds-connector.cjs',
            size: 350000,
          },
        ],
      }), { status: 200 })
    }
    if (href.endsWith('/battlegrounds.heymod')) {
      return new Response(heymodBytes, { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  const result = await fetchGithubModule('anthonyvicenti/heysimp-battlegrounds', fakeFetch)
  assert.equal(result.filename, 'battlegrounds.heymod')
  assert.equal(result.releaseTag, 'v1.4.0')
  assert.deepEqual(Buffer.from(result.bytes), heymodBytes)
  assert.equal(result.connectorAsset?.name, 'battlegrounds-connector.cjs')
})

test('fetchGithubModule falls back to raw main dist/<short>.heymod when no GitHub release exists yet', async () => {
  const heymodBytes = Buffer.from('{"format":"heysimp.module","version":2}', 'utf8')
  const fakeFetch = (async (url: string | URL) => {
    const href = String(url)
    if (href.endsWith('/releases/latest')) return new Response('not found', { status: 404 })
    if (href === 'https://raw.githubusercontent.com/anthonyvicenti/heysimp-cooking/main/dist/cooking.heymod') {
      return new Response(heymodBytes, { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  const result = await fetchGithubModule('anthonyvicenti/heysimp-cooking', fakeFetch)
  assert.equal(result.filename, 'cooking.heymod')
  assert.deepEqual(Buffer.from(result.bytes), heymodBytes)
})

test('fetchGithubModule matches connector by moduleId and rejects multiple .heymod or mismatched connector assets', async () => {
  const speedrunBytes = Buffer.from(JSON.stringify({ format: 'heysimp.module', version: 2, moduleId: 'speedrun' }), 'utf8')

  // Multiple .heymod files in one release -> rejected.
  await assert.rejects(
    () => fetchGithubModule('acme/mod', (async () => new Response(JSON.stringify({
      tag_name: 'v1.0.0',
      assets: [
        { name: 'a.heymod', browser_download_url: 'https://github.com/acme/mod/releases/download/v1.0.0/a.heymod', size: 10 },
        { name: 'b.heymod', browser_download_url: 'https://github.com/acme/mod/releases/download/v1.0.0/b.heymod', size: 10 },
      ],
    }), { status: 200 })) as typeof fetch),
    /multiple \.heymod files/i,
  )

  // Stale my-game-connector.cjs alongside speedrun-connector.cjs -> picks speedrun-connector.cjs.
  const picked = await fetchGithubModule('acme/speedrun', (async (url: string | URL) => {
    const href = String(url)
    if (href.endsWith('/releases/latest')) {
      return new Response(JSON.stringify({
        tag_name: 'v1.0.0',
        assets: [
          { name: 'speedrun.heymod', browser_download_url: 'https://github.com/acme/speedrun/releases/download/v1.0.0/speedrun.heymod', size: speedrunBytes.length },
          { name: 'my-game-connector.cjs', browser_download_url: 'https://github.com/acme/speedrun/releases/download/v1.0.0/my-game-connector.cjs', size: 100 },
          { name: 'speedrun-connector.cjs', browser_download_url: 'https://github.com/acme/speedrun/releases/download/v1.0.0/speedrun-connector.cjs', size: 100 },
        ],
      }), { status: 200 })
    }
    return new Response(speedrunBytes, { status: 200 })
  }) as typeof fetch)
  assert.equal(picked.connectorAsset?.name, 'speedrun-connector.cjs')

  // Only mismatched connector asset -> rejected.
  await assert.rejects(
    () => fetchGithubModule('acme/speedrun', (async (url: string | URL) => {
      const href = String(url)
      if (href.endsWith('/releases/latest')) {
        return new Response(JSON.stringify({
          tag_name: 'v1.0.0',
          assets: [
            { name: 'speedrun.heymod', browser_download_url: 'https://github.com/acme/speedrun/releases/download/v1.0.0/speedrun.heymod', size: speedrunBytes.length },
            { name: 'my-game-connector.cjs', browser_download_url: 'https://github.com/acme/speedrun/releases/download/v1.0.0/my-game-connector.cjs', size: 100 },
          ],
        }), { status: 200 })
      }
      return new Response(speedrunBytes, { status: 200 })
    }) as typeof fetch),
    /does not match module ID/i,
  )
})

test('activityManager updates an existing local module in place instead of creating duplicates when importing a newer edition', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-inplace-update-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = JSON.parse(readFileSync('examples/cooking/cooking.heymod', 'utf8')) as Record<string, unknown>
  const v1Path = join(dir, 'v1.heymod')
  const v2Path = join(dir, 'v2.heymod')
  writeFileSync(v1Path, JSON.stringify({ ...base, edition: '1.0.0' }), 'utf8')
  writeFileSync(v2Path, JSON.stringify({ ...base, edition: '1.1.0' }), 'utf8')

  const store = openSceneStore(':memory:')
  t.after(() => store.close())
  const library = openModuleLibrary(store)
  const queue = [v1Path, v2Path]
  const mgr = activityManager(library, () => {}, {
    choose: async () => queue.shift(),
    confirmAssets: async () => false,
  })

  await mgr.act({ type: 'import' })
  const firstReview = mgr.view().review!
  assert.equal(firstReview.operation, 'install')
  await mgr.act({ type: 'install', reviewId: firstReview.reviewId })
  assert.equal(mgr.view().installed.length, 1)
  assert.equal(mgr.view().installed[0].edition, '1.0.0')

  await mgr.act({ type: 'import' })
  const updateReview = mgr.view().review!
  assert.equal(updateReview.operation, 'update')
  assert.equal(updateReview.installationId, mgr.view().installed[0].installationId)
  await mgr.act({ type: 'install', reviewId: updateReview.reviewId })
  assert.equal(mgr.view().installed.length, 1)
  assert.equal(mgr.view().installed[0].edition, '1.1.0')
  assert.equal(mgr.view().installed[0].previousEdition, '1.0.0')

  // Direct file import (library.import -> reviewFile) also updates in place without duplicating.
  const v3Bytes = Buffer.from(JSON.stringify({ ...base, edition: '1.2.0' }), 'utf8')
  assert.equal(mgr.reviewFile(v3Bytes), true)
  const fileReview = mgr.view().review!
  assert.equal(fileReview.operation, 'update')
  assert.equal(fileReview.installationId, mgr.view().installed[0].installationId)
  await mgr.act({ type: 'install', reviewId: fileReview.reviewId })
  assert.equal(mgr.view().installed.length, 1)
  assert.equal(mgr.view().installed[0].edition, '1.2.0')
  assert.equal(mgr.view().installed[0].previousEdition, '1.1.0')
})

test('failed connector write atomically rolls back manifest update and rollback review displays previous connector', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-atomic-conn-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = JSON.parse(readFileSync('examples/cooking/cooking.heymod', 'utf8')) as Record<string, unknown>
  const v1 = Buffer.from(JSON.stringify({ ...base, edition: '1.0.0' }), 'utf8')
  const v2 = Buffer.from(JSON.stringify({ ...base, edition: '1.1.0' }), 'utf8')
  const v3 = Buffer.from(JSON.stringify({ ...base, edition: '1.2.0' }), 'utf8')

  const store = openSceneStore(':memory:')
  t.after(() => store.close())
  const library = openModuleLibrary(store)
  const { connectorStore, connectorSha256 } = await import('../connectors/store.ts')
  const cStore = connectorStore(join(dir, 'profile'))
  let failSave = false
  const mgr = activityManager(library, () => {}, undefined, {
    local: {} as never,
    localOnly: () => true,
    voice: () => undefined,
    character: () => ({ id: 'c', name: 'Nova', role: 'Friend', opening: '', personality: '' }),
    playback: () => {},
    connectorFor: (id, qid) => cStore.resolve(id, qid),
    saveConnector: (id, staged, preserve) => {
      if (failSave) throw Error('Simulated disk error')
      cStore.save(id, staged, preserve)
    },
    clearConnector: (id, preserve) => cStore.clearCurrent(id, preserve),
    peekPreviousConnector: (id) => cStore.peekPrevious(id),
    rollbackConnector: (id) => cStore.rollback(id),
    removeConnector: (id) => cStore.remove(id),
    setOriginRepo: (id, slug) => cStore.setOriginRepo(id, slug),
    getOriginRepo: (id) => cStore.getOriginRepo(id),
    removeOriginRepo: (id) => cStore.removeOriginRepo(id),
  })

  const connV1 = { bytes: Buffer.from('// v1\n'), name: 'cooking-connector.cjs', sha256: connectorSha256(Buffer.from('// v1\n')), source: 'owner/cooking@v1.0.0' }
  const connV2 = { bytes: Buffer.from('// v2\n'), name: 'cooking-connector.cjs', sha256: connectorSha256(Buffer.from('// v2\n')), source: 'owner/cooking@v1.1.0' }
  const connV3 = { bytes: Buffer.from('// v3\n'), name: 'cooking-connector.cjs', sha256: connectorSha256(Buffer.from('// v3\n')), source: 'owner/cooking@v1.2.0' }

  // Install v1 with connV1
  mgr.preview(v1, undefined, connV1, 'owner/cooking')
  assert.equal(mgr.view().review?.connector?.sha256, connV1.sha256)
  await mgr.act({ type: 'install', reviewId: mgr.view().review!.reviewId })
  const instId = mgr.view().installed[0].installationId
  assert.equal(mgr.view().installed[0].connector?.sha256, connV1.sha256)

  // Simulate failing connector write on v2 update -> manifest rolls back atomically to v1 + connV1!
  failSave = true
  mgr.preview(v2, instId, connV2, 'owner/cooking')
  await mgr.act({ type: 'install', reviewId: mgr.view().review!.reviewId })
  assert.equal(mgr.view().installed[0].edition, '1.0.0')
  assert.equal(mgr.view().installed[0].connector?.sha256, connV1.sha256)

  // Succeed v3 update, then open rollback review -> must accurately show connV1 before restoring!
  failSave = false
  mgr.preview(v3, instId, connV3, 'owner/cooking')
  await mgr.act({ type: 'install', reviewId: mgr.view().review!.reviewId })
  assert.equal(mgr.view().installed[0].edition, '1.2.0')
  assert.equal(mgr.view().installed[0].connector?.sha256, connV3.sha256)

  await mgr.act({ type: 'rollback', installationId: instId })
  assert.equal(mgr.view().review?.operation, 'rollback')
  assert.equal(mgr.view().review?.connector?.sha256, connV1.sha256)
  await mgr.act({ type: 'install', reviewId: mgr.view().review!.reviewId })
  assert.equal(mgr.view().installed[0].edition, '1.0.0')
  assert.equal(mgr.view().installed[0].connector?.sha256, connV1.sha256)
})

test('interrupted staging, missing staged commit, missing rollback backup, and conflicting GitHub repos stay atomic and accurate', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-atomic-edge-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = JSON.parse(readFileSync('examples/cooking/cooking.heymod', 'utf8')) as Record<string, unknown>
  const v1 = Buffer.from(JSON.stringify({ ...base, edition: '1.0.0' }), 'utf8')
  const v2 = Buffer.from(JSON.stringify({ ...base, edition: '1.1.0' }), 'utf8')
  const v3 = Buffer.from(JSON.stringify({ ...base, edition: '1.2.0' }), 'utf8')

  const store = openSceneStore(':memory:')
  t.after(() => store.close())
  const library = openModuleLibrary(store)
  const { connectorStore, connectorSha256 } = await import('../connectors/store.ts')
  const profileDir = join(dir, 'profile')
  const cStore = connectorStore(profileDir)
  let failStageOnce = false
  let wipeStagedBeforeCommit = false
  const mgr = activityManager(library, () => {}, undefined, {
    local: {} as never,
    localOnly: () => true,
    voice: () => undefined,
    character: () => ({ id: 'c', name: 'Nova', role: 'Friend', opening: '', personality: '' }),
    playback: () => {},
    connectorFor: (id, qid) => cStore.resolve(id, qid),
    stageConnector: (id, staged) => {
      if (failStageOnce) {
        failStageOnce = false
        throw Error('Transient disk full')
      }
      cStore.stageSave(id, staged)
    },
    commitConnector: (id, preserve) => {
      if (wipeStagedBeforeCommit) {
        wipeStagedBeforeCommit = false
        rmSync(join(profileDir, 'connectors', id, 'staged'), { recursive: true, force: true })
      }
      cStore.commitStaged(id, preserve)
    },
    abortConnector: (id) => cStore.abortStaged(id),
    saveConnector: (id, staged, preserve) => cStore.save(id, staged, preserve),
    clearConnector: (id, preserve) => cStore.clearCurrent(id, preserve),
    peekPreviousConnector: (id) => cStore.peekPrevious(id),
    rollbackConnector: (id) => cStore.rollback(id),
    removeConnector: (id) => cStore.remove(id),
    setOriginRepo: (id, slug) => cStore.setOriginRepo(id, slug),
    getOriginRepo: (id) => cStore.getOriginRepo(id),
    removeOriginRepo: (id) => cStore.removeOriginRepo(id),
  })

  const connV1 = { bytes: Buffer.from('// v1\n'), name: 'cooking-connector.cjs', sha256: connectorSha256(Buffer.from('// v1\n')), source: 'owner-a/cooking@v1.0.0' }
  const connV2 = { bytes: Buffer.from('// v2\n'), name: 'cooking-connector.cjs', sha256: connectorSha256(Buffer.from('// v2\n')), source: 'owner-a/cooking@v1.1.0' }
  const connV3 = { bytes: Buffer.from('// v3\n'), name: 'cooking-connector.cjs', sha256: connectorSha256(Buffer.from('// v3\n')), source: 'owner-a/cooking@v1.2.0' }

  // 1. Failed staging keeps pending connector + review intact; retrying installs both manifest & connector.
  failStageOnce = true
  mgr.preview(v1, undefined, connV1, 'owner-a/cooking')
  const reviewId = mgr.view().review!.reviewId
  await mgr.act({ type: 'install', reviewId })
  assert.equal(mgr.view().installed.length, 0)
  assert.equal(mgr.view().review?.connector?.sha256, connV1.sha256)
  await mgr.act({ type: 'install', reviewId })
  assert.equal(mgr.view().installed.length, 1)
  const instId = mgr.view().installed[0].installationId
  assert.equal(mgr.view().installed[0].edition, '1.0.0')
  assert.equal(mgr.view().installed[0].connector?.sha256, connV1.sha256)

  // Update cleanly to 1.1.0 + connV2.
  mgr.preview(v2, instId, connV2, 'owner-a/cooking')
  await mgr.act({ type: 'install', reviewId: mgr.view().review!.reviewId })
  assert.equal(mgr.view().installed[0].edition, '1.1.0')
  assert.equal(mgr.view().installed[0].connector?.sha256, connV2.sha256)

  // 2. Interrupted 2nd update (staged file vanishes before commit) preserves (1.1.0, connV2).
  wipeStagedBeforeCommit = true
  mgr.preview(v3, instId, connV3, 'owner-a/cooking')
  await mgr.act({ type: 'install', reviewId: mgr.view().review!.reviewId })
  assert.equal(mgr.view().installed[0].edition, '1.1.0')
  assert.equal(mgr.view().installed[0].connector?.sha256, connV2.sha256)

  // 3. Corrupt/missing rollback backup refuses rollback and preserves (1.1.0, connV2).
  rmSync(join(profileDir, 'connectors', instId, 'previous'), { recursive: true, force: true })
  await mgr.act({ type: 'rollback', installationId: instId })
  assert.equal(mgr.view().review, undefined)
  assert.match(mgr.view().notice ?? '', /previous connector/i)
  assert.equal(mgr.view().installed[0].edition, '1.1.0')
  assert.equal(mgr.view().installed[0].connector?.sha256, connV2.sha256)

  // 4. Conflicting GitHub repo surfaces verbatim owner/repo notice instead of scrubbing slashes.
  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  globalThis.fetch = (async (url: string | URL) => {
    const href = String(url)
    if (href === 'https://api.github.com/repos/owner-b/cooking/releases/latest') {
      return new Response(JSON.stringify({
        tag_name: 'v1.2.0',
        assets: [
          {
            name: 'cooking.heymod',
            browser_download_url: 'https://github.com/owner-b/cooking/releases/download/v1.2.0/cooking.heymod',
            size: v3.length,
          },
        ],
      }), { status: 200 })
    }
    if (href.endsWith('/cooking.heymod')) return new Response(v3, { status: 200 })
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  await mgr.act({ type: 'installGithub', repo: 'owner-b/cooking' })
  assert.match(mgr.view().notice ?? '', /Already installed from owner-a\/cooking/)
  assert.match(mgr.view().notice ?? '', /owner-b\/cooking/)
  assert.equal(mgr.view().review, undefined)

  // 5. checkUpdate checks the recorded originRepo: reports up-to-date on same edition and stages review on newer edition.
  assert.equal(mgr.view().installed[0].originRepo, 'owner-a/cooking')
  let remoteEdition = '1.1.0'
  globalThis.fetch = (async (url: string | URL) => {
    const href = String(url)
    const body = remoteEdition === '1.2.0' ? v3 : v2
    if (href === 'https://api.github.com/repos/owner-a/cooking/releases/latest') {
      return new Response(JSON.stringify({
        tag_name: 'v' + remoteEdition,
        assets: [
          {
            name: 'cooking.heymod',
            browser_download_url: `https://github.com/owner-a/cooking/releases/download/v${remoteEdition}/cooking.heymod`,
            size: body.length,
          },
        ],
      }), { status: 200 })
    }
    if (href.endsWith('/cooking.heymod')) return new Response(body, { status: 200 })
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  await mgr.act({ type: 'checkUpdate', installationId: instId })
  assert.match(mgr.view().notice ?? '', /Already up to date/)
  assert.equal(mgr.view().review, undefined)

  remoteEdition = '1.2.0'
  await mgr.act({ type: 'checkUpdate', installationId: instId })
  assert.equal(mgr.view().review?.operation, 'update')
  assert.equal(mgr.view().review?.edition, '1.2.0')
  assert.equal(mgr.view().review?.installationId, instId)
})

test('GitHub rate limit (403/429) never falls back to raw main or strips an installed connector', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-ratelimit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = JSON.parse(readFileSync('examples/cooking/cooking.heymod', 'utf8')) as Record<string, unknown>
  const makeConnectorDoc = (edition: string) => Buffer.from(JSON.stringify({
    ...base,
    publisherId: 'demo',
    moduleId: 'timer',
    edition,
    recipe: {
      ...(base.recipe as Record<string, unknown>),
      reader: {
        kind: 'facts',
        version: 1,
        inputs: ['sample', 'connector'],
        fields: { phase: { type: 'choice', values: ['prep', 'done'] } },
      },
      rules: [{
        id: 'done',
        all: [{ field: 'phase', op: 'eq', value: 'done' }],
        frequency: 'oncePerRun',
        ttlMs: 5000,
        sampleLine: 'Done!',
      }],
    },
    examples: [{ name: 'Done', steps: [{ atMs: 0, facts: { phase: 'done' }, expect: ['done'] }] }],
  }), 'utf8')
  const v1 = makeConnectorDoc('1.0.0')
  const v2Draft = makeConnectorDoc('1.2.0')
  const connV1Bytes = Buffer.from('// timer v1\n')

  const store = openSceneStore(':memory:')
  t.after(() => store.close())
  const library = openModuleLibrary(store)
  const { connectorStore, connectorSha256 } = await import('../connectors/store.ts')
  const cStore = connectorStore(join(dir, 'profile'))
  const mgr = activityManager(library, () => {}, undefined, {
    local: {} as never,
    localOnly: () => true,
    voice: () => undefined,
    character: () => ({ id: 'c', name: 'Nova', role: 'Friend', opening: '', personality: '' }),
    playback: () => {},
    connectorFor: (id, qid, digest) => cStore.resolve(id, qid, digest),
    stageConnector: (id, staged) => cStore.stageSave(id, staged),
    stageClearConnector: (id, opts) => cStore.stageClear(id, opts),
    commitConnector: (id, preserve) => { cStore.commitStaged(id, preserve) },
    abortConnector: (id) => cStore.abortStaged(id),
    saveConnector: (id, staged, preserve) => cStore.save(id, staged, preserve),
    clearConnector: (id, preserve, digest) => cStore.clearCurrent(id, preserve, digest),
    peekPreviousConnector: (id, prevDigest, needs) => cStore.peekPrevious(id, prevDigest, needs),
    rollbackConnector: (id, prevDigest, needs) => cStore.rollback(id, prevDigest, needs),
    removeConnector: (id) => cStore.remove(id),
    setOriginRepo: (id, slug) => cStore.setOriginRepo(id, slug),
    getOriginRepo: (id) => cStore.getOriginRepo(id),
    removeOriginRepo: (id) => cStore.removeOriginRepo(id),
  })

  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  let rateLimited = false
  let touchedRawMain = false
  globalThis.fetch = (async (url: string | URL) => {
    const href = String(url)
    if (href.startsWith('https://raw.githubusercontent.com/')) {
      touchedRawMain = true
      return new Response(v2Draft, { status: 200 })
    }
    if (href === 'https://api.github.com/repos/demo/heysimp-timer/releases/latest') {
      if (rateLimited) return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), { status: 403 })
      return new Response(JSON.stringify({
        tag_name: 'v1.0.0',
        assets: [
          { name: 'timer.heymod', browser_download_url: 'https://github.com/demo/heysimp-timer/releases/download/v1.0.0/timer.heymod', size: v1.length },
          { name: 'timer-connector.cjs', browser_download_url: 'https://github.com/demo/heysimp-timer/releases/download/v1.0.0/timer-connector.cjs', size: connV1Bytes.length },
        ],
      }), { status: 200 })
    }
    if (href.endsWith('/timer.heymod')) return new Response(v1, { status: 200 })
    if (href.endsWith('/timer-connector.cjs')) return new Response(connV1Bytes, { status: 200 })
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  await mgr.act({ type: 'installGithub', repo: 'demo/heysimp-timer' })
  await mgr.act({ type: 'install', reviewId: mgr.view().review!.reviewId })
  const instId = mgr.view().installed[0].installationId
  assert.equal(mgr.view().installed[0].connector?.sha256, connectorSha256(connV1Bytes))

  rateLimited = true
  await mgr.act({ type: 'checkUpdate', installationId: instId })
  assert.equal(touchedRawMain, false)
  assert.equal(mgr.view().review, undefined)
  assert.match(mgr.view().notice ?? '', /rate limit/i)
  assert.equal(mgr.view().installed[0].edition, '1.0.0')
  assert.equal(mgr.view().installed[0].connector?.sha256, connectorSha256(connV1Bytes))
})

test('publisher ID migration updates in place across restarts and rolls back cleanly without duplicates', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-pub-migrate-'))
  let s: { mgr: ReturnType<typeof activityManager>; close(): void } | undefined
  t.after(() => {
    s?.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const dbPath = join(dir, 'profile.sqlite')
  const profileDir = join(dir, 'profile')
  const base = JSON.parse(readFileSync('examples/cooking/cooking.heymod', 'utf8')) as Record<string, unknown>
  const v1 = Buffer.from(JSON.stringify({ ...base, publisherId: 'example.kitchen', moduleId: 'cooking', edition: '1.0.1' }), 'utf8')
  const v2 = Buffer.from(JSON.stringify({ ...base, publisherId: 'heysimp.official', moduleId: 'cooking', edition: '2.0.0' }), 'utf8')
  const { connectorStore } = await import('../connectors/store.ts')

  const openMgr = () => {
    const store = openSceneStore(dbPath)
    const library = openModuleLibrary(store)
    const cStore = connectorStore(profileDir)
    cStore.reconcile(library.state().installed)
    const mgr = activityManager(library, () => {}, undefined, {
      local: {} as never,
      localOnly: () => true,
      voice: () => undefined,
      character: () => ({ id: 'c', name: 'Nova', role: 'Friend', opening: '', personality: '' }),
      playback: () => {},
      connectorFor: (id, qid, digest) => cStore.resolve(id, qid, digest),
      stageConnector: (id, staged) => cStore.stageSave(id, staged),
      stageClearConnector: (id, opts) => cStore.stageClear(id, opts),
      commitConnector: (id, preserve) => { cStore.commitStaged(id, preserve) },
      abortConnector: (id) => cStore.abortStaged(id),
      saveConnector: (id, staged, preserve) => cStore.save(id, staged, preserve),
      clearConnector: (id, preserve, digest) => cStore.clearCurrent(id, preserve, digest),
      peekPreviousConnector: (id, prevDigest, needs) => cStore.peekPrevious(id, prevDigest, needs),
      rollbackConnector: (id, prevDigest, needs) => cStore.rollback(id, prevDigest, needs),
      removeConnector: (id) => cStore.remove(id),
      setOriginRepo: (id, slug) => cStore.setOriginRepo(id, slug),
      getOriginRepo: (id) => cStore.getOriginRepo(id),
      removeOriginRepo: (id) => cStore.removeOriginRepo(id),
      replacesFor: (qid) => qid === 'heysimp.official.cooking' ? ['example.kitchen.cooking'] : undefined,
    })
    return { mgr, close: () => { mgr.close(); store.close() } }
  }

  s = openMgr()
  s.mgr.preview(v1, undefined, undefined, 'anthonyvicenti/heysimp-cooking')
  await s.mgr.act({ type: 'install', reviewId: s.mgr.view().review!.reviewId })
  const instId = s.mgr.view().installed[0].installationId
  assert.equal(s.mgr.view().installed[0].qualifiedId, 'example.kitchen.cooking')

  // Simulate restart and update via reviewFile (or starter/GitHub migration).
  s.close()
  s = openMgr()
  assert.equal(s.mgr.reviewFile(v2), true)
  assert.equal(s.mgr.view().review?.operation, 'update')
  assert.equal(s.mgr.view().review?.installationId, instId)
  await s.mgr.act({ type: 'install', reviewId: s.mgr.view().review!.reviewId })
  assert.equal(s.mgr.view().installed.length, 1)
  assert.equal(s.mgr.view().installed[0].qualifiedId, 'heysimp.official.cooking')
  assert.equal(s.mgr.view().installed[0].edition, '2.0.0')

  // Restart again: still exactly one copy, and rollback cleanly restores legacy qualifiedId across restart.
  s.close()
  s = openMgr()
  assert.equal(s.mgr.view().installed.length, 1)
  assert.equal(s.mgr.view().installed[0].qualifiedId, 'heysimp.official.cooking')
  await s.mgr.act({ type: 'rollback', installationId: instId })
  await s.mgr.act({ type: 'install', reviewId: s.mgr.view().review!.reviewId })
  s.close()
  s = openMgr()
  assert.equal(s.mgr.view().installed.length, 1)
  assert.equal(s.mgr.view().installed[0].qualifiedId, 'example.kitchen.cooking')
  assert.equal(s.mgr.view().installed[0].edition, '1.0.1')
})

test('fetchGithubModule rejects redirects off the GitHub allowlist while following allowed CDN redirects', async () => {
  const heymodBytes = Buffer.from('{"format":"heysimp.module","version":2}', 'utf8')

  // Redirect to evil host MUST fail closed.
  await assert.rejects(
    () => fetchGithubModule('owner/mod', (async (url: string | URL) => {
      const href = String(url)
      if (href.endsWith('/releases/latest')) {
        return new Response(JSON.stringify({
          tag_name: 'v1.0.0',
          assets: [{ name: 'mod.heymod', browser_download_url: 'https://github.com/owner/mod/releases/download/v1.0.0/mod.heymod', size: heymodBytes.length }],
        }), { status: 200 })
      }
      if (href.startsWith('https://github.com/')) {
        return new Response(null, { status: 302, headers: { location: 'https://evil.example/mod.heymod' } })
      }
      return new Response('should never fetch evil host', { status: 500 })
    }) as typeof fetch),
    /Blocked redirect to an unverified host/i,
  )

  // Redirect to objects.githubusercontent.com MUST succeed.
  const ok = await fetchGithubModule('owner/mod', (async (url: string | URL) => {
    const href = String(url)
    if (href.endsWith('/releases/latest')) {
      return new Response(JSON.stringify({
        tag_name: 'v1.0.0',
        assets: [{ name: 'mod.heymod', browser_download_url: 'https://github.com/owner/mod/releases/download/v1.0.0/mod.heymod', size: heymodBytes.length }],
      }), { status: 200 })
    }
    if (href.startsWith('https://github.com/')) {
      return new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/release/mod.heymod' } })
    }
    if (href === 'https://objects.githubusercontent.com/release/mod.heymod') {
      return new Response(heymodBytes, { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch)
  assert.deepEqual(Buffer.from(ok.bytes), heymodBytes)
})

test('failed mid-review preview preserves open connector review, older re-import blocks duplicate, and reloadDev verifies module identity', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-review-edge-'))
  const store = openSceneStore(join(dir, 'profile.sqlite'))
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const library = openModuleLibrary(store)
  const { connectorStore, connectorSha256 } = await import('../connectors/store.ts')
  const { mkdirSync } = await import('node:fs')
  const cStore = connectorStore(join(dir, 'profile'))
  const mgr = activityManager(library, () => {}, undefined, {
    local: {} as never,
    localOnly: () => true,
    voice: () => undefined,
    character: () => ({ id: 'c', name: 'Nova', role: 'Friend', opening: '', personality: '' }),
    playback: () => {},
    connectorFor: (id, qid, digest, sha) => cStore.resolve(id, qid, digest, sha),
    stageConnector: (id, staged) => cStore.stageSave(id, staged),
    stageClearConnector: (id, opts) => cStore.stageClear(id, opts),
    commitConnector: (id, preserve) => { cStore.commitStaged(id, preserve) },
    abortConnector: (id) => cStore.abortStaged(id),
    saveConnector: (id, staged, preserve) => cStore.save(id, staged, preserve),
    clearConnector: (id, preserve, digest) => cStore.clearCurrent(id, preserve, digest),
    peekPreviousConnector: (id, prevDigest, needs, prevSha) => cStore.peekPrevious(id, prevDigest, needs, prevSha),
    rollbackConnector: (id, prevDigest, needs, prevSha) => cStore.rollback(id, prevDigest, needs, prevSha),
    removeConnector: (id) => cStore.remove(id),
    setOriginRepo: (id, slug) => cStore.setOriginRepo(id, slug),
    getOriginRepo: (id) => cStore.getOriginRepo(id),
    removeOriginRepo: (id) => cStore.removeOriginRepo(id),
  })

  const base = JSON.parse(readFileSync('examples/cooking/cooking.heymod', 'utf8')) as Record<string, unknown>
  const devDir = join(dir, 'cooking-dev')
  mkdirSync(join(devDir, 'dist'), { recursive: true })
  const v1 = Buffer.from(JSON.stringify({ ...base, edition: '1.0.0' }), 'utf8')
  const v2 = Buffer.from(JSON.stringify({ ...base, edition: '1.1.0' }), 'utf8')
  const connV1Bytes = Buffer.from('// cooking v1\n')
  const connV1 = { bytes: connV1Bytes, name: 'cooking-connector.cjs', sha256: connectorSha256(connV1Bytes), source: devDir, devSourceDir: devDir }

  // 1. Open review with connV1; a failing second preview MUST NOT strip connV1 from the open review!
  mgr.preview(v1, undefined, connV1)
  const openReviewId = mgr.view().review!.reviewId
  assert.equal(mgr.view().review?.connector?.sha256, connV1.sha256)
  mgr.preview(Buffer.from('{"invalid":true}'))
  assert.equal(mgr.view().review?.reviewId, openReviewId)
  assert.equal(mgr.view().review?.connector?.sha256, connV1.sha256)

  // Install v1 + connV1, then update to v2 (retaining v1 as previous).
  await mgr.act({ type: 'install', reviewId: openReviewId })
  const instId = mgr.view().installed[0].installationId
  assert.equal(mgr.view().installed[0].connector?.sha256, connV1.sha256)
  mgr.preview(v2, instId, connV1)
  await mgr.act({ type: 'install', reviewId: mgr.view().review!.reviewId })
  assert.equal(mgr.view().installed[0].edition, '1.1.0')
  assert.equal(mgr.view().installed[0].previousEdition, '1.0.0')

  // 2. Re-importing older edition (1.0.0) fails cleanly with zero duplicate, and Roll back still works!
  mgr.reviewFile(v1)
  assert.equal(mgr.view().review, undefined)
  assert.equal(mgr.view().installed.length, 1)
  await mgr.act({ type: 'rollback', installationId: instId })
  assert.equal(mgr.view().review?.operation, 'rollback')
  await mgr.act({ type: 'install', reviewId: mgr.view().review!.reviewId })
  assert.equal(mgr.view().installed.length, 1)
  assert.equal(mgr.view().installed[0].edition, '1.0.0')

  // 3. reloadDev rejects a folder belonging to a different module ID!
  writeFileSync(join(devDir, 'module.json'), JSON.stringify({ ...base, moduleId: 'other-mod', edition: '1.0.0' }), 'utf8')
  writeFileSync(join(devDir, 'dist', 'other-mod-connector.cjs'), '// wrong module\n', 'utf8')
  await mgr.act({ type: 'reloadDev', installationId: instId })
  assert.match(mgr.view().notice ?? '', /declares .*other-mod/i)
  assert.equal(mgr.view().installed[0].connector?.sha256, connV1.sha256)
})

test('startup backfills SQLite connector SHA-256 pin for legacy installs so subsequent disk+meta tampering fails closed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-pin-backfill-'))
  const hostProfileDir = join(dir, 'host-profile')
  const hostDbPath = join(hostProfileDir, 'scenes.sqlite')
  const { DatabaseSync } = await import('node:sqlite')
  const { connectorStore, connectorSha256 } = await import('../connectors/store.ts')
  const { createHeadlessDesktop } = await import('../desktop/index.ts')
  const { createHost } = await import('./index.ts')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(hostProfileDir, { recursive: true })
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // 1. Install a module + connector, then delete its module_connectors row to simulate a pre-0.5.27 legacy install.
  const base = JSON.parse(readFileSync('examples/cooking/cooking.heymod', 'utf8')) as Record<string, unknown>
  const v1 = Buffer.from(JSON.stringify({ ...base, edition: '1.0.0' }), 'utf8')
  const legitBytes = Buffer.from('// legit legacy connector\n')
  const legitSha = connectorSha256(legitBytes)
  const sA = openSceneStore(hostDbPath)
  const lA = openModuleLibrary(sA)
  const rA = lA.preview(v1)
  const idA = lA.confirm(rA.reviewId)
  const digA = lA.state().installed[0].digest
  sA.close()
  const cA = connectorStore(hostProfileDir)
  const savedA = cA.save(idA, { bytes: legitBytes, name: 'cooking-connector.cjs', sha256: legitSha, source: 'owner/cooking@v1', manifestDigest: digA })
  const wipe = new DatabaseSync(hostDbPath)
  wipe.exec('DELETE FROM module_connectors')
  wipe.close()

  // 2. Open the real host on this legacy profile -> startup MUST backfill module_connectors with legitSha!
  const hostShell = createHeadlessDesktop({ profileDir: hostProfileDir, open: createHost({}) })
  try {
    const view1 = hostShell.view()
    const mod1 = view1.modules?.installed.find((m) => m.installationId === idA)
    assert.equal(mod1?.connector?.sha256, legitSha)
  } finally {
    await hostShell.close()
  }

  // 3. Now tamper with BOTH connector.cjs AND meta.json on disk -> reopened host MUST reject it via SQLite pin!
  const evilBytes = Buffer.from('// tampered connector\n')
  const evilSha = connectorSha256(evilBytes)
  writeFileSync(savedA.path, evilBytes)
  const metaPath = join(hostProfileDir, 'connectors', idA, 'meta.json')
  const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>
  meta.sha256 = evilSha
  meta.size = evilBytes.length
  writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8')

  const hostShell2 = createHeadlessDesktop({ profileDir: hostProfileDir, open: createHost({}) })
  try {
    const view2 = hostShell2.view()
    const mod2 = view2.modules?.installed.find((m) => m.installationId === idA)
    assert.equal(mod2?.connector, undefined)
  } finally {
    await hostShell2.close()
  }
})
