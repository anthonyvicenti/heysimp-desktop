import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { Server, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { openAdviser } from './index.ts'
import { adviserPipe } from './pipe.ts'

const endpoint = 'a'.repeat(24)
function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'hs-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('a Windows named pipe accepts the matching client and local proof only once', t => {
  const root = scratch(t)
  const pipe = adviserPipe(endpoint, true, root)
  const other = adviserPipe('b'.repeat(24), true, root)
  assert.equal(pipe.path(), '\\\\.\\pipe\\heysimp-activity-' + endpoint)
  for (const invalid of ['../', 'a'.repeat(25), '\\\\other\\pipe\\test', 'g'.repeat(24)]) {
    assert.throws(() => adviserPipe(invalid, true, root))
  }
  const channel = pipe.create()
  const second = other.create()
  const message = pipe.hello('codex')
  assert.equal(channel.accept({ hello: 'codex', protocol: 1 }, 'codex'), false)
  assert.equal(channel.accept(other.hello('codex'), 'codex'), false)
  assert.equal(channel.accept(message, 'claude'), false)
  assert.equal(channel.accept({ ...message, extra: true }, 'codex'), false)
  assert.equal(channel.accept(message, 'codex'), true)
  assert.equal(channel.accept(message, 'codex'), false)
  assert.throws(() => pipe.hello('codex'))
  channel.remove()
  assert.equal(existsSync(join(root, 'hs-' + endpoint)), false)
  second.remove()
  assert.throws(() => other.hello('codex'))
})

for (const windows of [true, false]) {
  test('a short command requires the next private proof and cannot reuse one on ' + (windows ? 'Windows' : 'Unix'), t => {
    const root = scratch(t)
    const pipe = adviserPipe(endpoint, windows, root)
    const channel = pipe.create()
    const first = pipe.hello('codex')
    assert.equal(channel.accept(first, 'codex'), true)
    channel.renew()
    assert.equal(channel.accept(first, 'codex', true), false)
    const second = pipe.hello('codex', true)
    assert.equal(channel.accept(second, 'claude', true), false)
    assert.equal(channel.accept(second, 'codex', true), true)
    channel.renew()
    assert.equal(channel.accept(second, 'codex', true), false)
    assert.equal(channel.accept(pipe.hello('codex', true), 'codex', true), true)
    channel.remove()
    assert.equal(existsSync(join(root, 'hs-' + endpoint)), false)
  })
}

test('Windows refuses absent or malformed proof files and never removes unrelated files', t => {
  const root = scratch(t)
  const pipe = adviserPipe(endpoint, true, root)
  assert.throws(() => pipe.hello('codex'))
  const channel = pipe.create()
  const folder = join(root, 'hs-' + endpoint)
  writeFileSync(join(folder, 'proof'), 'short')
  assert.throws(() => pipe.hello('codex'))
  const keep = join(folder, 'keep')
  writeFileSync(keep, '')
  channel.remove()
  assert.ok(existsSync(keep))
  assert.equal(existsSync(join(folder, 'proof')), false)
})

test('Unix keeps the original hello and requires an owner-only socket folder', { skip: !process.getuid }, t => {
  const root = scratch(t)
  const pipe = adviserPipe(endpoint, false, root)
  const channel = pipe.create()
  const folder = join(root, 'hs-' + endpoint)
  assert.equal(pipe.path(), join(folder, 'agent'))
  assert.deepEqual(pipe.hello('claude'), { hello: 'claude', protocol: 1 })
  assert.equal(channel.accept(pipe.hello('claude'), 'claude'), true)
  assert.equal(channel.accept({ ...pipe.hello('claude'), extra: true }, 'claude'), false)
  chmodSync(folder, 0o755)
  assert.throws(() => pipe.path())
  channel.remove()
  assert.equal(existsSync(folder), false)
})

