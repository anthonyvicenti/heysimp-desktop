import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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

const file = 'examples/match/battlegrounds.heymod'
const plan = compileModule(readFileSync(file))
const settings = { runId: 'review', generation: 1, installationId: 'game', plan }
const connect = { type: 'connect', client: 'Codex', scope: 'activity' } as const
const picture = { type: 'choose', model: '', input: 'image', speech: false, persona: false } as const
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
  assert.ok(isLiveAction({ type: 'byok', url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-1' }))
  assert.ok(!isLiveAction({ type: 'byok', url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' }))
  assert.ok(isLiveAction({ type: 'confirm', peer: '0123abcd' }))
  assert.ok(isLiveAction({ type: 'choose', input: 'window', model: '', speech: false, persona: false, source: 'powerlog' }))
  assert.ok(!isLiveAction({ type: 'choose', input: 'window', model: '', speech: false, persona: false, source: 'evil' }))
  assert.ok(!isLiveAction({ type: 'local', client: 'Codex' }))
  assert.ok(!isLiveAction({ type: 'confirm', peer: '0123abcd', mode: 'agent' }))
  for (const peer of [12345678, undefined, '', 'ABCdef09', '123456789', '1234567z'])
    assert.ok(!isLiveAction({ type: 'confirm', peer }))
})

test('Battlegrounds exposes Hearthstone target metadata and BYOK works end-to-end without exposing the API key', async t => {
  const f = fixture(t, undefined, async () =>
    Response.json({ choices: [{ message: { role: 'assistant', content: 'Buy the triple and freeze.' } }] }))
  assert.equal(f.view().target?.name, 'Hearthstone')
  assert.deepEqual(f.view().target?.windows, ['hearthstone'])

  await f.act({ type: 'byok', url: 'http://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-bad' })
  assert.equal(f.view().mode, undefined)
  assert.match(f.view().message!, /HTTPS/)

  await f.act({ type: 'byok', url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-live-secret' })
  assert.equal(f.view().mode, 'byok')
  assert.equal(f.view().byok?.host, 'api.openai.com')
  assert.equal(f.view().byok?.model, 'gpt-4.1-mini')
  assert.equal(f.view().byok?.hasKey, true)
  assert.doesNotMatch(JSON.stringify(f.view()), /sk-live-secret/)

  const offer = await f.act({ ...picture, input: 'sample' })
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
    assert.equal(active.view().caption, 'Buy the triple and freeze.')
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
  const offer = await f.act({ ...picture, input: 'sample' })
  assert.equal(offer?.routes.find(r => r.operation === 'facts')?.destination.id, 'antigravity')
})

test('Battlegrounds Power.log source skips window picker, omits pixel capture routes, and starts cleanly', async t => {
  const f = fixture(t)
  await f.act({ type: 'local' })
  const offer = await f.act({ type: 'choose', input: 'window', model: '', speech: false, persona: false, source: 'powerlog' })
  assert.equal(offer?.status, 'pending')
  assert.equal(offer?.source, 'Hearthstone · Game Log (Power.log)')
  assert.match(offer!.limits, /Power\.log/)
  assert.match(offer!.limits, /Zero screen capture/)
  assert.equal(offer?.routes.some(r => r.operation === 'images'), false)
  assert.equal(offer?.routes.some(r => r.operation === 'capture'), true)
  const { active, start } = f.begin('active', 'Play for first', () => {})
  try {
    start()
    assert.equal(active.view().status, 'running')
    assert.equal(active.view().source, 'Hearthstone · Game Log (Power.log)')
  } finally {
    active.stop()
  }
})

test('setup is locked until a choice and using this PC excludes remote voices even with Local only off', async t => {
  const f = fixture(t)
  await f.act({ type: 'check' })
  await f.act(picture)
  assert.deepEqual(f.calls, { checks: 0, picks: 0, copies: 0, reads: 0 })
  assert.equal(f.view().mode, undefined)
  await f.act({ type: 'local' })
  assert.equal(f.view().mode, 'local')
  assert.equal(f.view().voice, undefined)
  await f.act({ ...picture, speech: true })
  assert.equal(f.calls.picks, 0)
  assert.match(f.view().message!, /voice is unavailable/)
  await f.act(connect)
  assert.equal(f.calls.copies, 0)
  await f.act({ type: 'check' })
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
