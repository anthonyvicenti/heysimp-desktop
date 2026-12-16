import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { createModuleRun, replayModule as hostReplay } from '../activities/module.ts'
import type { Candidate } from '../contracts/modules.ts'
import { compileModule } from '../packs/module.ts'
import { safeConnectorEnv, startConnector } from './host.ts'
import { connectorSha256, connectorStore, readLocalModuleFolder } from './store.ts'

test('startConnector runs a stdio Connector Protocol v1 process and delivers sanitized Candidates', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-conn-host-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const script = join(dir, 'mock-connector.mjs')
  writeFileSync(script, `
    import { createInterface } from 'node:readline'
    const emit = (o) => process.stdout.write(JSON.stringify({ protocol: 1, ...o }) + '\\n')
    emit({ type: 'ready', name: 'Mock Sensor', version: '2.0.0' })
    const rl = createInterface({ input: process.stdin })
    rl.on('line', (line) => {
      const msg = JSON.parse(line)
      if (msg.type === 'start') {
        emit({ type: 'status', message: 'Connected to mock game.' })
        emit({
          type: 'frame',
          atMs: 5000,
          facts: { phase: 'recruit', turn: 3, gold: 5 },
          rows: { warband: ['Alleycat 1/1'] },
          extraContext: 'Hero: Shudderwock.',
          notes: ['Alleycat: Summon a 1/1 Cat.'],
        })
      } else if (msg.type === 'stop') {
        process.exit(0)
      }
    })
  `, 'utf8')

  const frames: { candidate: Candidate; extraContext?: string; notes?: string[] }[] = []
  const statuses: (string | undefined)[] = []
  let readyName = ''

  const gotFrame = new Promise<void>((resolveFrame, rejectFrame) => {
    const timer = setTimeout(() => rejectFrame(new Error('Timed out waiting for connector frame')), 5000)
    const handle = startConnector({
      scriptPath: script,
      runId: 'run-conn',
      sourceId: 'connector-1',
      generation: 1,
      allowed: () => true,
      onReady: (info) => { readyName = info.name },
      status: (msg) => statuses.push(msg),
      deliver: (candidate, meta) => {
        frames.push({ candidate, ...meta })
        clearTimeout(timer)
        resolveFrame()
      },
    })
    t.after(() => handle.stop())
  })

  await gotFrame
  assert.equal(readyName, 'Mock Sensor')
  assert.ok(statuses.includes('Connected to mock game.'))
  assert.equal(frames.length, 1)
  assert.equal(frames[0].candidate.facts.turn, 3)
  assert.equal(frames[0].candidate.facts.gold, 5)
  assert.deepEqual(frames[0].candidate.rows?.warband, ['Alleycat 1/1'])
  assert.equal(frames[0].extraContext, 'Hero: Shudderwock.')
  assert.deepEqual(frames[0].notes, ['Alleycat: Summon a 1/1 Cat.'])
})

