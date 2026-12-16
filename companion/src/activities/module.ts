import type {
  ActivityMode, ActivityOperation, ActivitySnapshot, AdviserJob, AdviserPort, AdviserReply, Candidate,
  FieldSpec, ModuleAction, ModulePlan, ReaderInput, RunView,
} from '../contracts/modules.ts'
import { activityAudio, schedule, type DeliverActivity, type Schedule } from '../audio/activity.ts'
import { initialEvidence, observe, correctObservation } from './evidence.ts'
import { sampleAnswer } from './sample.ts'

export * from './evidence.ts'
export { sampleAnswer }
type Confirmation = 'confirmed' | 'unconfirmed'
export interface DesktopPersona {
  readonly name: string
  readonly personality?: string
  readonly speakingStyle?: string
  readonly userName?: string
}

export interface DirectAskResult {
  readonly status: 'answered' | 'no-board' | 'unavailable'
  readonly answer?: string
  readonly reason?: string
}

export interface FrameMeta {
  readonly extraContext?: string
  readonly notes?: readonly string[]
}

export interface ModuleRunOptions {
  plan: ModulePlan
  installationId: string
  runId: string
  source: string
  sourceId: string
  generation: number
  input: ReaderInput
  mode: ActivityMode
  muted?: boolean
  goal: string
  now(): number
  changed(): void
  schedule?: Schedule
  /** Must approve the whole operation, including all fields, at dispatch and delivery. */
  allowed?(operation: ActivityOperation, fields: readonly string[]): boolean
  adviser?: AdviserPort
  /** Terminal agents need time to read and answer the pinned question. */
  externalAdviser?: boolean
  /** When running offline without an AI model, speak matched rules' sampleLine directly instead of fallback text. */
  offlineRuleLines?: boolean
  /** True for runs that last until Stop (offline local connectors or persistent sessions) without a 4096-event cap. */
  unlimited?: boolean
  /** Only a host-approved, connected adviser can use a session lifetime. */
  untilDisconnect?: AbortSignal
  /** Optional live source metadata (e.g. from a connector). Prefer passing via `receive(frame, meta)` so rejected frames never mutate it. */
  extraContext?(): string | undefined
  /** Optional local reference notes emitted by a standalone connector (shown in Details & notes). */
  extraNotes?(): readonly string[] | undefined
  /** Optional active desktop companion persona injected into external advisers during Focus Mode. */
  persona?(): DesktopPersona | null | undefined
  /** Optional between-sessions / recent-round context (e.g. summary of the round that just ended). */
  lobbyContext?(): string | undefined
  /** Discard any short-lived local observations after a correction or capture interruption. */
  resetReader?(): void
  replyLimit?: number
  deliver?: DeliverActivity
  release?(): void | Confirmation | Promise<Confirmation>
}

type Moment = {
  id: string
  rule: string
  rules: readonly string[]
  snapshot: ActivitySnapshot
  caption: string
  board?: true
}
type DecisionLog = { reason: string; revision: number; matched: string[] }
const refMatches = (a: ActivitySnapshot | undefined, b: { snapshotId: string; revision: number }) =>
  a?.snapshotId === b.snapshotId && a.revision === b.revision

const isLiveMode = (mode: ActivityMode) => mode === 'active' || mode === 'company'
const LEGACY_VOLATILE_FIELDS = new Set(['secondsLeft', 'clock', 'timeLeft', 'elapsedSec'])

function buildVolatileSet(fields: Readonly<Record<string, FieldSpec>>): ReadonlySet<string> {
  const declared = Object.entries(fields)
    .filter(([, spec]) => spec.volatile === true)
    .map(([key]) => key)
  if (declared.length > 0) return new Set(declared)
  return LEGACY_VOLATILE_FIELDS
}

function buildFactOrder(fields: Readonly<Record<string, FieldSpec>>): readonly string[] {
  const entries = Object.entries(fields).map(([key, spec], index) => ({
    key,
    priority: spec.hudPriority ?? 100,
    volatile: spec.volatile === true,
    index,
  }))
  entries.sort((a, b) => a.priority - b.priority || Number(a.volatile) - Number(b.volatile) || a.index - b.index)
  return entries.map((e) => e.key)
}

