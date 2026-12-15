import { isKnownDestination, type Activity, type ActivityEvent, type ConnectorHandle } from '../contracts/index.ts'

export type Run = Omit<Exclude<Activity, { status: 'idle' }>, 'status'> & { expiresAt: number }
export type Intake = 'inactive' | 'invalid' | 'expired' | 'duplicate' | 'busy' | 'quiet' | 'pending' | 'status'
export const limits = { occurrences: 4096, pending: 16, facts: 32, field: 512, lifetime: 86_400_000 } as const

interface Options {
  now(): number
  allowed(run: Run): boolean
  publish(state: Activity): void
  schedule?(end: () => void, delayMs: number): () => void
  status?(event: ActivityEvent): void
  update(event: ActivityEvent, signal: AbortSignal): Promise<string | undefined>
  deliver(event: ActivityEvent, text: string, signal: AbortSignal): void
  question?(event: ActivityEvent, signal: AbortSignal): void
  answer?(event: ActivityEvent, text: string, signal: AbortSignal): void
}

function schedule(end: () => void, delay: number) {
  const timer = setTimeout(end, delay)
  return () => clearTimeout(timer)
}

const short = (x: unknown) => typeof x === 'string' && !!x.trim() && x.length <= 160

function valid(event: ActivityEvent) {
  return short(event.id) && ['update', 'observation', 'question', 'status'].includes(event.kind)
    && Number.isSafeInteger(event.time) && Number.isSafeInteger(event.expiresAt)
    && event.time >= 0 && event.expiresAt > event.time && event.facts && typeof event.facts === 'object'
    && !Array.isArray(event.facts) && Object.keys(event.facts).length <= limits.facts
    && Object.entries(event.facts).every(([k,v]) => short(k) && (typeof v === 'string' ? v.length <= limits.field
      : typeof v === 'boolean' || Number.isFinite(v)))
}

/** One controller per active source. No background listener is created on construction. */
export function createActivity(options: Options) {
  const later = options.schedule ?? schedule
  let state: Activity = { status: 'idle' }
  let run: Run | undefined
  let handle: ConnectorHandle | undefined
  let cancelEnd: (() => void) | undefined
  let starting = false
  let lastId: string | undefined
  const seen = new Set<string>()
  const pending = new Map<string, { event: ActivityEvent; owner: AbortController; cancel(): void }>()
  function publish(next: Activity) {
    state = next
    options.publish(structuredClone(state))
  }
  function allowed(current: Run) {
    try { return options.now() < current.expiresAt && options.allowed(current) }
    catch { return false }
  }
  function discard(id: string) {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    entry.cancel()
    entry.owner.abort()
  }
  async function stop(id: string) {
    if (!handle || state.status === 'idle' || state.status === 'stopping' || state.runId !== id) return
    const link = handle
    run = undefined
    cancelEnd?.()
    cancelEnd = undefined
    seen.clear()
    publish({ ...state, status: 'stopping' })
    for (const key of pending.keys()) discard(key)
    let cancel: (() => void) | undefined
    let confirmed = false
    try {
      const deadline = new Promise<'unconfirmed'>(resolve => { cancel = later(() => resolve('unconfirmed'), 1500) })
      confirmed = await Promise.race([link.stop(), deadline]) === 'confirmed'
    } catch {
      // Contact loss proves only that our own delivery has ended.
    } finally { cancel?.() }
    if (!confirmed) return publish({ ...state, status: 'unconfirmed' })
    handle = undefined
    publish({ status: 'idle' })
  }
  function start(input: Run, open: () => ConnectorHandle) {
    if (starting || state.status !== 'idle' || !input || !short(input.runId) || input.runId === lastId
      || !short(input.source) || !short(input.owner) || !short(input.end)
      || !isKnownDestination(input.destination) || !Number.isSafeInteger(input.expiresAt)
      || input.expiresAt - options.now() > limits.lifetime || !allowed(input)) return false
    const current = structuredClone(input)
    starting = true
    try {
      const link = open()
      if (link.runId !== current.runId || !allowed(current)) {
        void link.stop().catch(() => {})
        return false
      }
      run = current
      lastId = current.runId
      handle = link
      cancelEnd = later(() => { void stop(current.runId) }, current.expiresAt - options.now())
      const { runId, source, destination, owner, end } = current
      publish({ status: 'running', runId, source, destination, owner, end })
      return true
    } finally { starting = false }
  }
  function live(current: Run, event: ActivityEvent) {
    if (run !== current || pending.get(event.id)?.event !== event) return false
    if (!allowed(current)) { void stop(current.runId); return false }
    return options.now() < event.expiresAt
  }
  async function react(current: Run, event: ActivityEvent, signal: AbortSignal) {
    try {
      const text = await options.update(event, signal)
      if (text?.trim() && live(current, event)) options.deliver(event, text, signal)
    } catch {
      // A failed optional reaction never retries or affects a personal conversation.
    } finally {
      if (pending.get(event.id)?.event === event) {
        pending.get(event.id)?.cancel()
        pending.delete(event.id)
      }
    }
  }
  function receive(input: ActivityEvent): Intake {
    const current = run
    if (!current) return 'inactive'
    if (!allowed(current)) { void stop(current.runId); return 'inactive' }
    if (!input || input.runId !== current.runId || input.source !== current.source || !valid(input)) return 'invalid'
    const now = options.now()
    if (input.time > now || now >= input.expiresAt) return 'expired'
    if (seen.has(input.id)) return 'duplicate'
    if (seen.size >= limits.occurrences) return 'busy'
    seen.add(input.id)
    if (input.kind === 'observation') return 'quiet'
    const event = structuredClone(input)
    if (event.kind === 'status') { options.status?.(event); return 'status' }
    if (pending.size >= limits.pending) return 'busy'
    const owner = new AbortController()
    const cancel = later(() => discard(event.id), Math.min(event.expiresAt, current.expiresAt) - now)
    pending.set(event.id, { event, owner, cancel })
    if (event.kind === 'question') options.question?.(event, owner.signal)
    else void react(current, event, owner.signal)
    return 'pending'
  }
  function answer(runId: string, id: string, text: string) {
    const entry = pending.get(id)
    if (!run || run.runId !== runId || !entry || entry.event.kind !== 'question' || !options.answer
      || !text.trim() || !live(run, entry.event)) return false
    pending.delete(id)
    entry.cancel()
    options.answer(entry.event, text, entry.owner.signal)
    return true
  }
  return {
    start, receive, stop, answer, state: () => structuredClone(state),
    get pending() { return pending.size },
    get retained() { return seen.size },
  }
}
