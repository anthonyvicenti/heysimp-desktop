import { createConnection } from 'node:net'
import type { Readable } from 'node:stream'
import { adviserPipe, lineLimit, lines } from '../src/advisers/pipe.ts'
import { record } from '../src/advisers/session.ts'
import type { Command } from '../src/advisers/commands.ts'

// A reply is the only command that needs input. It accepts a finite pipe,
// never a long-running interactive terminal or sensitive text in argv.
async function readReply(input: Readable) {
  let bytes = Buffer.alloc(0)
  const timeout = setTimeout(() => input.destroy(Error('No reply supplied.')), 5000)
  try {
    for await (const chunk of input) {
      if (bytes.length + chunk.length > lineLimit / 2) return
      bytes = Buffer.concat([bytes, chunk])
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
    const value: unknown = JSON.parse(text)
    if (record(value) && typeof value.jobId === 'string' && typeof value.text === 'string') return value
  } catch {
    return
  } finally {
    clearTimeout(timeout)
  }
}

type Phase = 'setup' | 'connect' | 'exchange'
const uncertain = 'Delivery is unknown. Stop and check the activity in HeySimp. Do not repeat this command.'

// Only expose known system codes. Node errors can include private pipe names,
// profile paths or the contents of the failed operation.
export function commandFailure(error: unknown, phase: Phase, platform = process.platform) {
  const code = record(error) ? error.code : undefined
  if (code === 'EPERM' || code === 'EACCES') {
    const system = platform === 'win32' ? 'Windows' : 'This PC'
    const target = phase === 'setup' ? 'access to the HeySimp pairing file' : 'the HeySimp connection'
    const retryable = phase !== 'exchange'
    const help = retryable
      ? 'The command was not sent. If the sandbox blocked it, retry only with one-time approval. Stop if already approved.'
      : uncertain
    return { status: 'permission-denied', phase, code, retryable, message: `${system} blocked ${target} (${code}). ${help}` }
  }
  if (phase === 'setup' && code === 'ENOENT') {
    const account = platform === 'win32' ? 'Windows account' : 'user account'
    return {
      status: 'pairing-missing', phase, code, retryable: false,
      message: `Pairing data is missing from this profile. Check that HeySimp is open under the same ${account}.`,
    }
  }
  const known = ['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EBUSY', 'ENOTCONN']
  const messages = {
    setup: 'Could not prepare the HeySimp command. Check the copied prompt in HeySimp.',
    connect: 'Could not reach HeySimp on this PC. Check the activity. If it has ended, copy a fresh prompt.',
    exchange: uncertain,
  }
  return {
    status: 'unavailable', phase, retryable: false,
    ...(typeof code === 'string' && known.includes(code) && { code }),
    message: messages[phase],
  }
}

export async function command(endpoint: string, client: string, flag: string) {
  let phase: Phase = 'setup'
  try {
    if (client !== 'codex' && client !== 'claude' && client !== 'antigravity') throw Error('Unknown client.')
    let command: Command
    if (flag === '--reply') {
      const data = await readReply(process.stdin)
      if (!data) return { status: 'invalid-reply', message: 'Pipe one JSON reply with jobId and text to --reply.' }
      command = { action: 'reply', data }
    } else if (flag === '--pair') command = { action: 'pair' }
    else if (flag === '--next') command = { action: 'next' }
    else if (flag === '--stop') command = { action: 'stop' }
    else throw Error('Unknown command.')

    const pipe = adviserPipe(endpoint)
    const address = pipe.path()
    const hello = pipe.hello(client, flag !== '--pair')
    phase = 'connect'
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const socket = createConnection(address)
      let response: Record<string, unknown> | undefined
      function failed(error?: unknown) {
        reject(error)
        socket.destroy()
      }
      socket.setTimeout(21000, () => failed({ code: 'ETIMEDOUT' }))
      socket.once('error', failed)
      socket.once('close', () => response ? resolve(response) : failed())
      socket.once('connect', () => {
        // From this point delivery is uncertain. Never suggest replaying a reply.
        phase = 'exchange'
        socket.write(JSON.stringify({ hello, command }) + '\n')
      })
      lines(socket, result => {
        if (response || !record(result) || typeof result.status !== 'string') return failed()
        response = result
        socket.write('{"received":true}\n')
      }, failed)
    })
  } catch (error) {
    return commandFailure(error, phase)
  }
}