test('startConnector integrates end-to-end with standalone heysimp-battlegrounds connector when present', async (t) => {
  const connectorPath = resolve('..', '..', 'heysimp-battlegrounds', 'dist', 'battlegrounds-connector.cjs')
  if (!existsSync(connectorPath)) return

  const dir = mkdtempSync(join(tmpdir(), 'hs-bg-ext-conn-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const logsDir = join(dir, 'Logs')
  const sessionDir = join(logsDir, 'Hearthstone_2026_12_14_00_10_00')
  mkdirSync(sessionDir, { recursive: true })
  writeFileSync(join(sessionDir, 'Power.log'), [
    'D 18:40:00.001 GameState.DebugPrintPower() - CREATE_GAME',
    'D 18:40:00.002 GameState.DebugPrintPower() -     GameEntity EntityID=1',
    'D 18:40:00.003 GameState.DebugPrintPower() -         tag=GAME_TYPE value=23',
    'D 18:40:00.004 GameState.DebugPrintPower() -         tag=TURN value=3',
    'D 18:40:00.005 GameState.DebugPrintPower() -         tag=BOARD_VISUAL_STATE value=1',
    'D 18:40:00.006 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=144115198130930503 lo=12345]',
    'D 18:40:00.007 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=60',
    'D 18:40:00.008 GameState.DebugPrintPower() -         tag=RESOURCES value=4',
    'D 18:40:00.009 GameState.DebugPrintPower() -         tag=PLAYER_TECH_LEVEL value=1',
    'D 18:40:00.010 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=Shudderwock id=60 zone=PLAY zonePos=0 cardId=TB_BaconShop_HERO_23 player=1] CardID=TB_BaconShop_HERO_23',
    'D 18:40:00.011 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
    'D 18:40:00.012 GameState.DebugPrintPower() -     tag=HEALTH value=30',
    '',
  ].join('\n'), 'utf8')

  const delivered: Candidate[] = []
  const gotFrame = new Promise<void>((resolveFrame, rejectFrame) => {
    const timer = setTimeout(() => rejectFrame(new Error('Timed out waiting for Battlegrounds connector')), 5000)
    const handle = startConnector({
      scriptPath: connectorPath,
      runId: 'run-bg',
      sourceId: 'powerlog',
      generation: 1,
      config: { logsDir, configPath: join(dir, 'log.config'), clientConfigPath: join(dir, 'client.config'), pollMs: 25, debounceMs: 25 },
      allowed: () => true,
      status: () => {},
      deliver: (candidate) => {
        delivered.push(candidate)
        clearTimeout(timer)
        resolveFrame()
      },
    })
    t.after(() => handle.stop())
  })

  await gotFrame
  assert.equal(delivered[0]?.facts.turn, 2)
  assert.equal(delivered[0]?.facts.gold, 4)
})

test('readLocalModuleFolder and connectorStore load, save, resolve, and remove third-party module connectors', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-local-folder-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repoDir = join(dir, 'heysimp-league')
  const profileDir = join(dir, 'profile')
  mkdirSync(join(repoDir, 'dist'), { recursive: true })
  writeFileSync(join(repoDir, 'module.json'), JSON.stringify({
    format: 'heysimp.module',
    version: 2,
    publisherId: 'community.dev',
    moduleId: 'league',
    edition: '1.0.0',
  }), 'utf8')
  writeFileSync(join(repoDir, 'dist', 'league-connector.cjs'), 'console.log("ok")\n', 'utf8')

  const loaded = readLocalModuleFolder(repoDir)
  assert.ok(loaded.heymodBytes.byteLength > 20)
  assert.equal(loaded.connector?.name, 'league-connector.cjs')

  const store = connectorStore(profileDir)
  const saved = store.save('inst-league-1', loaded.connector!)
  assert.equal(saved.label, 'league-connector.cjs')
  assert.equal(saved.sha256, connectorSha256(loaded.connector!.bytes))
  assert.equal(saved.devSourceDir, repoDir)
  assert.equal(store.resolve('inst-league-1', 'community.dev.league')?.path, saved.path)

  // Tampering with the saved connector on disk must fail closed on resolve().
  writeFileSync(saved.path, 'console.log("tampered")\n', 'utf8')
  assert.equal(store.resolve('inst-league-1', 'community.dev.league'), undefined)

  store.remove('inst-league-1')
  assert.equal(store.resolve('inst-league-1', 'community.dev.league'), undefined)
})

test('startConnector scrubs secret env vars and normalizes Date.now() frames onto host performance.now() for createModuleRun', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-conn-e2e-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevSecret = process.env.HEYSIMP_TEST_SECRET_TOKEN
  process.env.HEYSIMP_TEST_SECRET_TOKEN = 'top-secret-never-leak'
  t.after(() => {
    if (prevSecret === undefined) delete process.env.HEYSIMP_TEST_SECRET_TOKEN
    else process.env.HEYSIMP_TEST_SECRET_TOKEN = prevSecret
  })

  const scrubbed = safeConnectorEnv(process.env)
  assert.equal(scrubbed.HEYSIMP_TEST_SECRET_TOKEN, undefined)
  assert.equal(scrubbed.ELECTRON_RUN_AS_NODE, '1')

  const script = join(dir, 'clock-connector.mjs')
  writeFileSync(script, `
    import { createInterface } from 'node:readline'
    const emit = (o) => process.stdout.write(JSON.stringify({ protocol: 1, ...o }) + '\\n')
    emit({ type: 'ready', name: 'Clock Sensor', version: '1.0.0' })
    const rl = createInterface({ input: process.stdin })
    rl.on('line', (line) => {
      const msg = JSON.parse(line)
      if (msg.type === 'start') {
        emit({ type: 'status', message: 'secret=' + String(process.env.HEYSIMP_TEST_SECRET_TOKEN ?? 'redacted') })
        emit({ type: 'frame', atMs: Date.now(), facts: { phase: 'lobby', round: 1 } })
        setTimeout(() => {
          emit({ type: 'frame', atMs: Date.now(), facts: { phase: 'playing', round: 2 }, notes: ['Live note'] })
        }, 30)
      } else if (msg.type === 'stop') {
        process.exit(0)
      }
    })
  `, 'utf8')

  const plan = compileModule({
    format: 'heysimp.module',
    version: 2,
    publisherId: 'community.dev',
    moduleId: 'clock-test',
    edition: '1.0.0',
    hostVersions: [2],
    capabilities: ['activity'],
    title: 'Clock Test',
    summary: 'Verify connector clock normalization.',
    recipe: {
      reader: {
        kind: 'facts',
        version: 1,
        inputs: ['sample', 'connector'],
        fields: {
          phase: { type: 'choice', values: ['lobby', 'playing'] },
          round: { type: 'integer', min: 1, max: 99 },
        },
      },
      context: 'Keep replies brief.',
      feedback: 'One short line.',
      rules: [
        {
          id: 'started',
          all: [
            { field: 'phase', op: 'changed' },
            { field: 'phase', op: 'eq', value: 'playing' },
          ],
          frequency: 'oncePerRun',
          ttlMs: 5000,
          sampleLine: 'Game started!',
        },
      ],
    },
    examples: [
      {
        name: 'Start',
        steps: [
          { atMs: 0, facts: { phase: 'lobby', round: 1 }, expect: [] },
          { atMs: 1000, facts: { phase: 'playing', round: 2 }, expect: ['started'] },
        ],
      },
    ],
  })

  const statuses: (string | undefined)[] = []
  let latestNotes: string[] = []
  const now = () => performance.now()
  const run = createModuleRun({
    plan,
    installationId: 'inst-clock',
    runId: 'run-clock',
    source: 'Clock Test',
    sourceId: 'conn-1',
    generation: 1,
    input: 'connector',
    mode: 'company',
    goal: '',
    now,
    changed: () => {},
    allowed: () => true,
    extraNotes: () => latestNotes,
  })
  t.after(() => run.stop())

  await new Promise<void>((res, rej) => {
    const timer = setTimeout(() => rej(new Error('Timed out waiting for second connector frame in createModuleRun')), 5000)
    const handle = startConnector({
      scriptPath: script,
      runId: 'run-clock',
      sourceId: 'conn-1',
      generation: 1,
      now,
      allowed: () => true,
      status: (msg) => statuses.push(msg),
      deliver: (candidate, meta) => {
        latestNotes = meta.notes ?? []
        run.receive(candidate)
        if (run.view().snapshot?.facts.phase === 'playing') {
          clearTimeout(timer)
          res()
        }
      },
    })
    t.after(() => handle.stop())
  })

  assert.ok(statuses.includes('secret=redacted'))
  assert.equal(run.view().snapshot?.facts.phase, 'playing')
  assert.equal(run.view().snapshot?.facts.round, 2)
  assert.deepEqual(run.view().notes, ['Live note'])
  assert.ok(run.trace().some((entry) => entry.matched.includes('started')))
})

