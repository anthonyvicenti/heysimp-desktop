import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { deferred } from '../../fixtures/index.ts'
import { adviserSession, record } from '../advisers/session.ts'
import type { Intent } from '../contracts/index.ts'
import { isLiveAction } from '../contracts/live.ts'
import { createHeadlessDesktop } from '../desktop/index.ts'
import { compileModule } from '../packs/module.ts'
import { createHost } from './index.ts'
import { prepareActivity, type ActivityTools } from './live.ts'

const file = 'examples/match/match.heymod'
const plan = compileModule(readFileSync(file))
const settings = { runId: 'review', generation: 1, installationId: 'game', plan }
const connect = { type: 'connect', client: 'Codex', scope: 'activity' } as const
const picture = { type: 'choose', model: 'example', input: 'image', speech: false, persona: false } as const
const denied = (): never => { throw Error('Unexpected service call.') }

// Keep the real pairing state machine. No clipboard, sockets, models or account.
function fixture(t: TestContext, check?: (signal: AbortSignal) => Promise<void>, byokFetch?: typeof fetch,
  lost: ActivityTools['lost'] = denied) {
  const calls = { checks: 0, picks: 0, copies: 0, reads: 0 }
  const picker = deferred<string>()
  let localOnly = false
  let session: ReturnType<typeof adviserSession>
  const sessions: ReturnType<typeof adviserSession>[] = []
  const setup = prepareActivity({
    localOnly: () => localOnly, changed() {}, lost, playback: denied, character: denied,
    voice: () => ({
      id: 'cloud', render: denied,
      route: { capability: 'voice', destination: { kind: 'remote', id: 'cloud' }, categories: ['speech'] },
    }),
    equipment: {
      distDir: process.cwd(),
      electron: {
        app: { isPackaged: true, getVersion: () => '0.5.8' },
        clipboard: { writeText() { calls.copies++ } },
        nativeImage: { createFromBuffer() { calls.reads++; return denied() } },
        BrowserWindow: { getAllWindows: () => [] },
        desktopCapturer: { async getSources() { return [] } },
      },
    } as unknown as ActivityTools['equipment'],
    files: { async choose() { calls.picks++; return picker.promise }, confirmAssets: denied },
    local: {
      async checkText(signal: AbortSignal) {
        calls.checks++
        await check?.(signal)
        return { writers: [{ model: 'example', availability: { status: 'ready' } }] }
      },
    } as unknown as ActivityTools['local'],
  }, settings, async options => {
    session = adviserSession(options)
    sessions.push(session)
    const id = options.client === 'Claude Code' ? 'claude' : options.client === 'Antigravity' ? 'antigravity' : 'codex'
    return { ...session, args: [sessions.length.toString(16).padStart(24, '0'), id] }
  }, byokFetch)
  t.after(() => setup.release())
  const request = (peer: string) => session.call(peer, 'activity_request', { installationId: 'game', mode: 'quiet' })
  return { ...setup, picker, calls, sessions, request, attach: () => session.attach(), drop: () => session.close(),
    call: (peer: string, op: string, args: object) => session.call(peer, op, args),
    privacy(on: boolean) { localOnly = on } }
}