// Exercise host timers with a local stand-in. agent-helper/smoke.ts owns the real IPC test.
async function waiting(t: TestContext, client: 'Codex' | 'Claude Code' = 'Codex') {
  let listener!: Server
  t.mock.method(Server.prototype, 'listen', function (this: Server, address: string, ready: () => void) {
    assert.equal(typeof address, 'string')
    listener = this
    ready()
    return this
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const losses: string[] = []
  const connection = await openAdviser({
    installationId: 'sample', client, title: 'Example', changed() {}, ended: reason => losses.push(reason),
  })
  t.after(connection.close)
  return { connection, listener, losses }
}

test('an unused prompt expires visibly after ten minutes even without a peer', async t => {
  const { connection, losses } = await waiting(t)
  t.mock.timers.tick(599_999)
  assert.equal(connection.state().status, 'connecting')
  t.mock.timers.tick(1)
  assert.equal(connection.state().status, 'ended')
  assert.match(losses[0], /pairing prompt timed out after 10 minutes.*fresh Codex prompt/)
  connection.close()
  assert.equal(losses.length, 1)
})

test('an unauthenticated socket cannot extend the pairing deadline', async t => {
  const { connection, listener, losses } = await waiting(t)
  t.mock.timers.tick(599_999)
  const peer = new Socket()
  listener.emit('connection', peer)
  t.mock.timers.tick(1)
  assert.equal(connection.state().status, 'ended')
  assert.equal(peer.destroyed, true)
  assert.match(losses[0], /timed out/)
})

test('late pairing starts a fresh two-minute idle limit that an invalid command cannot extend', async t => {
  const { connection, listener, losses } = await waiting(t)
  t.mock.timers.tick(599_999)
  const peer = new Socket()
  t.mock.method(peer, 'write', () => true)
  listener.emit('connection', peer)
  const hello = adviserPipe(connection.args[0]).hello('codex')
  peer.emit('data', Buffer.from(JSON.stringify({ hello, command: { action: 'pair' } }) + '\n'))
  await setImmediate()
  t.mock.timers.tick(100)
  assert.equal(connection.state().status, 'pending')
  assert.equal(connection.state().persistent, undefined)
  peer.emit('data', Buffer.from('{"received":true}\n'))
  t.mock.timers.tick(119_999)
  assert.equal(connection.state().status, 'pending')
  const other = new Socket()
  listener.emit('connection', other)
  other.emit('data', Buffer.from('{"hello":{},"command":{"action":"next"}}\n'))
  assert.equal(other.destroyed, true)
  assert.equal(connection.state().status, 'pending')
  t.mock.timers.tick(1)
  assert.equal(connection.state().status, 'ended')
  assert.match(losses[0], /connection timed out after 2 minutes of inactivity/)
  assert.equal(losses.length, 1)
})

test('legacy Codex streams keep the original activity limits', async t => {
  const { connection, listener } = await waiting(t)
  const peer = new Socket()
  t.mock.method(peer, 'write', () => true)
  listener.emit('connection', peer)
  const hello = adviserPipe(connection.args[0]).hello('codex')
  peer.emit('data', Buffer.from(JSON.stringify(hello) + '\n'))
  assert.equal(connection.state().status, 'connected')
  assert.equal(connection.state().persistent, undefined)
})

for (const mode of ['short command', 'Claude Code', 'extra field', 'wrong client', 'unknown version']) {
  test('session pairing rejects invalid handshakes with ' + mode, async t => {
    const { connection, listener } = await waiting(t, mode === 'Claude Code' ? 'Claude Code' : 'Codex')
    const peer = new Socket()
    t.mock.method(peer, 'write', () => true)
    listener.emit('connection', peer)
    const client = mode === 'wrong client' ? 'claude' : connection.args[1]
    const hello = {
      ...adviserPipe(connection.args[0]).hello(client),
      protocol: mode === 'unknown version' ? 3 : 2,
      ...(mode === 'extra field' && { extra: true }),
    }
    const input = mode === 'short command' ? { hello, command: { action: 'pair' } } : hello
    peer.emit('data', Buffer.from(JSON.stringify(input) + '\n'))
    assert.equal(connection.state().status, 'ended')
    assert.equal(connection.state().peer, undefined)
    assert.equal(connection.state().persistent, undefined)
    assert.equal(peer.destroyed, true)
  })
}

async function persistent(t: TestContext) {
  const { connection, listener, losses } = await waiting(t)
  const peer = new Socket()
  const messages: unknown[] = []
  t.mock.method(peer, 'write', (line: string) => {
    messages.push(JSON.parse(line))
    return true
  })
  listener.emit('connection', peer)
  const send = (data: unknown) => peer.emit('data', Buffer.from(JSON.stringify(data) + '\n'))
  send({ ...adviserPipe(connection.args[0]).hello('codex'), protocol: 2 })
  assert.equal(connection.state().persistent, true)
  assert.deepEqual(messages.pop(), { ready: true })
  let id = 0
  async function call(tool: string, args: object) {
    send({ id: ++id, tool: 'activity_' + tool, args })
    await setImmediate()
    return messages.pop()
  }
  const request = () => call('request', { installationId: 'sample', mode: 'company' })
  assert.deepEqual(await request(), { id: 1, result: { status: 'pending' } })
  return { connection, losses, peer, call, request }
}

test('a persistent peer can wait through review and idle after approval without reconnecting', async t => {
  const { connection, losses, peer, call, request } = await persistent(t)
  t.mock.timers.tick(1_800_000)
  assert.equal(connection.state().status, 'pending')
  assert.deepEqual(await call('next', { runId: 'sample', waitMs: 0 }), { id: 2, result: { status: 'blocked' } })
  connection.approve('sample', () => true)
  t.mock.timers.tick(3_600_000)
  assert.deepEqual(await request(), { id: 3, result: { status: 'approved', runId: 'sample' } })
  assert.deepEqual(await call('next', { runId: 'sample', waitMs: 0 }), { id: 4, result: { status: 'idle' } })
  assert.deepEqual(losses, [])
  connection.close()
  assert.equal(peer.destroyed, true)
})

test('a persistent peer sees the decline and cannot keep the connection alive or request access again', async t => {
  const { connection, losses, peer, request } = await persistent(t)
  connection.decline()
  assert.equal(connection.state().status, 'declined')
  assert.throws(() => connection.approve('sample', () => true))
  t.mock.timers.tick(250)
  assert.deepEqual(await request(), { id: 2, result: { status: 'declined' } })
  t.mock.timers.tick(1250)
  assert.equal(peer.destroyed, true)
  assert.deepEqual(losses, [])
})

test('declining bounds cleanup even if a connected helper never checks its request again', async t => {
  const { connection, losses, peer } = await persistent(t)
  connection.decline()
  t.mock.timers.tick(1500)
  assert.equal(peer.destroyed, true)
  assert.deepEqual(losses, [])
})

test('a helper that disconnects before hello ends the wait exactly once', async t => {
  const { connection, listener, losses } = await waiting(t)
  const peer = new Socket()
  listener.emit('connection', peer)
  peer.emit('close')
  assert.equal(connection.state().status, 'ended')
  assert.equal(connection.state().peer, undefined)
  assert.match(losses[0], /disconnected/)
  t.mock.timers.tick(600_000)
  assert.equal(losses.length, 1)
})
