import { randomBytes } from 'node:crypto'
import type {
  ActivityMode, ActivityOperation, AdviserJob, AdviserPort, AdviserReply,
} from '../contracts/modules.ts'

export type Client = 'Codex' | 'Claude Code' | 'Antigravity'
export interface AdviserOptions {
  client: Client
  installationId: string
  title: string
  changed(): void
  ended(reason: string): void
  now?(): number
}

export interface AdviserState {
  status: 'connecting' | 'connected' | 'pending' | 'waiting' | 'ready' | 'declined' | 'ended'
  label: string
  persistent?: true
  peer?: string
  request?: { installationId: string; mode: ActivityMode }
  runId?: string
  remainingMs?: number
}

type Permission = (operation: ActivityOperation, fields: readonly string[]) => boolean
type Confirmation = 'confirmed' | 'unconfirmed'
type Work = {
  job: AdviserJob
  deadline: number
  leased: boolean
  finish(reply?: AdviserReply): void
}
export function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === 'object' && !Array.isArray(input)
}
const only = (input: object, keys: string[]) => Object.keys(input).every(key => keys.includes(key))
const id = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,160}$/.test(value)
const text = (value: unknown, max: number) => typeof value === 'string' && value.length <= max && !value.includes('\0')
const historyLimit = 4096

// Validate again at lease time. No raw captures or private context can hitch a ride on a typed object.
export function permitted(job: AdviserJob, allow: Permission): boolean {
  const fields = ['protocol', 'runId', 'jobId', 'snapshotId', 'revision', 'remainingMs', 'facts', 'rows', 'kind', 'context', 'extraContext', 'goal']
  if (job.protocol !== 1 || !id(job.jobId) || !id(job.snapshotId) || !Number.isSafeInteger(job.revision) || job.revision < 0
    || !Number.isSafeInteger(job.remainingMs) || job.remainingMs <= 0 || job.remainingMs > 30000
    || !record(job.facts) || Object.keys(job.facts).length > 32
    || !Object.entries(job.facts).every(([key, v]) => id(key) && (v === null || typeof v === 'boolean'
      || Number.isFinite(v) || text(v, 512)))) return false
  if (job.rows !== undefined && (!record(job.rows) || Object.keys(job.rows).length > 8
    || !Object.entries(job.rows).every(([key, row]) => id(key) && Array.isArray(row) && row.length <= 16
      && row.every(item => item === null || text(item, 120))))) return false
  if (job.kind === 'question') {
    if (!only(job, [...fields, 'question', 'questionId', 'replyTo']) || !id(job.questionId)
      || !text(job.question, 1000) || !job.question.trim() || (job.replyTo !== undefined && !id(job.replyTo))) return false
  } else if (job.kind !== 'reaction' || !id(job.occurrenceId)
    || !only(job, [...fields, 'occurrenceId', 'ruleId', 'ruleIds', 'sampleLine'])
    || (job.ruleId !== undefined && !id(job.ruleId))
    || (job.ruleIds !== undefined && (!Array.isArray(job.ruleIds) || job.ruleIds.length > 32 || !job.ruleIds.every(id)))
    || (job.sampleLine !== undefined && !text(job.sampleLine, 480))) return false
  try {
    return allow('facts', [...Object.keys(job.facts), ...Object.keys(job.rows ?? {})])
      && (job.context === undefined || (text(job.context, 2048) && allow('facts', ['context'])))
      && (job.extraContext === undefined || (text(job.extraContext, 1024) && allow('facts', ['context'])))
      && (job.goal === undefined || (text(job.goal, 300) && allow('questions', ['goal'])))
      && (job.kind !== 'question' || allow('questions', ['question']))
      && Buffer.byteLength(JSON.stringify(job)) <= 48 * 1024
  } catch { return false }
}

export function replyFor(job: AdviserJob, result: Record<string, unknown>): result is Record<string, unknown> & AdviserReply {
  return only(result, ['protocol', 'runId', 'jobId', 'snapshotId', 'revision', 'questionId', 'kind', 'text'])
    && result.protocol === 1 && result.runId === job.runId && result.jobId === job.jobId
    && result.snapshotId === job.snapshotId && result.revision === job.revision
    && result.questionId === (job.kind === 'question' ? job.questionId : undefined)
    && (result.kind === 'answer' || (job.kind === 'question' && result.kind === 'insufficient'))
    && typeof result.text === 'string' && !!result.text.trim() && text(result.text, job.kind === 'reaction' ? 300 : 2000)
    && (job.kind === 'question' || !/[\r\n]|[.!?]\s+\S/.test(result.text))
}

