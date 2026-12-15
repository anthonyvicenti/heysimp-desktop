import { PassThrough, type Duplex, type Readable, type Writable } from 'node:stream'
import { lineLimit } from '../src/advisers/pipe.ts'
import { commandFailure } from './command.ts'
import { relay } from './interactive.ts'
import { openPipe } from './mcp.ts'

type Terminal = Readable & { isTTY?: boolean; isRaw?: boolean; setRawMode?(enabled: boolean): unknown }

const PIPE_PROBE_MS = 25

/** The terminal belongs to this one foreground process. No shell, child
 * process, background listener or new command is used to answer a job. */
export function startSession(
  endpoint: string, input: Terminal, output: Writable, done: (failed: boolean) => void,
  connect: (endpoint: string, client: 'codex', protocol: 2) => Duplex = openPipe,
) {
  function reject(result: object) {
    output.write(JSON.stringify(result) + '\n')
    done(true)
  }
  const required = {
    status: 'terminal-required',
    message: 'Codex needs a terminal with writable input (tty=true). No connection was opened. Keep HeySimp open.',
  }
  // Check before touching the one-use proof. A closed stdin must never
  // consume the pairing request or masquerade as a user disconnect.
  if (!input.readable || input.readableEnded || input.destroyed) return reject(required)

  function begin(early: Buffer[] = []) {
    const wasRaw = !!input.isRaw
    let rawEnabled = false
    function restore() {
      if (!rawEnabled) return
      try { input.setRawMode?.(wasRaw) } catch { /* The terminal may already be gone. */ }
    }
    if (input.isTTY && typeof input.setRawMode === 'function') {
      try {
        // Best-effort: disable local echo and cooked-mode line limits when supported.
        // Windows ConPTY / Electron GUI runtimes may reject setRawMode even with a live console.
        input.setRawMode(true)
        rawEnabled = true
      } catch {
        rawEnabled = false
      }
    }
    let socket: Duplex
    try {
      socket = connect(endpoint, 'codex', 2)
    } catch (error) {
      restore()
      return reject(commandFailure(error, 'setup'))
    }
    const replies = new PassThrough()
    let length = 0
    const stop = relay(socket, replies, output, failed => {
      input.off('data', read).off('end', ended).off('error', ended).off('close', ended)
      input.pause()
      replies.destroy()
      restore()
      done(failed)
    }, 'session')
    function read(bytes: Buffer) {
      // Raw terminals deliver control keys as bytes, and Enter may be CR,
      // LF or CRLF. Empty lines are ignored by the bounded JSON reader.
      if (bytes.includes(3) || bytes.includes(4) || bytes.includes(26)) return stop()
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] === 13) bytes[i] = 10
        if (bytes[i] === 10) length = 0
        else if (++length > lineLimit) return stop()
      }
      replies.write(bytes)
    }
    function ended() { replies.end() }
    input.once('end', ended).once('error', ended).once('close', ended).on('data', read)
    for (const chunk of early) read(chunk)
  }

  if (input.isTTY) return begin()

  // Non-TTY stdin (e.g. Windows Codex piped exec_command): briefly verify the stream
  // stays open rather than immediately signaling EOF (/dev/null or NUL) before consuming
  // the one-use pairing proof.
  const buffered: Buffer[] = []
  let settled = false
  function cleanup() {
    clearTimeout(timer)
    input.off('data', onData).off('end', onClosed).off('close', onClosed).off('error', onClosed)
  }
  function onData(chunk: Buffer) {
    buffered.push(Buffer.from(chunk))
    if (settled) return
    settled = true
    cleanup()
    begin(buffered)
  }
  function onClosed() {
    if (settled) return
    settled = true
    cleanup()
    reject(required)
  }
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    cleanup()
    if (!input.readable || input.readableEnded || input.destroyed) return reject(required)
    begin(buffered)
  }, PIPE_PROBE_MS)
  input.once('end', onClosed).once('close', onClosed).once('error', onClosed).on('data', onData)
}
