import { test } from 'node:test'
import assert from 'node:assert/strict'
import { question, late } from '../../fixtures/modules/index.ts'
import { adviserSession } from './session.ts'
import { isCommand, runCommand, type Command } from './commands.ts'

function setup() {
  const options = { client: 'Claude Code' as const, installationId: 'sample', title: 'Example', changed() {}, ended() {} }
  const session = adviserSession(options)
  const peer = session.attach()
  const run = (command: Command) => runCommand(session, options, peer, command)
  const reply = (data: Record<string, unknown>) => run({ action: 'reply', data })
  return { session, run, reply, peer }
}

test('a fresh command accepts exactly one request with no alternate run or provider', () => {
  assert.ok(isCommand({ action: 'pair' }))
  assert.ok(isCommand({ action: 'reply', data: { jobId: 'demo', text: 'OK' } }))
  for (const item of [{ action: 'next', runId: 'wrong' }, { action: 'pair', client: 'wrong' },
    { action: 'reply' }, { action: 'reply', data: [] }, { action: 'stop', extra: 1 }, { action: 'allow' }]) {
    assert.ok(!isCommand(item))
  }
})

test('waiting during approval discloses nothing and wakes on desktop approval, decline or close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const decision of ['approve', 'decline', 'close'] as const) {
    const { session, run, peer } = setup()
    assert.deepEqual(await run({ action: 'pair' }), { status: 'pairing', peer, title: 'Example' })
    const waiting = run({ action: 'next' })
    t.mock.timers.tick(10000)
    assert.deepEqual(await waiting, { status: 'pending' })
    const next = run({ action: 'next' })
    if (decision === 'approve') {
      const adviser = session.approve(question.runId, () => true)
      const canceled = assert.rejects(adviser.answer(question, new AbortController().signal))
      const result = await next
      assert.equal(result.status, 'job')
      session.close()
      await canceled
    } else {
      session[decision]()
      assert.deepEqual(await next, { status: decision === 'close' ? 'ended' : 'declined' })
    }
  }
})

test('short commands expand only a leased job, rechecking supersession, permissions and deadline', async () => {
  const { session, run, reply } = setup()
  let allowed = true
  await run({ action: 'pair' })
  const answer = { jobId: question.jobId, text: late.text }
  assert.deepEqual(await reply(answer), { status: 'pending' })
  const adviser = session.approve(question.runId, () => allowed)
  const signal = new AbortController().signal
  try {
    const first = assert.rejects(adviser.answer(question, signal))
    assert.deepEqual(await reply(answer), { status: 'obsolete' })
    assert.equal((await run({ action: 'next' })).status, 'job')
    assert.equal((await reply({ ...answer, runId: 'different' })).status, 'blocked')
    const second = adviser.answer({ ...question, jobId: 'new' }, signal)
    await first
    assert.equal((await run({ action: 'next' })).status, 'job')
    assert.equal((await reply(answer)).status, 'obsolete')
    assert.deepEqual(await reply({ ...answer, jobId: 'new' }), { status: 'accepted', jobId: 'new' })
    assert.deepEqual(await second, { ...late, jobId: 'new' })
    assert.equal((await reply({ ...answer, jobId: 'new' })).status, 'obsolete')
    const denied = assert.rejects(adviser.answer({ ...question, jobId: 'revoked' }, signal))
    await run({ action: 'next' })
    allowed = false
    assert.equal((await reply({ ...answer, jobId: 'revoked' })).status, 'obsolete')
    await denied
  } finally {
    session.close()
  }
})