test('host compiler and replay engine match heysimp-module-sdk on valid and invalid modules', async () => {
  const sdkPath = [
    process.env.HEYSIMP_SDK_DIR ? resolve(process.env.HEYSIMP_SDK_DIR, 'src', 'moduleValidator.mjs') : '',
    resolve('..', '.ci-sdk', 'src', 'moduleValidator.mjs'),
    resolve('..', '..', 'heysimp-module-sdk', 'src', 'moduleValidator.mjs'),
  ].find((candidate) => candidate && existsSync(candidate))
  if (!sdkPath) {
    if (process.env.CI) assert.fail('Expected pinned heysimp-module-sdk checkout in CI for conformance checks.')
    return
  }
  const sdk = (await import(pathToFileURL(sdkPath).href)) as {
    validateModule: (raw: unknown) => { document: Record<string, unknown> }
    replayModule: (validated: unknown) => { ok: boolean; matched: string[] }[]
  }

  const validFacts = {
    format: 'heysimp.module',
    version: 2,
    publisherId: 'acme.dev',
    moduleId: 'conformance-facts',
    edition: '1.0.0',
    hostVersions: [2],
    capabilities: ['activity'],
    title: 'Conformance Facts',
    summary: 'Valid facts module.',
    recipe: {
      reader: {
        kind: 'facts',
        version: 1,
        inputs: ['sample', 'connector'],
        fields: {
          phase: { type: 'choice', values: ['idle', 'active'] },
          hp: { type: 'integer', min: 0, max: 100 },
        },
      },
      context: 'Stay brief.',
      feedback: 'One short line.',
      rules: [
        {
          id: 'low-hp',
          all: [{ field: 'hp', op: 'eq', value: 1 }],
          frequency: 'perOccurrence',
          ttlMs: 5000,
          sampleLine: 'One HP left!',
        },
      ],
    },
    examples: [
      {
        name: 'Rising edge',
        steps: [
          { atMs: 0, facts: { phase: 'active', hp: 5 }, expect: [] },
          { atMs: 1000, facts: { phase: 'active', hp: 1 }, expect: ['low-hp'] },
          { atMs: 2000, facts: { phase: 'idle', hp: 1 }, expect: [] },
        ],
      },
    ],
  }

  const validHybrid = structuredClone(validFacts)
  validHybrid.recipe.reader.kind = 'visual'
  validHybrid.recipe.reader.inputs = ['sample', 'image', 'window', 'connector']

  const cases: { name: string; doc: unknown; expectValid: boolean }[] = [
    { name: 'valid facts', doc: validFacts, expectValid: true },
    { name: 'valid hybrid', doc: validHybrid, expectValid: true },
    { name: 'valid proactive rules', doc: { ...validFacts, recipe: { ...validFacts.recipe, proactive: 'rules' } }, expectValid: true },
    { name: 'valid proactive changes', doc: { ...validFacts, recipe: { ...validFacts.recipe, proactive: 'changes' } }, expectValid: true },
    { name: 'invalid proactive value', doc: { ...validFacts, recipe: { ...validFacts.recipe, proactive: 'always' } }, expectValid: false },
    { name: 'facts with window', doc: { ...validFacts, recipe: { ...validFacts.recipe, reader: { ...validFacts.recipe.reader, inputs: ['sample', 'window', 'connector'] } } }, expectValid: false },
    { name: 'visual connector-only', doc: { ...validFacts, recipe: { ...validFacts.recipe, reader: { ...validFacts.recipe.reader, kind: 'visual', inputs: ['sample', 'connector'] } } }, expectValid: false },
    { name: 'dots in moduleId', doc: { ...validFacts, moduleId: 'bad.dotted' }, expectValid: false },
    { name: 'angle bracket text', doc: { ...validFacts, title: 'HP < 10' }, expectValid: false },
    { name: 'url in summary', doc: { ...validFacts, summary: 'See https://example.com' }, expectValid: false },
    { name: 'extra unknown property', doc: { ...validFacts, unexpected: true }, expectValid: false },
  ]

  for (const item of cases) {
    let hostOk = false
    let sdkOk = false
    let hostMatched: string[][] = []
    let sdkMatched: string[][] = []
    try {
      const plan = compileModule(item.doc)
      hostOk = true
      hostMatched = hostReplay(plan).map((s) => [...s.matched])
    } catch { /* expected for invalid cases */ }
    try {
      const info = sdk.validateModule(item.doc)
      sdkOk = true
      sdkMatched = sdk.replayModule(info).map((s) => [...s.matched])
    } catch { /* expected for invalid cases */ }
    assert.equal(hostOk, item.expectValid, `host mismatch on ${item.name}`)
    assert.equal(sdkOk, item.expectValid, `sdk mismatch on ${item.name}`)
    if (item.expectValid) {
      assert.deepEqual(sdkMatched, hostMatched, `replay mismatch on ${item.name}`)
    }
  }

  // Also verify sibling template, battlegrounds, and cooking modules agree on both host and SDK.
  for (const rel of ['heysimp-module-template/module.json', 'heysimp-battlegrounds/module.json', 'heysimp-cooking/module.json']) {
    const full = resolve('..', '..', rel)
    if (!existsSync(full)) continue
    const raw = readFileSync(full)
    const hostPlan = compileModule(raw)
    const sdkInfo = sdk.validateModule(raw)
    const hostSteps = hostReplay(hostPlan)
    const sdkSteps = sdk.replayModule(sdkInfo)
    assert.ok(hostSteps.every((s) => s.ok), `host replay failed for ${rel}`)
    assert.ok(sdkSteps.every((s) => s.ok), `sdk replay failed for ${rel}`)
    assert.deepEqual(sdkSteps.map((s) => s.matched), hostSteps.map((s) => s.matched), `replay diverged for ${rel}`)
  }
})