test('IPC accepts user-initiated agents (Codex, Claude Code, Antigravity), BYOK, and rejects auto-spawned startCodex', () => {
  assert.ok(isLiveAction(connect))
  assert.ok(isLiveAction({ ...connect, client: 'Claude Code' }))
  assert.ok(isLiveAction({ ...connect, client: 'Antigravity' }))
  assert.ok(!isLiveAction({ type: 'startCodex' }))
  assert.ok(!isLiveAction({ type: 'connect', client: 'Codex' }))
  assert.ok(!isLiveAction({ ...connect, scope: 'profile' }))
  assert.ok(!isLiveAction({ ...connect, localOnly: false }))
  assert.ok(isLiveAction({ type: 'local' }))
  assert.ok(isLiveAction({ type: 'refreshWindows' }))
  assert.ok(!isLiveAction({ type: 'enablePowerLog' }))
  assert.ok(isLiveAction({ type: 'byok', url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-1' }))
  assert.ok(!isLiveAction({ type: 'byok', url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' }))
  assert.ok(isLiveAction({ type: 'confirm', peer: '0123abcd' }))
  assert.ok(isLiveAction({ type: 'choose', input: 'connector', model: '', speech: false, persona: false, settings: { autoConfigure: true, mode: 'fast', pollMs: 400 } }))
  assert.ok(!isLiveAction({ type: 'choose', input: 'connector', model: '', speech: false, persona: false, settings: { bad: Number.NaN } }))
  assert.ok(!isLiveAction({ type: 'choose', input: 'connector', model: '', speech: false, persona: false, settings: { bad: { nested: true } } }))
  assert.ok(!isLiveAction({ type: 'choose', input: 'window', model: '', speech: false, persona: false, source: 'powerlog' }))
  assert.ok(!isLiveAction({ type: 'local', client: 'Codex' }))
  assert.ok(!isLiveAction({ type: 'confirm', peer: '0123abcd', mode: 'agent' }))
  for (const peer of [12345678, undefined, '', 'ABCdef09', '123456789', '1234567z'])
    assert.ok(!isLiveAction({ type: 'confirm', peer }))
})

test('module exposes target metadata and BYOK works end-to-end without exposing the API key', async t => {
  const f = fixture(t, undefined, async () =>
    Response.json({ choices: [{ message: { role: 'assistant', content: 'Play the strong line and hold.' } }] }))
  assert.equal(f.view().target?.name, 'Arena Match')
  assert.deepEqual(f.view().target?.windows, ['arena'])

  await f.act({ type: 'byok', url: 'http://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-bad' })
  assert.equal(f.view().mode, undefined)
  assert.match(f.view().message!, /HTTPS/)

  await f.act({ type: 'byok', url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-live-secret' })
  assert.equal(f.view().mode, 'byok')
  assert.equal(f.view().byok?.host, 'api.openai.com')
  assert.equal(f.view().byok?.model, 'gpt-4.1-mini')
  assert.equal(f.view().byok?.hasKey, true)
  assert.doesNotMatch(JSON.stringify(f.view()), /sk-live-secret/)

  const offer = await f.act({ ...picture, model: '', input: 'sample' })
  assert.equal(offer?.status, 'pending')
  assert.deepEqual(offer?.routes.map(r => [r.operation, r.destination.id]), [
    ['facts', 'api:api.openai.com'], ['questions', 'api:api.openai.com'],
  ])
  const { active } = f.begin('quiet', 'Aim for top 4', () => {})
  try {
    assert.ok(active.act({ type: 'next', runId: settings.runId }))
    const { snapshotId, revision } = active.view().snapshot!
    assert.ok(active.act({ type: 'askOpen', runId: settings.runId }))
    assert.ok(active.act({ type: 'ask', runId: settings.runId, snapshotId, revision, question: 'What next?' }))
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(active.view().caption, 'Play the strong line and hold.')
  } finally {
    active.stop()
  }
})

test('Antigravity pairing copies a prompt and routes approved observations to antigravity', async t => {
  const f = fixture(t)
  await f.act({ type: 'connect', client: 'Antigravity', scope: 'activity' })
  assert.equal(f.calls.copies, 1)
  assert.match(f.view().agent?.prompt ?? '', /Antigravity/)
  assert.match(f.view().agent?.prompt ?? '', /antigravity/)
  const peer = f.attach()
  await f.request(peer)
  await f.act({ type: 'confirm', peer })
  assert.equal(f.view().mode, 'agent')
  const offer = await f.act({ ...picture, model: '', input: 'sample' })
  assert.equal(offer?.routes.find(r => r.operation === 'facts')?.destination.id, 'antigravity')
})

test('generic connector settings flow sanitized to start.config and sessionMinutes scales timed limits', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-conn-settings-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const configFile = join(dir, 'received.json')
  const scriptPath = join(dir, 'sim-connector.cjs')
  writeFileSync(scriptPath, [
    'const fs = require("node:fs");',
    'const readline = require("node:readline");',
    'process.stdout.write(JSON.stringify({ protocol: 1, type: "ready", name: "Sim", version: "1.0.0" }) + "\\n");',
    'const rl = readline.createInterface({ input: process.stdin });',
    'rl.on("line", (line) => {',
    '  const msg = JSON.parse(line);',
    '  if (msg.type === "start") {',
    `    fs.writeFileSync(${JSON.stringify(configFile)}, JSON.stringify(msg.config));`,
    '    process.stdout.write(JSON.stringify({ protocol: 1, type: "frame", sequence: 1, atMs: Date.now(), facts: { hp: 50 } }) + "\\n");',
    '  } else if (msg.type === "stop") process.exit(0);',
    '});',
  ].join('\n'), 'utf8')

  const connPlan = compileModule({
    format: 'heysimp.module',
    version: 2,
    publisherId: 'acme.sim',
    moduleId: 'racer',
    edition: '1.0.0',
    hostVersions: [2],
    capabilities: ['activity'],
    title: 'Sim Racer',
    summary: 'Reads live race telemetry: lap times and fuel.',
    recipe: {
      sessionMinutes: 120,
      reader: {
        kind: 'facts',
        version: 1,
        inputs: ['sample', 'connector'],
        fields: { hp: { type: 'integer', min: 0, max: 100 } },
        settings: [
          { id: 'autoConfigure', type: 'boolean', label: 'Configure telemetry file', default: false },
          { id: 'units', type: 'choice', label: 'Units', values: ['metric', 'imperial'], default: 'metric' },
        ],
      },
      context: 'Watch telemetry.',
      feedback: 'Keep it brief.',
      rules: [{ id: 'low', all: [{ field: 'hp', op: 'crossBelow', value: 30 }], frequency: 'oncePerRun', ttlMs: 5000, sampleLine: 'Low!' }],
    },
    examples: [{ name: 'Drop', steps: [{ atMs: 0, facts: { hp: 50 }, expect: [] }, { atMs: 1000, facts: { hp: 20 }, expect: ['low'] }] }],
  })

  // First check timed BYOK run respects declared sessionMinutes (120 min, 240 replies).
  const timed = prepareActivity({
    localOnly: () => false, changed() {}, lost: denied, playback: denied, character: denied, voice: () => undefined,
    local: { async checkText() { return { writers: [] } } } as unknown as ActivityTools['local'],
    connectorFor: () => ({ path: scriptPath, label: 'sim-connector.cjs', size: 100, sha256: 'a'.repeat(64) }),
  }, { runId: 'r-timed', generation: 1, installationId: 'i1', plan: connPlan })
  t.after(() => timed.release())
  assert.equal(timed.view().connectorSettings?.length, 2)
  await timed.act({ type: 'byok', url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-1' })
  const timedOffer = await timed.act({
    type: 'choose', input: 'connector', model: '', speech: false, persona: false,
    settings: { autoConfigure: true, units: 'invalid-choice', extraInjected: 'nope' },
  })
  assert.match(timedOffer!.limits, /Up to 120 minutes and 240 replies/)
  assert.equal(timedOffer!.routes.some(r => r.operation === 'images'), false)
  const { active, start } = timed.begin('company', '', () => {})
  try {
    start()
    const deadline = Date.now() + 2500
    while (Date.now() < deadline && !readFileSyncSafe(configFile)) {
      await new Promise(r => setTimeout(r, 25))
    }
    assert.deepEqual(JSON.parse(readFileSync(configFile, 'utf8')), { autoConfigure: true, units: 'metric' })
  } finally {
    active.stop()
  }
})

function readFileSyncSafe(path: string): string | undefined {
  try { return readFileSync(path, 'utf8') } catch { return undefined }
}

test('setup is locked until a choice and using this PC excludes remote voices even with Local only off', async t => {
  const f = fixture(t)
  await f.act({ type: 'check' })
  await f.act(picture)
  assert.deepEqual(f.calls, { checks: 0, picks: 0, copies: 0, reads: 0 })
  assert.equal(f.view().mode, undefined)
  await f.act({ type: 'local' })
  assert.equal(f.view().mode, 'local')
  assert.equal(f.view().voice, undefined)
  await f.act({ type: 'check' })
  await f.act({ ...picture, speech: true })
  assert.equal(f.calls.picks, 0)
  assert.match(f.view().message!, /voice is unavailable/)
  await f.act(connect)
  assert.equal(f.calls.copies, 0)
  assert.deepEqual(f.view().models, ['example'])
  await f.act({ type: 'disconnect' })
  assert.equal(f.view().mode, undefined)
  assert.deepEqual(f.view().models, [])
  await f.act(picture)
  assert.equal(f.calls.picks, 0)
})

test('copying, connecting and a pending request each remain locked until the user confirms the same code', async t => {
  const f = fixture(t)
  await f.act(connect)
  assert.equal(f.calls.copies, 1)
  await f.act({ type: 'local' })
  assert.equal(f.view().mode, undefined)
  const peer = f.attach()
  await f.act({ type: 'confirm', peer })
  await f.request(peer)
  await f.act({ type: 'confirm', peer: peer === '00000000' ? '11111111' : '00000000' })
  assert.equal(f.view().mode, undefined)
  assert.equal(f.view().voice, undefined)
  await f.act({ type: 'check' })
  await f.act(picture)
  assert.equal(f.calls.picks + f.calls.checks, 0)
  await f.act({ type: 'confirm', peer })
  assert.equal(f.view().mode, 'agent')
  assert.equal(f.view().voice, 'cloud')
  assert.equal(f.calls.picks, 0)
  assert.throws(() => f.begin('company', '', denied))
  const offer = await f.act({ ...picture, input: 'sample' })
  assert.equal(offer?.status, 'pending')
  assert.match(offer!.limits, /your own Codex session.*No HeySimp credits/)
  assert.equal(offer?.routes.find(r => r.operation === 'facts')?.destination.id, 'codex')
  f.privacy(true)
  assert.throws(() => f.begin('company', '', denied))
})

test('a fresh prompt invalidates the first one, survives late clicks and offers reconnection after a loss', async t => {
  const f = fixture(t)
  await f.act(connect)
  const first = f.view().agent!
  assert.equal(first.version, '0.5.8')
  assert.ok(first.prompt?.includes('HeySimp 0.5.8'))
  await f.act({ type: 'copyPrompt' })
  assert.equal(f.sessions[0].state().status, 'ended')
  assert.ok(f.view().agent?.prompt && f.view().agent?.prompt !== first.prompt)
  assert.equal(f.view().mode, undefined)
  const peer = f.attach()
  await f.request(peer)
  await f.act({ type: 'copyPrompt' })
  assert.equal(f.calls.copies, 2)
  assert.equal(f.view().agent?.peer, peer)
  assert.equal(f.view().reconnect, undefined)
  f.drop()
  assert.equal(f.view().reconnect, 'Codex')
  await f.act(connect)
  assert.equal(f.calls.copies, 3)
  assert.equal(f.view().reconnect, undefined)
  await f.act({ type: 'disconnect' })
  assert.equal(f.view().reconnect, undefined)
  assert.equal(f.view().agent, undefined)
})

test('a one-activity connection under a local profile can share approved observations and questions only', async t => {
  const f = fixture(t)
  f.privacy(true)
  await f.act(connect)
  assert.equal(f.calls.copies, 1)
  await f.act({ type: 'copyPrompt' })
  assert.equal(f.calls.copies, 2)
  const peer = f.attach()
  await f.request(peer)
  const { runId } = settings
  const next = () => f.call(peer, 'activity_next', { runId, waitMs: 0 })
  assert.deepEqual(await next(), { status: 'blocked' })
  await f.act({ type: 'confirm', peer })
  assert.equal(f.view().mode, 'agent')
  assert.equal(f.view().voice, undefined)
  const sample = { ...picture, input: 'sample' } as const
  assert.equal(await f.act({ ...sample, speech: true }), undefined)
  assert.match(f.view().message!, /voice is unavailable/)
  const offer = await f.act(sample)
  assert.deepEqual(offer?.routes.map(r => [r.operation, r.destination.id]), [
    ['facts', 'codex'], ['questions', 'codex'],
  ])
  assert.deepEqual(await next(), { status: 'blocked' })
  const { active } = f.begin('quiet', 'Test goal', () => {})
  try {
    assert.equal(active.act({ type: 'next', runId }), true)
    const { snapshotId, revision } = active.view().snapshot!
    assert.equal(active.act({ type: 'askOpen', runId }), true)
    assert.equal(active.act({ type: 'ask', runId, snapshotId, revision, question: 'Which turn?' }), true)
    const reply = await next()
    assert.ok(record(reply) && reply.status === 'job' && record(reply.job))
    assert.equal(reply.job.question, 'Which turn?')
    assert.equal(reply.job.goal, 'Test goal')
    assert.ok(record(reply.job.facts))
    assert.equal('pixels' in reply.job, false)
    // A change to either profile mode invalidates the outstanding job.
    f.privacy(false)
    const { protocol, jobId, questionId } = reply.job
    assert.deepEqual(await f.call(peer, 'activity_reply', {
      protocol, runId, jobId, revision, snapshotId, questionId, kind: 'answer', text: 'A late answer.',
    }), { status: 'obsolete' })
    assert.equal(active.view().caption, undefined)
  } finally {
    active.stop()
    await f.call(peer, 'activity_stop', { runId })
  }
})

test('an approved Codex terminal can answer after 30 minutes and 60 replies without a second prompt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(t)
  await f.act(connect)
  const session = f.sessions[0]
  const peer = session.attach(true)
  await f.request(peer)
  await f.act({ type: 'confirm', peer })
  const offer = await f.act({ ...picture, input: 'sample' })
  assert.match(offer!.limits, /until you press Stop or your agent disconnects/)
  assert.doesNotMatch(offer!.limits, /30 minutes|60 replies/)
  const { runId } = settings
  const { active } = f.begin('quiet', '', () => {})
  try {
    t.mock.timers.tick(1_800_001)
    assert.ok(active.act({ type: 'next', runId }))
    const { snapshotId, revision } = active.view().snapshot!
    for (let n = 1; n <= 61; n++) {
      assert.ok(active.act({ type: 'askOpen', runId }))
      assert.ok(active.act({ type: 'ask', runId, snapshotId, revision, question: 'Which turn?' }))
      const result = await f.call(peer, 'activity_next', { runId, waitMs: 0 })
      assert.ok(record(result) && result.status === 'job' && record(result.job))
      const text = 'Reply ' + n
      assert.deepEqual(await session.shortReply(peer, { jobId: result.job.jobId, text }), { status: 'accepted' })
      assert.equal(active.view().caption, text)
    }
    assert.equal(f.calls.copies, 1)
  } finally {
    active.stop()
    await f.call(peer, 'activity_stop', { runId })
  }
})

test('declining an offer unlinks it immediately and the connected helper can read the decision', async t => {
  const f = fixture(t)
  await f.act(connect)
  const peer = f.attach()
  await f.request(peer)
  await f.act({ type: 'confirm', peer })
  const offer = await f.act({ ...picture, input: 'sample' })
  assert.equal(offer?.status, 'pending')
  f.release()
  assert.equal(f.view().agent, undefined)
  assert.equal(f.view().reconnect, undefined)
  assert.deepEqual(await f.request(peer), { status: 'declined' })
  assert.throws(() => f.begin('company', '', denied))
})

test('changing profile privacy while opening an adviser cancels the handoff before it reaches the clipboard', async t => {
  const f = fixture(t)
  const connecting = f.act(connect)
  f.privacy(true)
  await connecting
  assert.equal(f.calls.copies, 0)
  assert.equal(f.view().agent, undefined)
  assert.equal(f.view().mode, undefined)
})

test('Stop all clears the setup even when the saved profile is already local', async t => {
  const profileDir = mkdtempSync(join(tmpdir(), 'oc-module-test-'))
  const app = createHeadlessDesktop({ profileDir, open: createHost({
    request: denied,
    starters: [{ title: 'Example', id: 'starter', read: () => readFileSync(file) }],
  }) })
  t.after(async () => {
    await app.close()
    rmSync(profileDir, { recursive: true, force: true })
  })
  const act = (intent: Intent) => app.dispatch({ ...intent, id: crypto.randomUUID(), revision: app.view().revision })
  await act({ type: 'navigate', screen: 'library' })
  await act({ type: 'starter', starterId: 'starter' })
  await act({ type: 'module', action: { type: 'install', reviewId: app.view().modules!.review!.reviewId } })
  const { installationId } = app.view().modules!.installed[0]
  await act({ type: 'module', action: { type: 'start', installationId } })
  await act({ type: 'live', action: { type: 'local' } })
  assert.equal(app.view().localOnly, true)
  assert.equal(app.view().live?.mode, 'local')
  await act({ type: 'localOnly', enabled: true })
  assert.equal(app.view().live, undefined)
  assert.equal(app.view().modules?.run, undefined)
  assert.equal(app.view().localOnly, true)
})

test('losing the agent during picture selection discards the result and requires another choice', async t => {
  const f = fixture(t)
  await f.act(connect)
  const peer = f.attach()
  await f.request(peer)
  await f.act({ type: 'confirm', peer })
  await f.act({ type: 'check' })
  const waiting = f.act(picture)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.calls.picks, 1)
  f.drop()
  f.picker.resolve(file)
  assert.equal(await waiting, undefined)
  assert.equal(f.view().mode, undefined)
  assert.equal(f.view().agent, undefined)
  assert.match(f.view().message!, /Pairing ended before access was granted/)
  assert.deepEqual(f.view().models, [])
  await f.act(picture)
  assert.equal(f.calls.picks, 1)
  assert.equal(f.calls.reads, 0)
  await f.act({ type: 'local' })
  assert.equal(f.view().mode, 'local')
})

test('a disconnected helper cancels model discovery and a late result cannot populate offline options', async t => {
  const pending = deferred<void>()
  let checking: AbortSignal | undefined
  const f = fixture(t, signal => {
    checking = signal
    return pending.promise
  })
  await f.act(connect)
  const peer = f.attach()
  await f.request(peer)
  await f.act({ type: 'confirm', peer })
  const search = f.act({ type: 'check' })
  assert.equal(checking?.aborted, false)
  f.drop()
  assert.equal(checking?.aborted, true)
  pending.resolve()
  await search
  assert.match(f.view().message!, /Pairing ended before access was granted/)
  await f.act({ type: 'local' })
  assert.deepEqual(f.view().models, [])
})

test('persona sharing off blocks desktop character and userName across account, BYOK, and agent advisers', async t => {
  const cooking = JSON.parse(readFileSync('examples/cooking/cooking.heymod', 'utf8'))
  cooking.recipe.reader.inputs.push('connector')
  const cookingPlan = compileModule(cooking)
  const identity = {
    name: 'SecretChar99',
    personality: 'lovesSecretGardens99',
    speakingStyle: 'whispers99',
    userName: 'SecretUser99',
  }

  for (const provider of ['account', 'byok', 'agent'] as const) {
    for (const share of [false, true]) {
      if (provider === 'agent' && share) continue
      const captured: string[] = []
      let session: ReturnType<typeof adviserSession> | undefined
      const setup = prepareActivity({
        localOnly: () => false,
        changed() {},
        lost: denied,
        local: {} as unknown as ActivityTools['local'],
        voice: () => undefined,
        playback: denied,
        character: () => ({ id: 'default', name: 'Default', role: 'Friend', opening: '', personality: '' }),
        desktopCharacter: () => identity,
        connectorFor: () => ({ label: 'Mock', path: 'unused', size: 1, sha256: '0'.repeat(64) }),
        accountChat: () => ({
          label: 'Mock account',
          async chat(messages) {
            captured.push(JSON.stringify(messages))
            return 'Reply.'
          },
        }),
        equipment: {
          distDir: process.cwd(),
          electron: {
            app: { isPackaged: false, getVersion: () => '0.5.25' },
            clipboard: { writeText() {} },
            nativeImage: { createFromBuffer: denied },
            BrowserWindow: { getAllWindows: () => [] },
            desktopCapturer: { async getSources() { return [] } },
          },
        } as unknown as ActivityTools['equipment'],
      }, { runId: 'privacy-run', generation: 1, installationId: 'cook', plan: cookingPlan }, async options => {
        session = adviserSession(options)
        return { ...session, args: ['000000000000000000000001', 'codex'] }
      }, async (_url, request) => {
        captured.push(String(request?.body ?? ''))
        return Response.json({ choices: [{ message: { role: 'assistant', content: 'Reply.' } }] })
      })
      t.after(() => setup.release())

      if (provider === 'account') {
        await setup.act({ type: 'account' })
      } else if (provider === 'byok') {
        await setup.act({ type: 'byok', url: 'https://example.invalid/v1', model: 'example', apiKey: 'mock' })
      } else {
        await setup.act({ type: 'connect', client: 'Codex', scope: 'activity' })
        const peer = session!.attach()
        await session!.call(peer, 'activity_request', { installationId: 'cook', mode: 'quiet' })
        await setup.act({ type: 'confirm', peer })
      }

      const offer = await setup.act({ type: 'choose', input: 'connector', model: '', speech: false, persona: share })
      assert.equal(offer?.status, 'pending')
      const personaRoute = offer?.routes.find(r => r.operation === 'persona')
      assert.equal(Boolean(personaRoute), share)
      if (share) assert.ok(personaRoute?.fields.includes('userName'))

      const { active } = setup.begin('quiet', '', () => {})
      try {
        if (provider === 'agent') {
          const pendingAsk = active.askDirect('Ready?')
          const peer = session!.state().peer!
          const next = await session!.call(peer, 'activity_next', { runId: 'privacy-run', waitMs: 0 })
          captured.push(JSON.stringify(next))
          assert.ok(record(next) && next.status === 'job' && record(next.job))
          await session!.shortReply(peer, { jobId: String(next.job.jobId), text: 'Ready.' })
          await pendingAsk
        } else {
          const answer = await active.askDirect('Ready?')
          assert.equal(answer.status, 'answered')
        }
      } finally {
        active.stop()
        if (provider === 'agent' && session?.state().peer) {
          await session.call(session.state().peer!, 'activity_stop', { runId: 'privacy-run' })
        }
        await setup.release()
      }

      const payload = captured.join('\n')
      if (!share) {
        for (const value of Object.values(identity)) {
          assert.equal(payload.includes(value), false, `${provider} leaked ${value} with persona off`)
        }
      } else {
        assert.ok(payload.includes(identity.name))
        assert.ok(payload.includes(identity.userName))
      }
    }
  }
})

test('offline generic connector module speaks rule sampleLine instead of Hearthstone fallback copy', async t => {
  const genericDoc = {
    format: 'heysimp.module',
    version: 2,
    publisherId: 'acme.dev',
    moduleId: 'test-runner',
    edition: '1.0.0',
    hostVersions: [2],
    capabilities: ['activity'],
    title: 'Green Again',
    summary: 'Celebrates passing tests.',
    recipe: {
      reader: {
        kind: 'facts',
        version: 1,
        inputs: ['sample', 'connector'],
        fields: { status: { type: 'choice', values: ['fail', 'pass'] } },
      },
      context: 'Celebrate once when failing tests pass.',
      feedback: 'Keep it brief.',
      rules: [{
        id: 'green-again',
        all: [{ field: 'status', op: 'changed' }, { field: 'status', op: 'eq', value: 'pass' }],
        frequency: 'perOccurrence',
        ttlMs: 5000,
        sampleLine: 'All tests are green again!',
      }],
    },
    examples: [{
      name: 'Red to green',
      steps: [
        { atMs: 0, facts: { status: 'fail' }, expect: [] },
        { atMs: 1000, facts: { status: 'pass' }, expect: ['green-again'] },
      ],
    }],
  }
  const dir = mkdtempSync(join(tmpdir(), 'hs-offline-conn-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const connPath = join(dir, 'green-connector.mjs')
  const { writeFileSync } = await import('node:fs')
  writeFileSync(connPath, `
    import { createInterface } from 'node:readline'
    const emit = (o) => process.stdout.write(JSON.stringify({ protocol: 1, ...o }) + '\\n')
    emit({ type: 'ready', name: 'Green', version: '1.0.0' })
    const rl = createInterface({ input: process.stdin })
    rl.on('line', (l) => {
      const m = JSON.parse(l)
      if (m.type === 'start') {
        emit({ type: 'frame', sequence: 1, atMs: Date.now(), facts: { status: 'fail' } })
        setTimeout(() => emit({ type: 'frame', sequence: 2, atMs: Date.now() + 100, facts: { status: 'pass' } }), 30)
      }
      if (m.type === 'stop') process.exit(0)
    })
  `, 'utf8')
  const genericPlan = compileModule(genericDoc)
  const setup = prepareActivity({
    localOnly: () => true,
    changed() {},
    lost: denied,
    local: {} as unknown as ActivityTools['local'],
    voice: () => undefined,
    playback: denied,
    character: () => ({ id: 'nova', name: 'Nova', role: 'Friend', opening: '', personality: '' }),
    connectorFor: () => ({ label: 'green-connector.mjs', path: connPath, size: 1, sha256: '0'.repeat(64) }),
  }, { runId: 'offline-generic', generation: 1, installationId: 'green', plan: genericPlan })
  t.after(() => setup.release())

  await setup.act({ type: 'local' })
  await setup.act({ type: 'choose', input: 'connector', model: '', speech: false, persona: false })
  const { active, start } = setup.begin('company', '', () => {})
  t.after(() => active.stop())
  assert.equal(setup.details().offline, true)
  start()

  // Wait for the pass frame to trigger the matched rule's sampleLine directly.
  for (let i = 0; i < 40 && active.view().caption !== 'All tests are green again!'; i++) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.equal(active.view().caption, 'All tests are green again!')

  const askRes = await active.askDirect('Why did it fail?')
  assert.equal(askRes.status, 'answered')
  assert.doesNotMatch(askRes.answer ?? '', /card|level/i)
  assert.match(askRes.answer ?? '', /No AI adviser is connected/i)
})

test('rejected connector frames never increment framesRead or poison notes, and clean connector exit stops the run instead of hanging', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-conn-supervise-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const connPath = join(dir, 'exit-connector.mjs')
  writeFileSync(connPath, `
    import { createInterface } from 'node:readline'
    const emit = (o) => process.stdout.write(JSON.stringify({ protocol: 1, ...o }) + '\\n')
    emit({ type: 'ready', name: 'ExitTest', version: '1.0.0' })
    const rl = createInterface({ input: process.stdin })
    rl.on('line', (l) => {
      const m = JSON.parse(l)
      if (m.type === 'start') {
        // Frame 1: invalid undeclared fact -> MUST be rejected without mutating notes or framesRead!
        emit({ type: 'frame', sequence: 1, atMs: Date.now(), facts: { status: 'fail', undeclared: 1 }, notes: ['POISON'] })
        // Frame 2: valid frame
        setTimeout(() => emit({ type: 'frame', sequence: 2, atMs: Date.now() + 20, facts: { status: 'fail' }, notes: ['Clean note'] }), 25)
        // Clean exit shortly after -> host must call lost() instead of leaving run stuck running.
        setTimeout(() => process.exit(0), 90)
      }
      if (m.type === 'stop') process.exit(0)
    })
  `, 'utf8')

  const simplePlan = compileModule({
    format: 'heysimp.module',
    version: 2,
    publisherId: 'acme.dev',
    moduleId: 'supervise',
    edition: '1.0.0',
    hostVersions: [2],
    capabilities: ['activity'],
    title: 'Supervise Test',
    summary: 'Verifies connector validation and exit supervision.',
    recipe: {
      proactive: 'rules',
      reader: {
        kind: 'facts',
        version: 1,
        inputs: ['sample', 'connector'],
        fields: { status: { type: 'choice', values: ['fail', 'pass'] } },
      },
      context: 'Track status.',
      feedback: 'Brief.',
      rules: [{ id: 'ok', all: [{ field: 'status', op: 'eq', value: 'pass' }], frequency: 'oncePerRun', ttlMs: 5000, sampleLine: 'Pass!' }],
    },
    examples: [{ name: 'Pass', steps: [{ atMs: 0, facts: { status: 'fail' }, expect: [] }, { atMs: 1000, facts: { status: 'pass' }, expect: ['ok'] }] }],
  })

  const lostReasons: string[] = []
  const setup = prepareActivity({
    localOnly: () => true,
    changed() {},
    lost: (message) => { lostReasons.push(message) },
    local: {} as unknown as ActivityTools['local'],
    voice: () => undefined,
    playback: denied,
    character: () => ({ id: 'nova', name: 'Nova', role: 'Friend', opening: '', personality: '' }),
    connectorFor: () => ({ label: 'exit-connector.mjs', path: connPath, size: 1, sha256: '0'.repeat(64) }),
  }, { runId: 'run-sup', generation: 1, installationId: 'sup', plan: simplePlan })
  t.after(() => setup.release())

  await setup.act({ type: 'local' })
  await setup.act({ type: 'choose', input: 'connector', model: '', speech: false, persona: false })
  const { active, start } = setup.begin('company', '', () => {})
  t.after(() => active.stop())
  start()

  for (let i = 0; i < 60 && lostReasons.length === 0; i++) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.equal(lostReasons.length, 1)
  assert.match(lostReasons[0], /stopped/i)
  assert.equal(setup.details().framesRead, 1)
  assert.deepEqual(active.view().notes, ['Clean note'])
})

test('restarted connector carries monotonic sequence across crashes, uses verifyConnectorForLaunch, and stops immediately on fatal error', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-conn-restart-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const stateFile = join(dir, 'launches.txt')
  const crashScript = join(dir, 'crash-once.mjs')
  writeFileSync(crashScript, `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs'
    import { createInterface } from 'node:readline'
    const count = existsSync(${JSON.stringify(stateFile)}) ? Number(readFileSync(${JSON.stringify(stateFile)}, 'utf8')) + 1 : 1
    writeFileSync(${JSON.stringify(stateFile)}, String(count), 'utf8')
    const emit = (o) => process.stdout.write(JSON.stringify({ protocol: 1, ...o }) + '\\n')
    emit({ type: 'ready', name: 'RestartSensor', version: '1.0.0' })
    const rl = createInterface({ input: process.stdin })
    rl.on('line', (l) => {
      const m = JSON.parse(l)
      if (m.type === 'start') {
        if (count === 1) {
          emit({ type: 'frame', atMs: Date.now(), facts: { tick: 1 } })
          setTimeout(() => emit({ type: 'frame', atMs: Date.now(), facts: { tick: 2 } }), 15)
          setTimeout(() => process.exit(1), 40)
        } else {
          // On restart, connector emits baseline tick=2 then tick=3 -> host MUST carry sequence > 2 so evidence accepts both!
          emit({ type: 'frame', atMs: Date.now(), facts: { tick: 2 } })
          setTimeout(() => emit({ type: 'frame', atMs: Date.now(), facts: { tick: 3 } }), 20)
        }
      }
      if (m.type === 'stop') process.exit(0)
    })
  `, 'utf8')

  const tickPlan = compileModule({
    format: 'heysimp.module',
    version: 2,
    publisherId: 'acme.dev',
    moduleId: 'restart-test',
    edition: '1.0.0',
    hostVersions: [2],
    capabilities: ['activity'],
    title: 'Restart Test',
    summary: 'Verifies sequence continuity across connector crash restarts.',
    recipe: {
      proactive: 'rules',
      reader: { kind: 'facts', version: 1, inputs: ['sample', 'connector'], fields: { tick: { type: 'integer', min: 0, max: 100 } } },
      context: 'Track ticks.',
      feedback: 'Brief.',
      rules: [{ id: 'hit-3', all: [{ field: 'tick', op: 'eq', value: 3 }], frequency: 'oncePerRun', ttlMs: 5000, sampleLine: 'Recovered on tick 3!' }],
    },
    examples: [{ name: 'Ticks', steps: [{ atMs: 0, facts: { tick: 1 }, expect: [] }, { atMs: 1000, facts: { tick: 3 }, expect: ['hit-3'] }] }],
  })

  let verifyCalls = 0
  const connEntry = { label: 'crash-once.mjs', path: crashScript, size: 1, sha256: 'a'.repeat(64) }
  const setup = prepareActivity({
    localOnly: () => true,
    changed() {},
    lost: denied,
    local: {} as unknown as ActivityTools['local'],
    voice: () => undefined,
    playback: denied,
    character: () => ({ id: 'nova', name: 'Nova', role: 'Friend', opening: '', personality: '' }),
    connectorFor: () => connEntry,
    verifyConnectorForLaunch: () => {
      verifyCalls++
      return connEntry
    },
    connectorRestartBackoffMs: [40, 80],
  }, { runId: 'run-restart', generation: 1, installationId: 'rst', plan: tickPlan })
  t.after(() => setup.release())

  await setup.act({ type: 'local' })
  await setup.act({ type: 'choose', input: 'connector', model: '', speech: false, persona: false })
  const { active, start } = setup.begin('company', '', () => {})
  t.after(() => active.stop())
  start()

  for (let i = 0; i < 80 && active.view().caption !== 'Recovered on tick 3!'; i++) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.equal(active.view().caption, 'Recovered on tick 3!')
  assert.equal(active.view().snapshot?.facts.tick, 3)
  assert.equal(setup.details().framesRead, 4)
  assert.equal(readFileSync(stateFile, 'utf8'), '2')
  // verifyConnectorForLaunch called on initial start + first launch + restart launch.
  assert.ok(verifyCalls >= 3, `Expected uncached launch verification calls, got ${verifyCalls}`)

  // 2. Fatal protocol error MUST stop immediately without restarting.
  const fatalCountFile = join(dir, 'fatal-launches.txt')
  const fatalScript = join(dir, 'fatal-once.mjs')
  writeFileSync(fatalScript, `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs'
    const count = existsSync(${JSON.stringify(fatalCountFile)}) ? Number(readFileSync(${JSON.stringify(fatalCountFile)}, 'utf8')) + 1 : 1
    writeFileSync(${JSON.stringify(fatalCountFile)}, String(count), 'utf8')
    process.stdout.write(JSON.stringify({ protocol: 1, type: 'ready', name: 'Fatal', version: '1.0.0' }) + '\\n')
    process.stdout.write(JSON.stringify({ protocol: 1, type: 'error', message: 'Unsupported app version', fatal: true }) + '\\n')
  `, 'utf8')
  const fatalLost: string[] = []
  const fatalEntry = { label: 'fatal-once.mjs', path: fatalScript, size: 1, sha256: 'b'.repeat(64) }
  const fatalSetup = prepareActivity({
    localOnly: () => true,
    changed() {},
    lost: (reason) => { fatalLost.push(reason) },
    local: {} as unknown as ActivityTools['local'],
    voice: () => undefined,
    playback: denied,
    character: () => ({ id: 'nova', name: 'Nova', role: 'Friend', opening: '', personality: '' }),
    connectorFor: () => fatalEntry,
    verifyConnectorForLaunch: () => fatalEntry,
    connectorRestartBackoffMs: [20, 20, 20],
  }, { runId: 'run-fatal', generation: 1, installationId: 'ftl', plan: tickPlan })
  t.after(() => fatalSetup.release())
  await fatalSetup.act({ type: 'local' })
  await fatalSetup.act({ type: 'choose', input: 'connector', model: '', speech: false, persona: false })
  const fatalRun = fatalSetup.begin('company', '', () => {})
  t.after(() => fatalRun.active.stop())
  fatalRun.start()

  for (let i = 0; i < 60 && fatalLost.length === 0; i++) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(fatalLost.length, 1)
  assert.match(fatalLost[0], /Unsupported app version/)
  assert.equal(readFileSync(fatalCountFile, 'utf8'), '1')
})