function buildFactLabels(fields: Readonly<Record<string, FieldSpec>>): Readonly<Record<string, string>> | undefined {
  const out: Record<string, string> = {}
  let count = 0
  for (const [key, spec] of Object.entries(fields)) {
    if (spec.label?.trim()) {
      out[key] = spec.label.trim()
      count++
    }
  }
  return count > 0 ? out : undefined
}

function boardFingerprint(snapshot: ActivitySnapshot | undefined, volatileFields: ReadonlySet<string>) {
  if (!snapshot) return ''
  const stableFacts: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(snapshot.facts)) {
    if (!volatileFields.has(key)) stableFacts[key] = value
  }
  return JSON.stringify({ facts: stableFacts, rows: snapshot.rows })
}

const defaultSchedule: Schedule = (fn, ms) => {
  const timer = setTimeout(fn, ms)
  if (typeof timer === 'object' && timer && 'unref' in timer && typeof timer.unref === 'function') timer.unref()
  return () => clearTimeout(timer)
}

/** Construct only for an approved run. All data, pending jobs and approvals die with this instance. */
export function createModuleRun(options: ModuleRunOptions) {
  const { plan, installationId, runId, source, sourceId, generation, input, now, changed, adviser } = options
  const later = options.schedule ?? defaultSchedule
  const audio = activityAudio(options.deliver, now, later)
  const sample = input === 'sample'
  const steps = sample ? plan.document.examples[0].steps : []
  const fieldSpecs = plan.document.recipe.reader.fields
  const volatileFields = buildVolatileSet(fieldSpecs)
  const factOrder = buildFactOrder(fieldSpecs)
  const factLabels = buildFactLabels(fieldSpecs)
  let step = 0
  let status: RunView['status'] = 'running'
  let reason = sample ? 'Scripted replay. Advance when ready.' : 'Waiting for a stable reading.'
  let mode = options.mode
  let muted = options.muted ?? true
  let panel: RunView['panel']
  let evidence = initialEvidence(options)
  let pinned: ActivitySnapshot | undefined
  let remark: Moment | undefined
  let caption: string | undefined
  let question: string | undefined
  let validatedExtraContext = ''
  let validatedNotes: readonly string[] = []
  let nextJob = 0
  let lastSpoken = -Infinity
  let events = 0
  let pending: { job: AdviserJob; abort(): void } | undefined
  let cancelDeferred: (() => void) | undefined
  let released = false
  let attempt = 0
  let disposeRelease: (() => void) | undefined
  const trace: DecisionLog[] = []
  const highlights: Moment[] = []
  const current = () => evidence.history.at(-1)
  const active = () => status === 'running' || status === 'review'
  const connection = options.externalAdviser && adviser ? options.untilDisconnect : undefined
  const unlimited = Boolean(connection || options.unlimited)
  const lifetime = unlimited ? Infinity : now() + 86_400_000
  const disconnected = () => {
    if (status === 'running') stop('Adviser disconnected.')
  }
  const cancelLifetime = connection
    ? () => connection.removeEventListener('abort', disconnected)
    : unlimited
      ? () => {}
      : later(() => stop('Maximum run time reached.'), lifetime - now())
  if (connection?.aborted) throw Error('Adviser disconnected.')
  connection?.addEventListener('abort', disconnected, { once: true })

  function previousRows(snapshot?: ActivitySnapshot) {
    if (!snapshot) return {}
    const old = Object.entries(evidence.lastRows).filter(([id, source]) =>
      source.revision < snapshot.revision && !Object.hasOwn(snapshot.rows, id))
    return Object.fromEntries(old.map(([id, source]) => [id, source.rows[id]]))
  }
  function mergedNotes(): readonly string[] | undefined {
    const combined: string[] = []
    const seen = new Set<string>()
    for (const line of [...validatedNotes, ...(options.extraNotes?.() ?? [])]) {
      const clean = line.trim()
      if (clean && !seen.has(clean)) {
        seen.add(clean)
        combined.push(clean)
        if (combined.length >= 16) break
      }
    }
    return combined.length ? combined : undefined
  }
  function view(): RunView {
    const notes = mergedNotes()
    return structuredClone({
      installationId, runId, source, input, mode, muted, status, reason,
      factOrder,
      ...(factLabels ? { factLabels } : {}),
      ...(plan.document.recipe.roundEnd ? { roundEnded: evidence.roundEnded === true } : {}),
      ...(connection && status === 'unconfirmed' && { disconnected: true as const }),
      ...(active() && {
        panel, goal: options.goal, snapshot: current(), pinned, caption, question, busy: !!pending,
        ...(notes && { notes }),
        lastSeen: previousRows(current()),
        ...(sample && { step, total: steps.length }),
        ...(status === 'review' && { highlights: highlights.map(h => sample || h.board ? h.caption :
          h.rule + ' · ' + Object.entries(h.snapshot.facts).map(([key,value]) => key + ' ' + (value ?? 'unknown')).join(' · ')) }),
      }),
    })
  }

  function allowed(operation: ActivityOperation, fields: readonly string[]) {
    if (!active() || now() >= lifetime) return false
    try { return options.allowed?.(operation, fields) === true }
    catch { return false }
  }
  function clearDeferred() {
    cancelDeferred?.()
    cancelDeferred = undefined
  }
  function interrupt(kind?: AdviserJob['kind']) {
    if (!kind || kind === 'reaction') clearDeferred()
    if (!kind || pending?.job.kind === kind) {
      const previous = pending
      pending = undefined
      previous?.abort()
    }
    audio.stop(kind)
  }

  function clear() {
    clearDeferred()
    options.resetReader?.()
    evidence = initialEvidence(options)
    validatedExtraContext = ''
    validatedNotes = []
    trace.length = highlights.length = 0
    panel = pinned = remark = caption = question = undefined
    cancelLifetime()
  }
  function release(retry = false) {
    if (released && !retry) return
    released = true
    const ticket = ++attempt
    const acknowledge = (result: Confirmation | void) => {
      if (ticket !== attempt) return
      attempt++
      disposeRelease?.()
      if (result === 'unconfirmed') {
        status = 'unconfirmed'
        reason = connection ? 'Adviser disconnected. Local access ended. The adviser did not confirm Stop.'
          : 'Stop unconfirmed. Local activity ended. Retry to confirm source shutdown.'
        clear()
        changed()
      } else if (retry) {
        status = 'stopped'
        reason = 'Stopped.'
        changed()
      }
    }
    try {
      const result = options.release?.()
      if (result && typeof result === 'object') {
        disposeRelease = later(() => acknowledge('unconfirmed'), 1500)
        void result.then(acknowledge, () => acknowledge('unconfirmed'))
      } else acknowledge(result)
    } catch { acknowledge('unconfirmed') }
  }
  function stop(message = 'Stopped.') {
    if (!active()) return
    status = 'stopped'
    reason = message
    interrupt()
    clear()
    release()
    changed()
  }
  function finish() {
    if (status !== 'running') return
    if (mode !== 'review') return stop('Activity finished.')
    status = 'review'
    interrupt()
    panel = pinned = question = caption = undefined
    reason = 'Source released. These moments are available until Stop.'
    release()
    changed()
  }

  function canAdvise(job: AdviserJob) {
    if (!active() || now() >= lifetime) return false
    if (status === 'review') return job.kind === 'question'
    if (!adviser) return sample || Boolean(options.offlineRuleLines && job.kind === 'reaction')
    return allowed('facts', [...Object.keys(job.facts), ...Object.keys(job.rows ?? {})])
      && ((job.context === undefined && job.extraContext === undefined) || allowed('facts', ['context']))
      && (job.goal === undefined || allowed('questions', ['goal']))
      && (job.kind !== 'question' || allowed('questions', ['question']))
  }
  function matches(job: AdviserJob, reply: AdviserReply) {
    return reply?.protocol === 1 && reply.runId === runId && reply.jobId === job.jobId
      && reply.snapshotId === job.snapshotId && reply.revision === job.revision
      && reply.questionId === (job.kind === 'question' ? job.questionId : undefined)
      && (reply.kind === 'answer' || (reply.kind === 'insufficient' && job.kind === 'question'))
      && typeof reply.text === 'string' && !!reply.text.trim() && reply.text.length <= (job.kind === 'reaction' ? 300 : 2000)
  }
  function questionDeadline() {
    return now() + (options.externalAdviser ? 30000 : 12000)
  }
  function buildExtraContext(): string | undefined {
    const raw = (validatedExtraContext || options.extraContext?.() || '').replace(/\s+/g, ' ').trim()
    return raw ? raw.slice(0, 1024) : undefined
  }
  function buildContext(snapshot?: ActivitySnapshot): string {
    const dynamic: string[] = []
    const persona = options.externalAdviser && allowed('persona', ['name', 'role', 'personality'])
      ? options.persona?.()
      : undefined
    if (persona?.name?.trim()) {
      const name = persona.name.trim().slice(0, 40)
      const user = allowed('persona', ['userName']) ? persona.userName?.trim().slice(0, 40) : undefined
      const traits = persona.personality?.replace(/\s+/g, ' ').trim().slice(0, 180)
      const style = persona.speakingStyle?.replace(/\s+/g, ' ').trim().slice(0, 120)
      const parts = [
        `Speak in character as ${name}${user ? ` talking to ${user}` : ''}.`,
        traits ? `Personality: ${traits}.` : '',
        style ? `Style: ${style}.` : '',
        'Optionally start with a mood tag like [happy], [excited], [thinking], [surprised], or [concerned].',
      ].filter(Boolean).join(' ')
      dynamic.push(parts)
    }
    const lobby = options.lobbyContext?.()?.replace(/\s+/g, ' ').trim()
    if (lobby) dynamic.push(lobby)
    if (snapshot) {
      const earlier = previousRows(snapshot)
      if (Object.keys(earlier).length && allowed('facts', Object.keys(earlier))) {
        dynamic.push('Last seen in an earlier reading, not currently visible: ' + JSON.stringify(earlier))
      }
    }
    const base = plan.document.recipe.context
    const suffix = dynamic.join(' ')
    if (!suffix) return base
    const maxTotal = 2048
    if (base.length + 1 + suffix.length <= maxTotal) return base + ' ' + suffix
    // Keep room for dynamic persona/lobby/last-seen context even when recipe.context is near 2048 chars.
    const reserved = Math.min(suffix.length, 640)
    const baseBudget = Math.max(256, maxTotal - reserved - 1)
    const trimmedBase = base.length <= baseBudget ? base : base.slice(0, baseBudget)
    const remaining = maxTotal - trimmedBase.length - 1
    return remaining > 16 ? trimmedBase + ' ' + suffix.slice(0, remaining) : trimmedBase
  }

  async function respond(snapshot: ActivitySnapshot, expiry: number, moment?: Moment) {
    // A pending or speaking user question ALWAYS takes priority over proactive callouts.
    if (moment && (!isLiveMode(mode) || panel || question || pending?.job.kind === 'question' || audio.kind === 'question')) {
      return
    }
    interrupt(moment ? 'reaction' : undefined)
    const remainingMs = Math.min(30000, Math.floor(expiry - now()))
    if (remainingMs <= 0) return
    const { snapshotId, revision, facts, rows } = snapshot
    if (options.replyLimit && nextJob >= options.replyLimit && status !== 'review') {
      stop('Reply limit reached. Start again to continue.')
      return
    }
    const jobId = 'job-' + ++nextJob
    const context = buildContext(snapshot)
    const extraContext = buildExtraContext()
    const allowContext = adviser && allowed('facts', ['context'])
    const job: AdviserJob = {
      protocol: 1, runId, jobId, revision, snapshotId, remainingMs, facts, rows,
      ...(!adviser || allowed('questions', ['goal']) ? { goal: options.goal } : {}),
      ...(allowContext ? { context } : {}),
      ...(allowContext && extraContext ? { extraContext } : {}),
      ...(moment
        ? {
            kind: 'reaction' as const,
            occurrenceId: moment.id,
            ...(moment.rule && moment.rule !== 'board' ? { ruleId: moment.rule } : {}),
            ...(moment.rules.length ? { ruleIds: moment.rules } : {}),
            ...(moment.caption ? { sampleLine: moment.caption.slice(0, 480) } : {}),
          }
        : {
            kind: 'question' as const,
            questionId: 'question-' + nextJob,
            question: question!,
            replyTo: remark?.id,
          }),
    }
    const controller = new AbortController()
    const expired = () => {
      if (pending?.job !== job) return
      interrupt(job.kind)
      reason = moment ? 'Moment expired.' : 'Answer unavailable. Your question is here to retry.'
      changed()
    }
    const cancel = later(expired, remainingMs)
    pending = { job, abort() { cancel(); controller.abort() } }
    const fingerprint = boardFingerprint(snapshot, volatileFields)
    const valid = (): boolean => !controller.signal.aborted && now() < expiry && canAdvise(job)
      && (!moment || (isLiveMode(mode) && (refMatches(current(), job)
        || (Boolean(options.externalAdviser) && boardFingerprint(current(), volatileFields) === fingerprint))))
    try {
      if (!valid()) return expired()
      const rawDirect = options.externalAdviser
        ? undefined
        : moment && options.offlineRuleLines
          ? moment.caption
          : undefined
      const direct = rawDirect && rawDirect.length > 300
        ? rawDirect.slice(0, 299).trimEnd() + '…'
        : rawDirect
      const reply: AdviserReply = direct ? {
        protocol: 1, runId, snapshotId, revision, jobId, kind: 'answer', text: direct,
        ...(job.kind === 'question' && { questionId: job.questionId }),
      } : adviser && status !== 'review' ? await adviser.answer(structuredClone(job), controller.signal)
        : sampleAnswer(plan, job, moment?.rule ?? (refMatches(remark?.snapshot, job) ? remark?.rule : undefined))
      if (pending?.job !== job || !valid() || !matches(job, reply)) return expired()
      cancel()
      pending = undefined
      if (moment) remark = moment
      else panel = question = pinned = undefined
      const previous = !refMatches(current(), job) && !(options.externalAdviser && boardFingerprint(current(), volatileFields) === fingerprint)
      caption = (previous ? 'Previous reading · ' : '') + reply.text
      reason = moment
        ? (moment.board ? 'Live advice.' : 'Matched ' + (moment.rules.join(', ') || moment.rule))
        : 'Answer for reading ' + snapshot.revision
      if (status === 'running' && !muted && options.deliver) {
        void audio.speak({
          playbackId: runId + '-' + jobId, runId, revision, snapshotId,
          caption,
          kind: job.kind, expiresAt: expiry,
          valid: () => valid() && !muted && allowed('voice', ['caption']) && allowed('playback', ['audio']),
        })
      }
      changed()
    } catch { expired() }
  }

  function receive(frame: Candidate, meta?: FrameMeta) {
    if (status !== 'running') return
    if (now() >= lifetime) { stop('Activity limit reached. Start a new run.'); return }
    const time = sample ? steps[step - 1]?.atMs : now()
    if (time === undefined) return
    const decision = observe(plan, evidence, frame, time)
    if (evidence === decision.state) return
    const revised = decision.state.revision !== evidence.revision
    if (revised && !unlimited) {
      if (events >= 4096) { stop('Activity limit reached. Start a new run.'); return }
      events++
    }
    // Only update extraContext and notes AFTER observe() validates and accepts the frame.
    if (meta) {
      validatedExtraContext = meta.extraContext ?? ''
      validatedNotes = meta.notes ? [...meta.notes] : []
    }
    const previous = current()
    evidence = decision.state
    const refresh = sample || revised || reason !== decision.reason
    reason = decision.reason
    const backgroundOnly = revised && !!previous && boardFingerprint(previous, volatileFields) === boardFingerprint(current(), volatileFields)
    if (revised) {
      if (!backgroundOnly) caption = undefined
      if (!(options.externalAdviser && backgroundOnly)) interrupt('reaction')
    }
    const entry = { reason, revision: evidence.revision, matched: decision.matched }
    trace.push(entry)
    if (trace.length > 64) trace.shift()
    const proactiveMode = plan.document.recipe.proactive
    const commentaryOnChanges = proactiveMode === 'changes'
    const reactionTtl = options.externalAdviser ? 20000 : 9500
    const boardMoment = proactiveMode !== 'rules' && revised && !backgroundOnly && time < frame.atMs + reactionTtl
      && options.externalAdviser && commentaryOnChanges
    if (boardMoment) {
      const snapshot = current()!
      const phase = snapshot.facts.phase
      const changedPhase = previous?.facts.phase !== phase
      const matchedRule = decision.matched[0]
      const line = decision.caption ?? ''
      const event: Moment = {
        id: decision.occurrenceId ?? ('board-' + frame.sequence),
        rule: matchedRule ?? 'board',
        rules: decision.matched,
        board: true,
        caption: line,
        snapshot,
      }
      if (mode === 'review') {
        if (line && changedPhase) {
          highlights.push(event)
          if (highlights.length > 8) highlights.shift()
        }
        reason = 'Saved for review.'
      } else if (mode === 'quiet') reason = 'Quiet mode. Ask when ready.'
      else if (!panel && !question && pending?.job.kind !== 'question' && audio.kind !== 'question') {
        const cooldown = mode === 'active' ? 2500 : 6000
        const shouldReact = changedPhase || time - lastSpoken >= cooldown
        if (shouldReact) {
          clearDeferred()
          lastSpoken = time
          void respond(snapshot, frame.atMs + reactionTtl, event)
        } else {
          // State changed during cooldown: queue one trailing reaction for the latest snapshot.
          clearDeferred()
          const waitMs = Math.max(50, cooldown - (time - lastSpoken))
          cancelDeferred = later(() => {
            cancelDeferred = undefined
            const latest = current()
            if (status !== 'running' || !latest || !isLiveMode(mode) || panel || question || audio.kind === 'question' || pending) return
            const firedAt = now()
            lastSpoken = firedAt
            const deferredEvent: Moment = {
              id: 'board-d' + latest.revision,
              rule: 'board',
              rules: [],
              board: true,
              caption: '',
              snapshot: latest,
            }
            void respond(latest, firedAt + reactionTtl, deferredEvent)
          }, waitMs)
        }
      }
    } else if (decision.occurrenceId && decision.caption && decision.expiresAt) {
      const matchedList = decision.matchedRules ?? [{
        id: decision.matched[0],
        sampleLine: decision.caption,
        expiresAt: decision.expiresAt,
      }]
      const snapshot = current()!
      const moment: Moment = {
        id: decision.occurrenceId,
        rule: decision.matched[0],
        rules: decision.matched,
        caption: decision.caption,
        snapshot,
      }
      if (mode === 'review') {
        for (const item of matchedList) {
          highlights.push({
            id: decision.occurrenceId + ':' + item.id,
            rule: item.id,
            rules: [item.id],
            caption: item.sampleLine,
            snapshot,
          })
          if (highlights.length > 8) highlights.shift()
        }
        reason = 'Saved for review.'
      } else if (mode === 'quiet') reason = 'Quiet mode. Ask when ready.'
      else if (!sample && !adviser && !options.offlineRuleLines) reason = 'No adviser selected. Review the visible facts.'
      else {
        const deadlineMs = decision.replyTimeoutMs ?? Math.max(0, decision.expiresAt - time)
        void respond(snapshot, now() + deadlineMs, moment)
      }
    }
    if (refresh) changed()
    return structuredClone(entry)
  }

  function act(action: ModuleAction): boolean {
    if (!('runId' in action) || action.runId !== runId) return false
    if (status === 'unconfirmed' && !connection && action.type === 'retry') { release(true); return true }
    if (!active()) return false
    if (now() >= lifetime) { stop('Maximum run time reached.'); return false }
    switch (action.type) {
      case 'stop': case 'revoke': stop(action.type === 'stop' ? 'Stopped.' : 'Access revoked.'); return true
      case 'finish': finish(); return true
      case 'next': {
        if (!sample || status !== 'running' || step >= steps.length) return false
        const { atMs, facts, rows } = steps[step++]
        receive({ generation, sourceId, runId, sequence: step, atMs, facts, rows })
        return true
      }
      case 'mute': muted = action.muted; if (muted) audio.stop(); break
      case 'mode':
        if (status !== 'running') return false
        mode = action.mode
        if (!isLiveMode(mode)) interrupt('reaction')
        break
      case 'askOpen': case 'correctOpen':
        if (!current()) return false
        interrupt()
        panel = action.type === 'askOpen' ? 'ask' : 'correct'
        pinned = current()
        question = undefined
        break
      case 'closePanel':
        interrupt('question')
        pinned = panel = question = undefined
        break
      case 'retry':
        if (!pinned || !question || pending) return false
        void respond(pinned, questionDeadline())
        break
      case 'ask':
        if (pending || panel !== 'ask' || !pinned || !refMatches(pinned, action) || !action.question.trim()) return false
        question = action.question
        void respond(pinned, questionDeadline())
        break
      case 'correct': case 'correctFact': {
        if (panel !== 'correct' || !pinned) return false
        const fixed = correctObservation(plan, evidence, pinned, action)
        if (!fixed) return false
        interrupt()
        evidence = fixed.state
        options.resetReader?.()
        if (status === 'running') adviser?.corrected?.()
        if (remark?.snapshot.snapshotId === action.snapshotId) remark = undefined
        const obsolete = highlights.findIndex(h => h.snapshot.snapshotId === action.snapshotId)
        if (obsolete >= 0) highlights.splice(obsolete, 1)
        reason = (current() === fixed.corrected ? 'Reading' : 'Previous reading') + ' corrected. Ask again to reconsider.'
        question = pinned = panel = undefined
        caption = undefined
        break
      }
      default: return false
    }
    changed()
    return true
  }
  function pause() {
    if (status !== 'running') return
    options.resetReader?.()
    interrupt()
    question = pinned = panel = caption = undefined
    validatedExtraContext = ''
    validatedNotes = []
    evidence = { ...evidence, history: [], lastRows: {}, reading: undefined }
    reason = 'Waiting for a clear reading.'
    changed()
  }
  async function askDirect(
    promptText: string,
    opts?: { silent?: boolean; timeoutMs?: number },
  ): Promise<DirectAskResult> {
    const clean = promptText.trim().slice(0, 1000)
    if (!clean) return { status: 'unavailable', reason: 'Empty question.' }
    if (!active() || now() >= lifetime) return { status: 'unavailable', reason: 'No active module.' }
    if (options.replyLimit && nextJob >= options.replyLimit && status !== 'review') {
      stop('Reply limit reached. Start again to continue.')
      return { status: 'unavailable', reason: 'Reply limit reached.' }
    }
    const liveSnap = current()
    if (!liveSnap && !(options.externalAdviser && adviser)) {
      return { status: 'no-board', reason: 'Waiting for a visible reading.' }
    }
    const snapshot: ActivitySnapshot = liveSnap ?? {
      snapshotId: 'lobby-' + (nextJob + 1),
      revision: evidence.revision,
      facts: {},
      rows: {},
    }
    const silent = opts?.silent === true
    const maxTimeout = options.externalAdviser ? 30000 : 12000
    const timeoutMs = Math.max(1000, Math.min(opts?.timeoutMs ?? maxTimeout, 30000))
    const jobId = 'job-' + ++nextJob
    const context = buildContext(liveSnap)
    const extraContext = buildExtraContext()
    const allowContext = adviser && allowed('facts', ['context'])
    const job: AdviserJob = {
      protocol: 1,
      runId,
      jobId,
      revision: snapshot.revision,
      snapshotId: snapshot.snapshotId,
      remainingMs: timeoutMs,
      facts: snapshot.facts,
      rows: snapshot.rows,
      ...(!adviser || allowed('questions', ['goal']) ? { goal: options.goal } : {}),
      ...(allowContext ? { context } : {}),
      ...(allowContext && extraContext ? { extraContext } : {}),
      kind: 'question',
      questionId: 'question-' + nextJob,
      question: clean,
      ...(remark?.id ? { replyTo: remark.id } : {}),
    }
    if (!canAdvise(job)) return { status: 'unavailable', reason: 'Adviser access is unavailable.' }

    if (!silent) {
      interrupt()
      panel = pinned = question = undefined
    }
    const controller = new AbortController()
    let expiredFlag = false
    const cancel = later(() => {
      expiredFlag = true
      controller.abort()
      if (!silent && pending?.job === job) {
        pending = undefined
        reason = 'Answer unavailable.'
        changed()
      }
    }, timeoutMs)
    if (!silent) {
      pending = { job, abort() { cancel(); controller.abort() } }
      changed()
    }
    try {
      const reply: AdviserReply = adviser && status !== 'review'
        ? await adviser.answer(structuredClone(job), controller.signal)
        : sampleAnswer(plan, job, refMatches(remark?.snapshot, job) ? remark?.rule : undefined)
      cancel()
      if (!silent && pending?.job === job) pending = undefined
      if (expiredFlag || controller.signal.aborted || !active() || !matches(job, reply)) {
        if (!silent) changed()
        return { status: 'unavailable', reason: 'The adviser did not reply in time.' }
      }
      if (!silent) {
        caption = reply.text
        reason = liveSnap ? 'Answer for reading ' + snapshot.revision : 'Focus reply.'
        changed()
      }
      return { status: 'answered', answer: reply.text }
    } catch {
      cancel()
      if (!silent && pending?.job === job) {
        pending = undefined
        reason = 'Answer unavailable.'
        changed()
      }
      return { status: 'unavailable', reason: 'The adviser did not reply in time.' }
    }
  }

  return { view, act, askDirect, receive, stop, finish, pause, trace: () => structuredClone(trace) }
}
