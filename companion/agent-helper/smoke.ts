import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'
import { openAdviser } from '../src/advisers/index.ts'
import { socketPath } from '../src/advisers/pipe.ts'
import { late, question } from '../fixtures/modules/index.ts'

/** Disposable stdio peer. The optional argument is the built node entry, never a vendor executable. */
async function exercise(client: 'Codex' | 'Claude Code') {
  let time = 100
  let resolveLoss!: (message: string) => void
  const lost = new Promise<string>(resolve => { resolveLoss = resolve })
  const connection = await openAdviser({
    client, installationId: 'solo', title: 'Invented sample', changed() {}, ended: resolveLoss, now: () => time,
  })
  const helper = spawn(process.execPath, [process.argv[2] ?? 'agent-helper/main.ts', ...connection.args],
    { env: { TMPDIR: process.env.TMPDIR }, stdio: 'pipe' })
  const exited = once(helper, 'exit')
  const replies = createInterface({ input: helper.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function rpc(method: string, params: object = {}) {
    helper.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id: ++id }) + '\n')
    const next = await replies.next()
    if (next.done) throw Error('Unexpected helper disconnect.')
    const result = JSON.parse(next.value)
    assert.equal(result.id, id)
    assert.equal(result.error, undefined)
    return result.result
  }
  async function call(name: string, args: object = {}) {
    const result = await rpc('tools/call', { name: 'activity_' + name, arguments: args })
    return JSON.parse(result.content[0].text)
  }
  try {
    assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).protocolVersion, '2025-06-18')
    helper.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    assert.equal((await rpc('tools/list')).tools.length, 5)
    const selection = await call('list')
    assert.equal(selection.peer, connection.state().peer)
    assert.deepEqual(selection.modules, [{ installationId: 'solo', title: 'Invented sample' }])
    const other = createConnection(socketPath(connection.args[0]))
    await once(other, 'close')
    const choice = { installationId: 'solo', mode: 'company' }
    assert.equal((await call('request', choice)).status, 'pending')
    assert.equal(connection.state().status, 'pending')
    const { runId } = question
    const adviser = connection.approve(runId, (op, fields) =>
      op === 'facts' ? fields.every(field => ['players', 'hp', 'armor'].includes(field)) : op === 'questions')
    assert.deepEqual(await call('request', choice), { status: 'approved', runId })
    assert.equal(connection.state().status, 'waiting')
    const signal = new AbortController().signal
    const answer = adviser.answer(question, signal)
    time += 75
    const item = await call('next', { runId })
    assert.deepEqual(item.job, { ...question, remainingMs: question.remainingMs - 75 })
    assert.equal((await call('reply', { ...late, revision: 11 })).status, 'blocked')
    assert.equal((await call('reply', late)).status, 'accepted')
    assert.deepEqual(await answer, late)
    assert.equal((await call('reply', late)).status, 'duplicate')
    const expired = assert.rejects(adviser.answer({ ...question, jobId: 'expired' }, signal))
    assert.equal((await call('next', { runId })).status, 'job')
    time += question.remainingMs
    assert.equal((await call('reply', { ...late, jobId: 'expired' })).status, 'obsolete')
    await expired
    const canceled = assert.rejects(adviser.answer({ ...question, jobId: 'canceled' }, signal))
    assert.equal((await call('next', { runId })).status, 'job')
    if (client === 'Codex') {
      const stopping = connection.stop()
      assert.equal((await call('reply', { ...late, jobId: 'canceled' })).status, 'ended')
      assert.equal((await call('stop', { runId })).status, 'ended')
      assert.equal(await stopping, 'confirmed')
    }
    helper.stdin.end()
    await exited
    await canceled
    if (client === 'Claude Code') {
      assert.match(await lost, /disconnected/)
      assert.equal(await connection.stop(), 'unconfirmed')
    }
    console.log(client + ' simulated peer · 5 tools · 1 accepted · duplicate, stale and late rejected · '
      + (client === 'Codex' ? 'Stop confirmed' : 'disconnect unconfirmed'))
  } finally {
    connection.close()
    if (helper.exitCode === null) helper.kill()
  }
}