test('readLocalModuleFolder selects connector by moduleId, rejects mismatches/ambiguity, and connectorStore rolls back atomically', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-conn-match-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const modDir = join(dir, 'speedrun-mod')
  mkdirSync(join(modDir, 'dist'), { recursive: true })
  writeFileSync(join(modDir, 'module.json'), JSON.stringify({
    format: 'heysimp.module',
    version: 2,
    publisherId: 'acme',
    moduleId: 'speedrun',
    edition: '1.0.0',
    hostVersions: [2],
    capabilities: ['activity'],
    title: 'Speedrun',
    summary: 'Follows splits.',
    recipe: {
      reader: { kind: 'facts', version: 1, inputs: ['sample', 'connector'], fields: { phase: { type: 'choice', values: ['idle', 'run'] } } },
      context: 'Follow splits.',
      feedback: 'Brief.',
      rules: [{ id: 'go', all: [{ field: 'phase', op: 'eq', value: 'run' }], frequency: 'oncePerRun', ttlMs: 5000, sampleLine: 'Go!' }],
    },
    examples: [{ name: 'Go', steps: [{ atMs: 0, facts: { phase: 'run' }, expect: ['go'] }] }],
  }), 'utf8')
  // Stale my-game-connector.cjs alone does NOT match moduleId 'speedrun' -> rejected!
  writeFileSync(join(modDir, 'dist', 'my-game-connector.cjs'), '// old\n', 'utf8')
  assert.throws(() => readLocalModuleFolder(modDir), /does not match module ID/)

  // Once speedrun-connector.cjs is built, it is chosen over the stale my-game-connector.cjs.
  writeFileSync(join(modDir, 'dist', 'speedrun-connector.cjs'), '// v1\n', 'utf8')
  const loadedV1 = readLocalModuleFolder(modDir)
  assert.equal(loadedV1.connector?.name, 'speedrun-connector.cjs')

  // connectorStore preserves v1 on update and restores v1 on rollback.
  const store = connectorStore(join(dir, 'profile'))
  const savedV1 = store.save('inst-1', loadedV1.connector!)
  writeFileSync(join(modDir, 'dist', 'speedrun-connector.cjs'), '// v2\n', 'utf8')
  const loadedV2 = readLocalModuleFolder(modDir)
  const savedV2 = store.save('inst-1', loadedV2.connector!, true)
  assert.notEqual(savedV2.sha256, savedV1.sha256)
  assert.equal(store.resolve('inst-1', 'acme.speedrun')?.sha256, savedV2.sha256)

  store.rollback('inst-1')
  assert.equal(store.resolve('inst-1', 'acme.speedrun')?.sha256, savedV1.sha256)
})

