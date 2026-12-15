import { randomBytes } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import { adviserSession, record, type AdviserOptions } from './session.ts'
import { adviserPipe, lineLimit, lines } from './pipe.ts'
import { isCommand, runCommand } from './commands.ts'
import { commandIdleMinutes, pairingMinutes } from './timing.ts'

export type { AdviserOptions, AdviserState, Client } from './session.ts'
export type AdviserConnection = Awaited<ReturnType<typeof openAdviser>>

/** One endpoint and one approved run. A chat can use one persistent stream
 * or make a series of authenticated short commands. */
export async function openAdviser(options: AdviserOptions) {
  const endpoint = randomBytes(12).toString('hex')
  const client = options.client === 'Claude Code' ? 'claude' : options.client === 'Antigravity' ? 'antigravity' : 'codex'
  const pipe = adviserPipe(endpoint)
  const channel = pipe.create()
  let timeoutMessage: string | undefined
  const session = adviserSession({
    ...options,
    ended: reason => options.ended(timeoutMessage ?? reason),
  })
  let commandPeer: string | undefined
  let socket: Socket | undefined
  let closed = false
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    socket?.destroy()
    server.close()
    session.close()
  }
  function expire() {
    if (closed) return
    timeoutMessage = commandPeer
      ? `The connection timed out after ${commandIdleMinutes} minutes of inactivity. Reconnect and copy a new prompt.`
      : `The pairing prompt timed out after ${pairingMinutes} minutes. Copy a fresh ${options.client} prompt to try again.`
    close()
  }
  function decline() {
    if (closed || session.state().status !== 'pending') return
    session.decline()
    if (!socket) return close()
    // Access is already denied. Let the connected helper read the decision
    // on its next poll, but do not depend on the helper for cleanup.
    clearTimeout(timeout)
    timeout = setTimeout(close, 1500)
  }
  // Only an authenticated command and its acknowledgement reset the deadline.
  function resetCommandIdle() {
    if (session.state().status === 'declined') return
    clearTimeout(timeout)
    timeout = setTimeout(expire, commandIdleMinutes * 60_000)
  }
  const server = createServer(peer => {
    if (socket || closed) return peer.destroy()
    socket = peer
    let connection: string | undefined
    let last = 0
    let outstanding = 0
    let processing = false
    let response: string | undefined
    function lost() {
      if (peer !== socket) return
      // Reject an unrecognised command without tearing down an already
      // paired session. A broken authenticated request invalidates the run.
      if (commandPeer && !processing) {
        socket = undefined
        peer.destroy()
      } else close()
    }
    peer.on('error', lost)
    peer.on('close', lost)
    peer.setTimeout(10000, lost)
    function send(data: object) {
      if (closed) return
      if (peer.writableLength > 2 * lineLimit) return close()
      peer.write(JSON.stringify(data) + '\n')
    }
    function received() {
      if (!commandPeer) return close()
      peer.setTimeout(0)
      socket = undefined
      peer.end()
      peer.destroySoon()
      if (response === 'ended' || response === 'declined') {
        const { runId } = session.state()
        if (runId) void session.call(commandPeer, 'activity_stop', { runId })
        close()
      } else {
        resetCommandIdle()
      }
    }
    lines(peer, value => {
      if (closed || socket !== peer) return
      if (!record(value)) return lost()
      if (processing) {
        if (!response || value.received !== true || Object.keys(value).length !== 1) return close()
        return received()
      }
      if (!connection && (commandPeer || 'command' in value)) {
        const { hello, command } = value
        if (Object.keys(value).length !== 2 || !record(hello) || !isCommand(command) ||
          (command.action === 'pair') !== (commandPeer === undefined) ||
          !channel.accept(hello, client, !!commandPeer)) return lost()
        processing = true
        peer.setTimeout(22000)
        resetCommandIdle()
        channel.renew()
        commandPeer ??= session.attach()
        void runCommand(session, options, commandPeer, command).then(result => {
          if (closed || peer !== socket) return
          response = result.status
          send(result)
        }, close)
        return
      }
      if (!connection) {
        // Protocol 2 is the single-session Codex terminal. Authenticate the
        // same hello and one-use proof as protocol 1. Legacy clients keep
        // their original run limits even if they use a persistent socket.
        const persistent = client === 'codex' && value.protocol === 2
        const hello = persistent ? { ...value, protocol: 1 } : value
        if (!channel.accept(hello, client)) return close()
        connection = session.attach(persistent)
        // The persistent stream is the connection. Its lifetime is independent
        // of the unused prompt deadline and the short-command idle timer.
        clearTimeout(timeout)
        peer.setTimeout(0)
        send({ ready: true })
        return
      }
      if (typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id <= last
        || typeof value.tool !== 'string' || Object.keys(value).length !== 3 || ++outstanding > 8) return close()
      last = value.id
      void session.call(connection, value.tool, value.args).then(result => {
        outstanding--
        send({ id: value.id, result })
      }, close)
    }, lost)
  })
  let timeout = setTimeout(expire, pairingMinutes * 60_000)
  server.once('close', channel.remove)
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(pipe.path(), () => {
        server.off('error', reject)
        server.on('error', close)
        resolve()
      })
    })
  } catch {
    close()
    throw Error('Private activity connection unavailable. Try local review.')
  }
  return {
    args: [endpoint, client], state: session.state, approve: session.approve, decline, stop: session.stop, close,
  }
}
