import assert from 'node:assert/strict'
import { duplexPair, PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { late, question } from '../fixtures/modules/index.ts'
import { lineLimit, lines } from '../src/advisers/pipe.ts'
import { adviserSession, record } from '../src/advisers/session.ts'
import { relay } from './interactive.ts'
import { startSession } from './session.ts'

function terminal() {
  const modes: boolean[] = []
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode(on: boolean) { modes.push(on) },
  })
  return { input, modes }
}

async function fixture(t: TestContext, persistent = false) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const [local, remote] = duplexPair()
  const { input, modes } = terminal()
  const output = new PassThrough()
  const messages: Record<string, unknown>[] = []
  const exits: boolean[] = []
  const session = adviserSession({
    installationId: 'match', title: 'Invented game', client: 'Codex', now: () => 0, changed() {}, ended() {},
  })
  const peer = session.attach(persistent)
  lines(remote, value => {
    assert.ok(record(value) && typeof value.tool === 'string')
    void session.call(peer, value.tool, value.args).then(result => {
      if (!remote.destroyed) remote.write(JSON.stringify({ id: value.id, result }) + '\n')
    })
  }, () => assert.fail('Malformed helper request'))
  lines(output, value => {
    assert.ok(record(value))
    messages.push(value)
  }, () => assert.fail('Malformed helper output'))
  t.after(() => {
    session.close()
    for (const stream of [input, output, local, remote]) stream.destroy()
  })
  if (persistent) startSession('fixture', input, output, failed => exits.push(failed), (endpoint, client, protocol) => {
    assert.deepEqual([endpoint, client, protocol], ['fixture', 'codex', 2])
    return local
  })
  else relay(local, input, output, failed => exits.push(failed))
  remote.write('{"ready":true}\n')
  await settle()
  const send = (reply: object) => input.write(JSON.stringify(reply) + '\r\n')
  const tick = async () => { t.mock.timers.tick(250); await settle() }
  const approve = async () => {
    const adviser = session.approve(question.runId, () => true)
    await tick()
    assert.deepEqual(messages.at(-1), { status: 'approved' })
    return adviser
  }
  return { input, local, messages, exits, session, peer, send, tick, approve, modes }
}

test('Codex with closed or immediately-EOF stdin leaves the private pairing request untouched', async () => {
  const closed = new PassThrough()
  closed.end()
  closed.resume()
  await settle()
  const eofSoon = new PassThrough()
  queueMicrotask(() => eofSoon.end())

  for (const input of [closed, eofSoon]) {
    const output = new PassThrough()
    const exits: boolean[] = []
    let attempts = 0
    startSession('unused', input, output, failed => exits.push(failed), () => { attempts++; throw Error() })
    await new Promise(resolve => setTimeout(resolve, 40))
    const response = JSON.parse(output.read().toString())
    assert.equal(attempts, 0)
    assert.equal(response.status, 'terminal-required')
    assert.match(response.message, /tty=true/)
    assert.doesNotMatch(response.message, /--pair|private/)
    assert.deepEqual(exits, [true])
    input.destroy()
    output.destroy()
  }
})

test('Codex works when Windows ConPTY rejects setRawMode or passes a live writable pipe', async t => {
  for (const makeInput of [
    () => Object.assign(new PassThrough(), { isTTY: true, setRawMode() { throw Error('EPERM') } }),
    () => new PassThrough(),
  ]) {
    const [local, remote] = duplexPair()
    const input = makeInput()
    const output = new PassThrough()
    const messages: Record<string, unknown>[] = []
    const exits: boolean[] = []
    const session = adviserSession({
      installationId: 'match', title: 'Invented game', client: 'Codex', now: () => 0, changed() {}, ended() {},
    })
    const peer = session.attach(true)
    lines(remote, value => {
      assert.ok(record(value) && typeof value.tool === 'string')
      void session.call(peer, value.tool, value.args).then(result => {
        if (!remote.destroyed) remote.write(JSON.stringify({ id: value.id, result }) + '\n')
      })
    }, () => assert.fail('Malformed helper request'))
    lines(output, value => {
      assert.ok(record(value))
      messages.push(value)
    }, () => assert.fail('Malformed helper output'))
    t.after(() => {
      session.close()
      for (const stream of [input, output, local, remote]) stream.destroy()
    })
    startSession('fixture', input, output, failed => exits.push(failed), () => local)
    await new Promise(resolve => setTimeout(resolve, 40))
    remote.write('{"ready":true}\n')
    await settle()
    assert.equal(messages[0]?.status, 'pairing')
    input.write('{"stop":true}\n')
    await settle()
    assert.deepEqual(exits, [false])
  }
})

test('Codex reports setup and connection denials privately and restores the terminal', async () => {
  for (const phase of ['setup', 'connect', 'exchange']) {
    const { input, modes } = terminal()
    const output = new PassThrough()
    const exits: boolean[] = []
    startSession('fixture', input, output, failed => exits.push(failed), () => {
      const error = Object.assign(Error('private path'), { code: 'EPERM' })
      if (phase === 'setup') throw error
      const socket = new PassThrough()
      queueMicrotask(() => {
        if (phase === 'exchange') socket.emit('connect')
        socket.destroy(error)
      })
      return socket
    })
    await settle()
    const response = JSON.parse(output.read().toString())
    assert.equal(response.status, 'permission-denied')
    assert.equal(response.code, 'EPERM')
    assert.equal(response.phase, phase)
    assert.equal(response.retryable, phase !== 'exchange')
    assert.doesNotMatch(response.message, /private/)
    assert.deepEqual(exits, [true])
    assert.deepEqual(modes, [true, false])
    input.destroy()
    output.destroy()
  }
})