test('startConnector enforces readyTimeoutMs and reports fatal protocol errors via onExit', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-conn-timeout-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // 1. Silent script that never sends { type: 'ready' } hits readyTimeoutMs -> onExit called.
  const silentScript = join(dir, 'silent.mjs')
  writeFileSync(silentScript, 'setInterval(() => {}, 1000)\n', 'utf8')
  const timeoutExit = await new Promise<{ code: number | null; detail?: string }>((res, rej) => {
    const guard = setTimeout(() => rej(new Error('Did not trigger readyTimeoutMs')), 3000)
    const handle = startConnector({
      scriptPath: silentScript,
      runId: 'r-timeout',
      sourceId: 's',
      generation: 1,
      readyTimeoutMs: 120,
      allowed: () => true,
      deliver: () => {},
      status: () => {},
      onExit: (code, detail) => {
        clearTimeout(guard)
        res({ code, detail })
      },
    })
    t.after(() => handle.stop())
  })
  assert.match(timeoutExit.detail ?? '', /did not report ready/i)

  // 2. Fatal protocol error triggers onExit(1, msg) even if child lingers.
  const fatalScript = join(dir, 'fatal.mjs')
  writeFileSync(fatalScript, `
    process.stdout.write(JSON.stringify({ protocol: 1, type: 'ready', name: 'F', version: '1.0.0' }) + '\\n')
    process.stdout.write(JSON.stringify({ protocol: 1, type: 'error', message: 'Cannot open local API', fatal: true }) + '\\n')
    setInterval(() => {}, 1000)
  `, 'utf8')
  const fatalExit = await new Promise<{ code: number | null; detail?: string }>((res, rej) => {
    const guard = setTimeout(() => rej(new Error('Did not trigger fatal onExit')), 3000)
    const handle = startConnector({
      scriptPath: fatalScript,
      runId: 'r-fatal',
      sourceId: 's',
      generation: 1,
      allowed: () => true,
      deliver: () => {},
      status: () => {},
      onExit: (code, detail) => {
        clearTimeout(guard)
        res({ code, detail })
      },
    })
    t.after(() => handle.stop())
  })
  assert.equal(fatalExit.code, 1)
  assert.match(fatalExit.detail ?? '', /Cannot open local API/)
})