/** Exercise the terminal path with an invented session and a real local pipe. */
async function terminal() {
  const connection = await openAdviser({
    client: 'Codex', installationId: 'solo', title: 'Invented sample', changed() {}, ended() {},
  })
  const helper = spawn(process.execPath, [process.argv[2] ?? 'agent-helper/main.ts', ...connection.args, '--interactive'],
    { env: { TMPDIR: process.env.TMPDIR }, stdio: 'pipe' })
  const exited = once(helper, 'exit')
  const replies = createInterface({ input: helper.stdout })[Symbol.asyncIterator]()
  async function receive(status: string) {
    const next = await replies.next()
    if (next.done) throw Error('Unexpected helper disconnect.')
    const value = JSON.parse(next.value)
    assert.equal(value.status, status)
    return value
  }
  try {
    const pair = await receive('pairing')
    assert.ok(pair.peer === connection.state().peer)
    for (let i = 0; i < 20 && !connection.state().request; i++) {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.deepEqual(connection.state().request, { installationId: 'solo', mode: 'company' })
    const adviser = connection.approve(question.runId, () => true)
    await receive('approved')
    const answer = adviser.answer(question, new AbortController().signal)
    const { job } = await receive('job')
    assert.equal(job.jobId, question.jobId)
    helper.stdin.write(JSON.stringify({ jobId: job.jobId, text: late.text }) + '\r\n')
    await receive('accepted')
    assert.deepEqual(await answer, late)
    assert.equal(await connection.stop(), 'confirmed')
    await receive('ended')
    assert.equal((await exited)[0], 0)
    console.log('Terminal simulation · paired · approved · short reply accepted · Stop confirmed')
  } finally {
    connection.close()
    if (helper.exitCode === null) helper.kill()
  }
}

/** Simulate OS denials in disposable child processes only. */
async function permissionRetry() {
  const connection = await openAdviser({
    client: 'Codex', installationId: 'solo', title: 'Invented sample', changed() {}, ended() {},
  })
  const denial = `
    import net from 'node:net'
    import { syncBuiltinESMExports } from 'node:module'
    net.createConnection = address => {
      const socket = new net.Socket()
      const sent = process.argv.at(-1) === '--next'
      const error = Object.assign(new Error('private-path ' + address), { code: sent ? 'EACCES' : 'EPERM' })
      if (sent) socket.write = () => socket.destroy(error)
      queueMicrotask(() => sent ? socket.emit('connect') : socket.destroy(error))
      return socket
    }
    syncBuiltinESMExports()
  `
  async function run(flag: '--pair' | '--next', blocked: boolean) {
    const options = blocked ? ['--import', 'data:text/javascript,' + encodeURIComponent(denial)] : []
    const helper = spawn(process.execPath, [
      ...options, process.argv[2] ?? 'agent-helper/main.ts', ...connection.args, flag,
    ], { env: { TMPDIR: process.env.TMPDIR }, stdio: ['ignore', 'pipe', 'pipe'] })
    const [[exit], stdout, stderr] = await Promise.all([
      once(helper, 'close'), text(helper.stdout), text(helper.stderr),
    ])
    assert.equal(exit, blocked ? 1 : 0)
    assert.ok(!stderr && !stdout.includes('private-path') && !stdout.includes(connection.args[0]))
    return JSON.parse(stdout)
  }
  try {
    const blocked = await run('--pair', true)
    assert.equal(blocked.status, 'permission-denied')
    assert.equal(blocked.phase, 'connect')
    assert.equal(blocked.code, 'EPERM')
    assert.equal(blocked.retryable, true)
    assert.equal(connection.state().status, 'connecting')
    const paired = await run('--pair', false)
    assert.equal(paired.status, 'pairing')
    assert.equal(paired.peer, connection.state().peer)
    assert.equal(connection.state().status, 'pending')
    const interrupted = await run('--next', true)
    assert.equal(interrupted.status, 'permission-denied')
    assert.equal(interrupted.phase, 'exchange')
    assert.equal(interrupted.code, 'EACCES')
    assert.equal(interrupted.retryable, false)
    console.log('Codex simulation · EPERM · same prompt paired · approval pending · no replay after EACCES during write')
  } finally {
    connection.close()
  }
}

const timeout = setTimeout(() => { throw Error('Activity helper timed out.') }, 10000)
try {
  await exercise('Codex')
  await exercise('Claude Code')
  await terminal()
  await permissionRetry()
} finally { clearTimeout(timeout) }