export function adviserSession(options: AdviserOptions) {
  const now = options.now ?? (() => performance.now())
  const { installationId, title, changed } = options
  let peer: string | undefined
  let persistent = false
  let lastJob = 0
  let request: AdviserState['request']
  let current: Work | undefined
  let runId: string | undefined
  let polling = false
  let denied = false
  let ended = false
  let acknowledged = false
  let disconnect = false
  let allow: Permission = () => false
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let wake: (() => void) | undefined
  let acknowledge: ((confirmation: Confirmation) => void) | undefined
  const seen = new Set<string>()
  const accepted = new Set<string>()
  function claimJob(jobId: string) {
    // The module controller numbers its jobs in order. Keep one watermark
    // for a long Codex session so an old ID can never be issued again.
    if (persistent && /^job-[1-9][0-9]*$/.test(jobId)) {
      const number = Number(jobId.slice(4))
      if (!Number.isSafeInteger(number) || number <= lastJob) return false
      lastJob = number
      return true
    }
    if (seen.has(jobId) || seen.size >= historyLimit) return false
    seen.add(jobId)
    return true
  }
  function state(): AdviserState {
    const status = ended ? 'ended' : denied ? 'declined' : !peer ? 'connecting'
      : runId ? polling ? 'ready' : 'waiting' : request ? 'pending' : 'connected'
    const labels = {
      connecting: 'Open the helper in your chosen session.', connected: 'Compare the code and request this activity.',
      pending: 'Waiting for your approval.', waiting: 'Waiting for ' + options.client + '. If your chat paused, ask it to continue the HeySimp activity.',
      ready: 'Agent is checking for work.', declined: 'Request declined. Disconnect to choose again.',
      ended: disconnect ? 'Agent disconnected. Start a new run or choose local review.' : 'Activity ended.',
    }
    return {
      status, label: persistent && (status === 'ready' || status === 'waiting')
        ? current ? `Waiting for ${options.client}. If the chat paused, ask it to continue the HeySimp session.`
          : `${options.client} connected. Press Stop to disconnect.`
        : labels[status], peer, runId,
      ...(persistent && { persistent: true }),
      ...(request && !runId && !ended && { request: { ...request } }),
      ...(current && { remainingMs: Math.max(0, Math.floor(current.deadline - now())) }),
    }
  }
  function end(remote?: string) {
    if (ended) return
    ended = true
    request = undefined
    clearTimeout(pollTimer)
    current?.finish()
    wake?.()
    if (remote) options.ended(remote)
    changed()
  }

  function approve(idOfRun: string, allowed: Permission): AdviserPort {
    if (!request || !peer || ended || runId || !id(idOfRun)) throw Error('Request this activity again.')
    runId = idOfRun
    request = undefined
    allow = allowed
    wake?.()
    changed()
    return {
      async answer(input, signal) {
        const job = structuredClone(input)
        if (ended || signal.aborted || job.runId !== runId || !permitted(job, allow)
          || (current?.job.kind === 'question' && job.kind === 'reaction') || !claimJob(job.jobId)) {
          throw Error('This adviser job is unavailable.')
        }
        current?.finish()
        return new Promise<AdviserReply>((resolve, reject) => {
          const cancel = () => task.finish()
          const timer = setTimeout(cancel, job.remainingMs)
          const task: Work = {
            job, deadline: now() + job.remainingMs, leased: false,
            finish(reply) {
              if (task !== current) return
              current = undefined
              clearTimeout(timer)
              signal.removeEventListener('abort', cancel)
              if (reply) resolve(reply)
              else reject(Error('The request ended or expired.'))
              changed()
            },
          }
          current = task
          signal.addEventListener('abort', cancel, { once: true })
          wake?.()
          changed()
        })
      },
    }
  }

  function waitForChange(wait: number) {
    return new Promise<void>(resolve => {
      const timer = setTimeout(() => wake?.(), wait)
      wake = () => { clearTimeout(timer); wake = undefined; resolve() }
    })
  }

  async function next(wait: number) {
    if (wake) return { status: 'busy' }
    if (!polling) {
      polling = true
      changed()
    }
    clearTimeout(pollTimer)
    pollTimer = setTimeout(() => { polling = false; changed() }, wait + 5000)
    if (current?.leased) return { status: 'busy' }
    if (!current && wait > 0) await waitForChange(wait)
    if (ended) return { status: 'ended' }
    if (!current || current.leased) return { status: 'idle' }
    const remainingMs = Math.floor(current.deadline - now())
    if (remainingMs <= 0 || !permitted(current.job, allow)) {
      current.finish()
      return { status: 'canceled' }
    }
    current.leased = true
    return { status: 'job', job: { ...current.job, remainingMs } }
  }

  async function call(connection: string, tool: string, args: unknown): Promise<unknown> {
    const blocked = { status: 'blocked' }
    if (!peer || connection !== peer || disconnect || !record(args)) return blocked
    if (tool === 'activity_stop') {
      if (!runId || args.runId !== runId || !only(args, ['runId'])) return blocked
      acknowledged = true
      acknowledge?.('confirmed')
      end('Stopped by the selected agent.')
      return { status: 'ended' }
    }
    if (ended || denied) return { status: denied ? 'declined' : 'ended' }
    if (tool === 'activity_list' && only(args, [])) {
      return { peer, modules: [{ installationId, title }], status: state().status }
    }
    if (tool === 'activity_request') {
      if (args.installationId !== installationId || !only(args, ['installationId', 'mode'])
        || (args.mode !== 'active' && args.mode !== 'company' && args.mode !== 'quiet' && args.mode !== 'review')) return blocked
      if (runId) return { status: 'approved', runId }
      if (!request) {
        request = { installationId, mode: args.mode }
        changed()
      }
      return { status: 'pending' }
    }
    if (!runId || args.runId !== runId) return blocked
    if (tool === 'activity_next') {
      if (!only(args, ['runId', 'waitMs'])) return blocked
      const wait = args.waitMs ?? 1000
      return typeof wait === 'number' && Number.isInteger(wait) && wait >= 0 && wait <= 5000 ? next(wait) : blocked
    }
    if (tool === 'activity_reply') {
      if (typeof args.jobId === 'string' && accepted.has(args.jobId)) return { status: 'duplicate' }
      if (!current?.leased || args.jobId !== current.job.jobId) return { status: 'obsolete' }
      if (current.deadline <= now() || !permitted(current.job, allow)) {
        current.finish()
        return { status: 'obsolete' }
      }
      if (!replyFor(current.job, args)) return blocked
      // Older accepted replies still fail the active lease check as obsolete.
      if (accepted.size >= historyLimit) {
        const oldest = accepted.values().next().value
        if (oldest !== undefined) accepted.delete(oldest)
      }
      accepted.add(args.jobId)
      current.finish(args)
      return { status: 'accepted' }
    }
    return blocked
  }

  return {
    attach(stream = false) {
      if (peer || ended) throw Error('Open a new connection.')
      persistent = stream && options.client === 'Codex'
      peer = randomBytes(4).toString('hex')
      changed()
      return peer
    },
    state, approve, call,
    waitForApproval() {
      if (request && !runId && !wake && !ended) return waitForChange(10000)
    },
    // Fresh command processes don't retain job metadata. Only expand replies
    // for the exact job still leased to the paired session. call() rechecks
    // the deadline, route, revision and answer constraints before delivery.
    async shortReply(connection: string, value: Record<string, unknown>) {
      if (!only(value, ['jobId', 'text', 'kind'])) return { status: 'blocked' }
      if (!current?.leased || current.job.jobId !== value.jobId) return { status: 'obsolete' }
      const { protocol, runId, jobId, revision, snapshotId } = current.job
      const questionId = current.job.kind === 'question' ? current.job.questionId : undefined
      return call(connection, 'activity_reply', {
        protocol, runId, jobId, revision, snapshotId, questionId, kind: value.kind ?? 'answer', text: value.text,
      })
    },
    decline() {
      if (!request || ended || runId) return
      request = undefined
      denied = true
      wake?.()
      changed()
    },
    async stop(): Promise<Confirmation> {
      end()
      if (!runId || acknowledged) return 'confirmed'
      if (disconnect) return 'unconfirmed'
      acknowledge?.('unconfirmed')
      return new Promise(resolve => {
        const timer = setTimeout(() => acknowledge?.('unconfirmed'), 1000)
        acknowledge = result => { clearTimeout(timer); acknowledge = undefined; resolve(result) }
      })
    },
    close() {
      disconnect = true
      acknowledge?.('unconfirmed')
      const reason = peer && !runId
        ? 'Pairing ended before access was granted. Copy a fresh prompt to reconnect.'
        : 'Agent disconnected. Start a new run or choose local review.'
      end(denied ? undefined : reason)
    },
  }
}