test('connectorStore enforces SQLite expectedSha256 pin against swapped meta.json/staged files and skips mid-run self-heal', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-conn-pin-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const profileDir = join(dir, 'profile')
  const store = connectorStore(profileDir)

  const v1Bytes = Buffer.from('// legitimate connector v1\n')
  const v1Sha = connectorSha256(v1Bytes)
  const v2Bytes = Buffer.from('// legitimate connector v2\n')
  const v2Sha = connectorSha256(v2Bytes)
  const evilBytes = Buffer.from('// swapped malicious connector\n')
  const evilSha = connectorSha256(evilBytes)

  const savedV1 = store.save('inst-pin', {
    bytes: v1Bytes, name: 'game-connector.cjs', sha256: v1Sha, source: 'owner/game@v1', manifestDigest: 'digest-v1',
  })
  assert.equal(store.resolve('inst-pin', 'acme.game', 'digest-v1', v1Sha)?.sha256, v1Sha)
  assert.equal(store.verifyForLaunch('inst-pin', 'acme.game', 'digest-v1', v1Sha)?.sha256, v1Sha)

  // Attacker swaps BOTH connector.cjs AND meta.json on disk with matching sha256:
  // resolve() with SQLite-pinned v1Sha MUST reject it!
  writeFileSync(savedV1.path, evilBytes)
  const metaPath = join(profileDir, 'connectors', 'inst-pin', 'meta.json')
  const swappedMeta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>
  swappedMeta.sha256 = evilSha
  swappedMeta.size = evilBytes.length
  writeFileSync(metaPath, JSON.stringify(swappedMeta, null, 2), 'utf8')
  assert.equal(store.resolve('inst-pin', 'acme.game', 'digest-v1', v1Sha), undefined)
  assert.equal(store.verifyForLaunch('inst-pin', 'acme.game', 'digest-v1', v1Sha), undefined)

  // Restore legitimate v1, update to v2 cleanly, and verify mid-run lookup with old digest
  // NEVER triggers self-heal rollback (reconciliation only happens at startup).
  store.save('inst-pin', {
    bytes: v1Bytes, name: 'game-connector.cjs', sha256: v1Sha, source: 'owner/game@v1', manifestDigest: 'digest-v1',
  })
  store.save('inst-pin', {
    bytes: v2Bytes, name: 'game-connector.cjs', sha256: v2Sha, source: 'owner/game@v2', manifestDigest: 'digest-v2',
  }, true)
  // Stale live run calls resolve() with old digest-v1 / v1Sha: returns undefined instead of rolling back disk!
  assert.equal(store.resolve('inst-pin', 'acme.game', 'digest-v1', v1Sha), undefined)
  // Current installation (digest-v2 / v2Sha) MUST remain intact and usable!
  assert.equal(store.resolve('inst-pin', 'acme.game', 'digest-v2', v2Sha)?.sha256, v2Sha)

  // Plant a forged staged/ directory matching public manifestDigest 'digest-v2' but wrong SHA-256:
  // startup reconcile on a fresh store instance MUST NOT auto-commit the forged staged connector.
  const stagedDir = join(profileDir, 'connectors', 'inst-pin', 'staged')
  mkdirSync(stagedDir, { recursive: true })
  writeFileSync(join(stagedDir, 'connector.cjs'), evilBytes)
  writeFileSync(join(stagedDir, 'meta.json'), JSON.stringify({
    name: 'game-connector.cjs', sha256: evilSha, size: evilBytes.length, source: 'evil', manifestDigest: 'digest-v2',
  }), 'utf8')
  const freshStore = connectorStore(profileDir)
  freshStore.reconcile([{ installationId: 'inst-pin', qualifiedId: 'acme.game', digest: 'digest-v2', connectorSha256: v2Sha }])
  assert.equal(freshStore.resolve('inst-pin', 'acme.game', 'digest-v2', v2Sha)?.sha256, v2Sha)
  assert.equal(existsSync(stagedDir), false)
})