test('one Codex terminal delivers multiple jobs and accepts a corrected UTF-8 reply without echo', async t => {
  const { input, modes, session, messages, exits, approve, tick } = await fixture(t, true)
  assert.deepEqual(modes, [true])
  assert.equal(messages[0].status, 'pairing')
  const adviser = await approve()
  const signal = new AbortController().signal
  const answer = adviser.answer(question, signal)
  await settle()
  input.write('{"jobId":"old","text":"stale"}\r')
  input.write('bad json\r\n')
  input.write(JSON.stringify({ jobId: question.jobId, text: 'x'.repeat(2001) }) + '\n')
  await settle()
  assert.deepEqual(messages.slice(-3).map(item => item.status), ['obsolete', 'blocked', 'blocked'])
  assert.match(String(messages.at(-1)?.message), /corrected JSON/)
  const text = 'I’m ready 🎯'
  const line = Buffer.from(JSON.stringify({ jobId: question.jobId, text }) + '\r')
  input.write(line.subarray(0, line.length - 4))
  input.write(line.subarray(line.length - 4))
  assert.equal((await answer).text, text)
  await settle()
  assert.equal(messages.at(-1)?.status, 'accepted')
  assert.ok(!JSON.stringify(messages).includes(text))
  const again = adviser.answer({ ...question, jobId: 'another' }, signal)
  await tick()
  input.write('{"jobId":"another","text":"Yes."}\n')
  assert.equal((await again).text, 'Yes.')
  await tick()
  assert.equal(await session.stop(), 'confirmed')
  await settle()
  assert.deepEqual(messages.slice(-4).map(item => item.status), ['accepted', 'job', 'accepted', 'ended'])
  assert.deepEqual(exits, [false])
  assert.deepEqual(modes, [true, false])
})

for (const key of [3, 4, 26]) {
  test('raw terminal control byte ' + key + ' ends the approved session exactly once', async t => {
    const { input, modes, approve, messages, exits } = await fixture(t, true)
    await approve()
    input.write(Buffer.from([key]))
    await settle()
    assert.deepEqual(messages.at(-1), { status: 'ended' })
    assert.deepEqual(exits, [false])
    assert.deepEqual(modes, [true, false])
  })
}

test('one terminal command requests only the selected activity and sends no jobs until Allow once', async t => {
  const { messages, session, peer, exits, send, tick, approve } = await fixture(t)
  assert.deepEqual(session.state().request, { installationId: 'match', mode: 'company' })
  await tick()
  assert.deepEqual(messages, [{ status: 'pairing', peer, title: 'Invented game' }])
  const adviser = await approve()
  const answer = adviser.answer(question, new AbortController().signal)
  await settle()
  assert.deepEqual(messages.at(-1), { status: 'job', job: question })
  send({ jobId: 'old', text: 'Wrong job' })
  send({ jobId: question.jobId, text: late.text, revision: 999 })
  await settle()
  assert.deepEqual(messages.slice(-2), [{ status: 'obsolete' }, { status: 'blocked' }])
  send({ jobId: question.jobId, text: late.text })
  assert.deepEqual(await answer, late)
  await settle()
  assert.deepEqual(messages.at(-1), { status: 'accepted', jobId: question.jobId })
  await tick()
  assert.equal(await session.stop(), 'confirmed')
  await settle()
  assert.deepEqual(messages.at(-1), { status: 'ended' })
  assert.deepEqual(exits, [false])
})

test('a superseded question cannot take the next reply and desktop Stop interrupts a leased job', async t => {
  const { messages, session, send, tick, approve, exits } = await fixture(t)
  const adviser = await approve()
  const signal = new AbortController().signal
  const canceled = assert.rejects(adviser.answer(question, signal))
  await settle()
  const second = assert.rejects(adviser.answer({ ...question, jobId: 'next' }, signal))
  await canceled
  await tick()
  send({ jobId: question.jobId, text: 'Stale' })
  await settle()
  assert.deepEqual(messages.at(-1), { status: 'obsolete' })
  const stopped = session.stop()
  await tick()
  assert.equal(await stopped, 'confirmed')
  await second
  assert.deepEqual(exits, [false])
})

for (const reason of ['stop', 'EOF', 'oversized input', 'malformed input']) {
  test(reason + ' ends a pending terminal wait without another job', async t => {
    const { input, messages, session, send, approve, exits } = await fixture(t)
    await approve()
    if (reason === 'EOF') input.end()
    else if (reason === 'stop') send({ stop: true })
    else input.write(reason === 'oversized input' ? Buffer.alloc(lineLimit + 1) : 'oops\n')
    await settle()
    assert.equal(session.state().status, 'ended')
    assert.equal(await session.stop(), 'confirmed')
    assert.deepEqual(messages.at(-1), { status: 'ended' })
    assert.deepEqual(exits, [false])
  })
}

test('a noninteractive terminal closing before approval gives recovery instructions', async t => {
  const { input, messages, exits } = await fixture(t)
  input.end()
  await settle()
  assert.equal(messages.at(-1)?.status, 'input-closed')
  assert.match(String(messages.at(-1)?.message), /fresh prompt.*--pair/)
  assert.deepEqual(exits, [true])
})

test('a declined review or lost connection ends the helper without reconnecting', async t => {
  const { session, tick, messages, exits } = await fixture(t)
  session.decline()
  await tick()
  assert.deepEqual(messages.at(-1), { status: 'declined' })
  assert.deepEqual(exits, [false])
})
test('a broken activity connection stops without disclosing errors or retrying', async t => {
  const { local, messages, exits } = await fixture(t)
  local.destroy(Error('sensitive diagnostics'))
  await settle()
  assert.deepEqual(messages.at(-1), { status: 'disconnected' })
  assert.deepEqual(exits, [true])
})
