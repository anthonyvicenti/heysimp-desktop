import type { Duplex, Readable, Writable } from 'node:stream'
import { lineLimit, lines } from '../src/advisers/pipe.ts'
import { record } from '../src/advisers/session.ts'
import { commandFailure } from './command.ts'

type Result = Record<string, unknown>

/** Terminal alternative to MCP for a single session. The desktop still owns all grants and job deadlines. */
export function relay(
  socket: Duplex, input: Readable, output: Writable, onClose: (failed: boolean) => void,
  mode: 'interactive' | 'session' = 'interactive',
) {
  let connected = false
  let ready = false
  let closed = false
  let stopping = false
  let sequence = 0
  let runId: string | undefined
  let current: Result | undefined
  let replying = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const pending = new Map<number, (result: Result) => void>()

  function say(status: string, data?: object) {
    if (closed || output.destroyed) return
    if (output.writableLength > 2 * lineLimit) return finish(true)
    output.write(JSON.stringify({ status, ...data }) + '\n')
  }
  function finish(failed = false) {
    if (closed) return
    closed = true
    clearTimeout(timer)
    pending.clear()
    current = undefined
    unlisten()
    input.pause()
    socket.destroy()
    onClose(failed)
  }
  function lost() {
    say(stopping ? 'ended' : 'disconnected')
    finish(!stopping)
  }
  function call(tool: string, args: object, accept: (result: Result) => void) {
    if (closed || stopping) return
    pending.set(++sequence, accept)
    socket.write(JSON.stringify({ id: sequence, tool: 'activity_' + tool, args }) + '\n')
  }
  function stop() {
    if (stopping || closed) return
    clearTimeout(timer)
    current = undefined
    if (!runId) {
      say('ended')
      return finish()
    }
    call('stop', { runId }, lost)
    stopping = true
    timer = setTimeout(lost, 1500)
  }

  function request(installationId: string) {
    call('request', { installationId, mode: 'company' }, result => {
      if (result.status === 'pending') timer = setTimeout(() => request(installationId), 250)
      else if (result.status === 'approved' && typeof result.runId === 'string') {
        runId = result.runId
        say('approved')
        poll()
      } else lost()
    })
  }
  function poll() {
    // While an answer is being written, check for Stop or a superseding job.
    // The desktop returns busy without waiting when a job is already leased.
    call('next', { runId, waitMs: current ? 0 : 5000 }, result => {
      if (result.status === 'job' && record(result.job) && typeof result.job.jobId === 'string') {
        current = result.job
        say('job', { job: current })
      } else if (result.status === 'idle' || result.status === 'canceled') {
        current = undefined
      } else if (result.status !== 'busy') return lost()
      timer = setTimeout(poll, current || result.status === 'busy' ? 250 : 0)
    })
  }
  function blocked(job: Result) {
    if (mode === 'interactive') return say('blocked')
    const limit = job.kind === 'reaction' ? 'one sentence under 300 characters' : 'up to 2000 characters'
    say('blocked', {
      jobId: job.jobId,
      message: 'Send a corrected JSON line in this terminal with only jobId and nonempty text (' + limit + ').',
    })
  }
  function answer(value: unknown) {
    if (stopping || closed) return
    if (record(value) && value.stop === true && Object.keys(value).length === 1) return stop()
    const job = current
    if (!record(value) || !job || replying || value.jobId !== job.jobId) return say('obsolete')
    const kind = value.kind ?? 'answer'
    if (Object.keys(value).some(key => !['jobId', 'text', 'kind'].includes(key))
      || typeof value.text !== 'string' || !value.text.trim() || value.text.length > 2000
      || (kind !== 'answer' && kind !== 'insufficient')) return blocked(job)
    replying = true
    const { protocol, jobId, revision, snapshotId, questionId } = job
    call('reply', { protocol, runId, jobId, revision, snapshotId, questionId, kind, text: value.text }, result => {
      replying = false
      const status = result.status
      if (status !== 'accepted' && status !== 'obsolete' && status !== 'blocked') return lost()
      if (status === 'blocked') return current === job ? blocked(job) : say('obsolete')
      if (current === job) current = undefined
      say(status, { jobId })
    })
  }

  const unlisten = lines(input, answer, () => {
    if (mode === 'session' && current) return blocked(current)
    say('invalid-input')
    if (mode !== 'session') stop()
  })
  function inputClosed() {
    if (runId || stopping) return stop()
    say('input-closed', { message: mode === 'session'
      ? 'This terminal closed its input. Copy a fresh prompt from HeySimp and keep the same terminal open.'
      : 'This terminal closed its input. Copy a fresh prompt from HeySimp and use --pair.' })
    finish(true)
  }
  input.once('end', inputClosed).once('error', inputClosed)
  output.once('error', () => finish(true))
  socket.once('connect', () => { connected = true })
  socket.once('error', error => {
    if (mode !== 'session' || ready || stopping) return lost()
    const result = commandFailure(error, connected ? 'exchange' : 'connect')
    say(result.status, result)
    finish(true)
  }).once('close', lost)
  lines(socket, message => {
    if (!record(message)) return lost()
    if (!ready && message.ready === true) {
      ready = true
      return call('list', {}, result => {
        const item = Array.isArray(result.modules) && result.modules.length === 1 && result.modules[0]
        if (!record(item) || typeof item.installationId !== 'string' || typeof item.title !== 'string'
          || typeof result.peer !== 'string') return lost()
        say('pairing', { peer: result.peer, title: item.title })
        request(item.installationId)
      })
    }
    if (typeof message.id !== 'number' || !record(message.result)) return lost()
    const accept = pending.get(message.id)
    if (!accept) return lost()
    pending.delete(message.id)
    if (stopping && accept !== lost) return
    if (message.result.status === 'ended') return stopping ? lost() : stop()
    if (message.result.status === 'declined') {
      say('declined')
      return finish()
    }
    accept(message.result)
  }, lost)
  return stop
}
