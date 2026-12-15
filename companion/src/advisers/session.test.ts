import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AdviserJob } from '../contracts/modules.ts'
import { late, question } from '../../fixtures/modules/index.ts'
import { adviserSession } from './session.ts'

const runId = question.runId
const pull = { runId, waitMs: 0 }
const request = { installationId: 'installed', mode: 'quiet' }
const reaction: AdviserJob = {
  protocol: 1, kind: 'reaction', runId, jobId: 'a', snapshotId: 's', revision: 3, occurrenceId: 'first',
  remainingMs: 1000, facts: { hp: 1 },
}
const signal = new AbortController().signal

function fixture(stream = false, client: 'Codex' | 'Claude Code' = 'Codex') {
  let time = 500
  let ended = 0
  const session = adviserSession({
    ...request, client, title: 'Synthetic', now: () => time, changed() {}, ended() { ended++ },
  })
  const peer = session.attach(stream)
  const call = (name: string, args: unknown) => session.call(peer, 'activity_' + name, args)
  return { session, call, get ended() { return ended }, advance(ms: number) { time += ms } }
}

test('only an authenticated Codex stream is marked persistent', () => {
  for (const client of ['Codex', 'Claude Code'] as const) {
    for (const stream of [true, false]) {
      const { session } = fixture(stream, client)
      assert.equal(session.state().persistent, stream && client === 'Codex' ? true : undefined)
      session.close()
    }
  }
})

test('persistent ordered jobs outlive the reply history without reopening an old lease', async t => {
  const { session, call } = fixture(true)
  t.after(session.close)
  await call('request', request)
  const port = session.approve(runId, () => true)
  for (let i = 1; i <= 4097; i++) {
    const jobId = 'job-' + i
    const answer = port.answer({ ...question, jobId }, signal)
    assert.deepEqual(await call('next', pull), { status: 'job', job: { ...question, jobId } })
    assert.deepEqual(await call('reply', { ...late, jobId }), { status: 'accepted' })
    assert.equal((await answer).jobId, jobId)
  }
  assert.deepEqual(await call('reply', { ...late, jobId: 'job-4097' }), { status: 'duplicate' })
  assert.deepEqual(await call('reply', { ...late, jobId: 'job-1' }), { status: 'obsolete' })
  await assert.rejects(port.answer({ ...question, jobId: 'job-1' }, signal))
  await assert.rejects(port.answer({ ...question, jobId: 'job-4097' }, signal))
})

test('polls for a leased job keep an active helper ready without delivering the job again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { session, call } = fixture(true)
  t.after(session.close)
  await call('request', request)
  const port = session.approve(runId, () => true)
  const answer = port.answer(question, signal)
  assert.deepEqual(await call('next', pull), { status: 'job', job: question })
  t.mock.timers.tick(4000)
  assert.deepEqual(await call('next', pull), { status: 'busy' })
  t.mock.timers.tick(4000)
  assert.equal(session.state().status, 'ready')
  assert.deepEqual(await call('reply', late), { status: 'accepted' })
  assert.deepEqual(await answer, late)
})

test('request does not disclose a run or observations before approval and cannot change the selected peer', async () => {
  const { session, call } = fixture()
  assert.throws(() => session.approve(runId, () => true))
  assert.throws(() => session.attach())
  assert.deepEqual(await call('request', { ...request, installationId: 'another' }), { status: 'blocked' })
  assert.deepEqual(await call('request', request), { status: 'pending' })
  assert.deepEqual(await call('next', pull), { status: 'blocked' })
  assert.deepEqual(await session.call('stranger', 'activity_list', {}), { status: 'blocked' })
  session.decline()
  assert.deepEqual(await call('request', request), { status: 'declined' })
  session.close()
})

test('facts grant does not include questions, images, private history, goal, context or other destinations', async () => {
  const { session, call } = fixture()
  await call('request', request)
  const port = session.approve(runId, (operation, fields) => operation === 'facts' && fields.every(field => field === 'hp'))
  for (const change of [
    { image: Uint8Array.of(1) }, { history: 'private' }, { goal: 'private' }, { context: 'secret' }, { rows: { hand: [] } },
  ]) await assert.rejects(port.answer({ ...reaction, ...change }, signal))
  await assert.rejects(port.answer({ ...question, facts: { hp: 1 } }, signal))
  assert.deepEqual(await call('next', pull), { status: 'idle' })
  session.close()
})

test('one active lease, explicit question preemption, checked references and at most one accepted answer', async () => {
  const { session, call, advance } = fixture()
  await call('request', request)
  const port = session.approve(runId, () => true)
  assert.equal(session.state().status, 'waiting')
  const old = assert.rejects(port.answer(reaction, signal), /expired/)
  advance(50)
  assert.deepEqual(await call('next', pull), { status: 'job', job: { ...reaction, remainingMs: 950 } })
  assert.deepEqual(await call('next', pull), { status: 'busy' })
  const response = port.answer(question, signal)
  await old
  assert.deepEqual(await call('reply', { ...late, jobId: reaction.jobId }), { status: 'obsolete' })
  assert.deepEqual(await call('next', pull), { status: 'job', job: question })
  for (const change of [{ snapshotId: 'stale' }, { revision: 2 }, { questionId: 'other' }, { command: 'ignored' }]) {
    assert.deepEqual(await call('reply', { ...late, ...change }), { status: 'blocked' })
  }
  assert.deepEqual(await session.call('another', 'activity_reply', late), { status: 'blocked' })
  assert.deepEqual(await call('reply', late), { status: 'accepted' })
  assert.deepEqual(await response, late)
  assert.deepEqual(await call('reply', late), { status: 'duplicate' })
  assert.deepEqual(await call('stop', { runId }), { status: 'ended' })
  assert.equal(await session.stop(), 'confirmed')
  session.close()
})

test('deadline, revocation, disconnect and Stop cancel leased work without reopening delivery', async () => {
  for (const cause of ['expiry', 'revoked', 'lost', 'stopped']) {
    const f = fixture()
    const { session, call } = f
    let granted = true
    await call('request', request)
    const port = session.approve(runId, () => granted)
    const failed = assert.rejects(port.answer(question, signal))
    await call('next', pull)
    if (cause === 'expiry') f.advance(question.remainingMs)
    if (cause === 'revoked') granted = false
    if (cause === 'lost') session.close()
    if (cause === 'stopped') {
      const stopped = session.stop()
      assert.deepEqual(await call('stop', { runId: 'wrong' }), { status: 'blocked' })
      assert.deepEqual(await call('stop', { runId }), { status: 'ended' })
      assert.equal(await stopped, 'confirmed')
    }
    assert.notDeepEqual(await call('reply', late), { status: 'accepted' })
    await failed
    if (cause === 'lost') {
      assert.equal(f.ended, 1)
      assert.equal(await session.stop(), 'unconfirmed')
    }
    session.close()
  }
})

test('an idle agent loses readiness, Stop expires separately and retry accepts explicit acknowledgment', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { session, call } = fixture()
  await call('request', request)
  session.approve(runId, () => true)
  assert.deepEqual(await call('next', pull), { status: 'idle' })
  assert.equal(session.state().status, 'ready')
  t.mock.timers.tick(5000)
  assert.equal(session.state().status, 'waiting')
  const stopped = session.stop()
  t.mock.timers.tick(1000)
  assert.equal(await stopped, 'unconfirmed')
  const retry = session.stop()
  await call('stop', { runId })
  assert.equal(await retry, 'confirmed')
  session.close()
})
