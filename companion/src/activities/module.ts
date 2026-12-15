import type {
  ActivityMode, ActivityOperation, ActivitySnapshot, AdviserJob, AdviserPort, AdviserReply, Candidate,
  ModuleAction, ModulePlan, ReaderInput, RunView,
} from '../contracts/modules.ts'
import { activityAudio, schedule, type DeliverActivity, type Schedule } from '../audio/activity.ts'
import { initialEvidence, observe, correctObservation } from './evidence.ts'
import { sampleAnswer } from './sample.ts'

export * from './evidence.ts'
export { sampleAnswer }
type Confirmation = 'confirmed' | 'unconfirmed'
interface Insight {
  headline?: string
  notes: readonly string[]
  answer(question: string): string | undefined
}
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
  /** Only a host-approved, connected adviser can use a session lifetime. */
  untilDisconnect?: AbortSignal
  /** Optional host-side reading, evaluated only on validated, approved observations. */
  insight?(snapshot: ActivitySnapshot, recent: readonly ActivitySnapshot[]): Insight
  /** Optional live source metadata (e.g. Hero, Hero Power, Trinkets, Quests from Power.log). */
  extraContext?(): string | undefined
  /** Optional local reference notes emitted by a standalone connector (shown in Board & notes). */
  extraNotes?(): readonly string[] | undefined
  /** Optional active desktop companion persona injected into external advisers during Focus Mode. */
  persona?(): DesktopPersona | null | undefined
  /** Optional between-games / recent-match context (e.g. summary of the game that just ended). */
  lobbyContext?(): string | undefined
  /** Discard any short-lived local observations after a correction or capture interruption. */
  resetReader?(): void
  replyLimit?: number
  deliver?: DeliverActivity
  release?(): void | Confirmation | Promise<Confirmation>
}

type Moment = { id: string; rule: string; snapshot: ActivitySnapshot; caption: string; board?: true }
type DecisionLog = { reason: string; revision: number; matched: string[] }
const refMatches = (a: ActivitySnapshot | undefined, b: { snapshotId: string; revision: number }) =>
  a?.snapshotId === b.snapshotId && a.revision === b.revision

const isLiveMode = (mode: ActivityMode) => mode === 'active' || mode === 'company'

function boardFingerprint(snapshot: ActivitySnapshot | undefined) {
  if (!snapshot) return ''
  const { secondsLeft: _clock, clock: _c, timeLeft: _t, elapsedSec: _e, players, ...restFacts } = snapshot.facts
  const stableFacts = snapshot.facts.phase === 'choice' ? restFacts : { ...restFacts, players }
  const { lobby: _lobby, ...stableRows } = snapshot.rows
  return JSON.stringify({ facts: stableFacts, rows: stableRows })
}

// Say the verdict first. The full explanation and individual card effects
// remain on screen even when the next animation arrives during playback.
function spokenVerdict(caption: string) {
  const text = caption.replace(/^(Your side|Their side|Choices|Shop|Hand) (\d+)\. /, '$1 slot $2, ')
  const sentence = /^.{1,105}?[.!?](?=\s|$)/u.exec(text)?.[0]
  if (sentence) return sentence
  const action = text.split(' — ')[0]
  return action.length <= 105 ? action : action.slice(0, 102).replace(/\s+\S*$/, '') + '…'
}

/** Construct only for an approved run. All data, pending jobs and approvals die with this instance. */
export function createModuleRun(options: ModuleRunOptions) {
  const { plan, installationId, runId, source, sourceId, generation, input, now, changed, adviser } = options
  const later = options.schedule ?? schedule
  const audio = activityAudio(options.deliver, now, later)
  const sample = input === 'sample'
  const steps = sample ? plan.document.examples[0].steps : []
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
  let nextJob = 0
  let insight: Insight | undefined
  let pinnedInsight: Insight | undefined
  const boards: { snapshot: ActivitySnapshot; atMs: number }[] = []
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
  const lifetime = connection ? Infinity : now() + 86_400_000
  const disconnected = () => {
    if (status === 'running') stop('Adviser disconnected.')
  }
  const cancelLifetime = connection
    ? () => connection.removeEventListener('abort', disconnected)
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
    for (const line of [...(insight?.notes ?? []), ...(options.extraNotes?.() ?? [])]) {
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
    boards.length = 0
    insight = pinnedInsight = undefined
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
        reason = connection ? 'Codex disconnected. Local access ended. Codex did not confirm Stop.'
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
    panel = pinned = pinnedInsight = question = caption = undefined
    reason = 'Source released. These moments are available until Stop.'
    release()
    changed()
  }

  function canAdvise(job: AdviserJob) {
    if (!active() || now() >= lifetime) return false
    if (status === 'review') return job.kind === 'question'
    if (!adviser) return sample || Boolean(options.offlineRuleLines && job.kind === 'reaction')
    return allowed('facts', [...Object.keys(job.facts), ...Object.keys(job.rows ?? {})])
      && (job.context === undefined || allowed('facts', ['context']))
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
    return now() + (options.externalAdviser ? 30000 : options.insight ? 9000 : 12000)
  }
  function buildContext(snapshot?: ActivitySnapshot): string {
    let context = plan.document.recipe.context
    const append = (chunk: string) => {
      const clean = chunk.replace(/\s+/g, ' ').trim()
      if (!clean) return
      const room = 2048 - context.length - 1
      if (room > 16) context += ' ' + (clean.length <= room ? clean : clean.slice(0, room))
    }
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
      append(parts)
    }
    const extra = options.extraContext?.()?.trim()
    if (extra) append(extra)
    const lobby = options.lobbyContext?.()?.trim()
    if (lobby) append(lobby)
    if (snapshot) {
      const earlier = previousRows(snapshot)
      if (Object.keys(earlier).length && allowed('facts', Object.keys(earlier))) {
        const note = 'Last seen in an earlier reading, not currently visible: ' + JSON.stringify(earlier)
        if (context.length + 1 + note.length <= 2048) context += ' ' + note
      }
    }
    return context
  }

  async function respond(snapshot: ActivitySnapshot, expiry: number, moment?: Moment) {
    if (moment && (!isLiveMode(mode) || panel || question || audio.kind === 'question')) return
    interrupt()
    const remainingMs = Math.floor(expiry - now())
    if (remainingMs <= 0) return
    const { snapshotId, revision, facts, rows } = snapshot
    if (options.replyLimit && nextJob >= options.replyLimit && status !== 'review') {
      stop('Reply limit reached. Start again to continue.')
      return
    }
    const jobId = 'job-' + ++nextJob
    const context = buildContext(snapshot)
    const job: AdviserJob = {
      protocol: 1, runId, jobId, revision, snapshotId, remainingMs, facts, rows,
      ...(!adviser || allowed('questions', ['goal']) ? { goal: options.goal } : {}),
      ...(adviser && allowed('facts', ['context']) ? { context } : {}),
      ...(moment ? { kind: 'reaction', occurrenceId: moment.id } : {
        kind: 'question', questionId: 'question-' + nextJob, question: question!, replyTo: remark?.id,
      }),
    }
    const controller = new AbortController()
    const expired = () => {
      if (pending?.job !== job) return
      interrupt()
      reason = moment ? 'Moment expired.' : 'Answer unavailable. Your question is here to retry.'
      changed()
    }
    const cancel = later(expired, remainingMs)
    pending = { job, abort() { cancel(); controller.abort() } }
    const fingerprint = boardFingerprint(snapshot)
    const valid = (playing = false) => !controller.signal.aborted && now() < expiry && canAdvise(job)
      && (!moment || isLiveMode(mode) && (refMatches(current(), job)
        || (options.externalAdviser && moment.board === true && boardFingerprint(current()) === fingerprint)
        || playing && moment.board === true && current()?.facts.phase === facts.phase
          && !!insight?.headline && spokenVerdict(insight.headline) === spokenVerdict(moment.caption)))
    try {
      if (!valid()) return expired()
      const direct = options.externalAdviser
        ? undefined
        : moment
          ? (moment.board || options.offlineRuleLines ? moment.caption : undefined)
          : pinnedInsight?.answer(question!)
      const reply: AdviserReply = direct ? {
        protocol: 1, runId, snapshotId, revision, jobId, kind: 'answer', text: direct,
        ...(job.kind === 'question' && { questionId: job.questionId }),
      } : adviser && status !== 'review' ? await adviser.answer(structuredClone(job), controller.signal)
        : sampleAnswer(plan, job, moment?.rule ?? (refMatches(remark?.snapshot, job) ? remark?.rule : undefined))
      if (pending?.job !== job || !valid() || !matches(job, reply)) return expired()
      cancel()
      pending = undefined
      if (moment) remark = moment
      else panel = question = pinned = pinnedInsight = undefined
      const previous = !refMatches(current(), job) && !(options.externalAdviser && moment?.board && boardFingerprint(current()) === fingerprint)
      caption = (previous ? 'Previous reading · ' : '') + reply.text
      reason = moment
        ? (direct ? 'Based on the visible board.' : moment.board ? 'Live advice for ' + String(facts.phase ?? 'board') + '.' : 'Matched ' + moment.rule)
        : 'Answer for reading ' + snapshot.revision
      if (status === 'running' && !muted && options.deliver) {
        void audio.speak({
          playbackId: runId + '-' + jobId, runId, revision, snapshotId,
          caption: direct ? spokenVerdict(caption) : caption,
          kind: job.kind, expiresAt: expiry,
          valid: () => valid(true) && !muted && allowed('voice', ['caption']) && allowed('playback', ['audio']),
        })
      }
      changed()
    } catch { expired() }
  }

  function updateInsight(frame?: Candidate, previous?: ActivitySnapshot) {
    const snapshot = current()
    // Review can only reconsider previously approved local observations.
    if (!options.insight || !snapshot || (status === 'review' ? !insight
      : !allowed('facts', [...plan.access.fields, ...plan.access.rows]))) {
      boards.length = 0
      insight = undefined
      return
    }
    if (frame) {
      // One opening formation per combat, one last visible warband per
      // Recruit. A run of animated hits must not turn survivors into an opener.
      const phase = snapshot.facts.phase
      const last = boards.at(-1)?.snapshot
      if (phase === 'end') boards.length = 0
      else if (!(phase === 'combat' && previous?.facts.phase === phase)
        && !(phase === 'recruit' && !snapshot.rows.warband && last?.facts.phase === phase && last.rows.warband)) {
        if (last && last.facts.phase === phase) boards.pop()
        boards.push({ snapshot, atMs: frame.atMs })
        if (boards.length > 16) boards.shift()
      }
    }
    if (status === 'running') {
      const earliest = now() - 90000
      while (boards.length && boards[0].atMs < earliest) boards.shift()
    }
    const recent = boards.filter(b => b.snapshot.snapshotId !== snapshot.snapshotId)
    insight = options.insight(snapshot, recent.map(b => b.snapshot))
  }

  function receive(frame: Candidate) {
    if (status !== 'running') return
    if (now() >= lifetime) { stop('Activity limit reached. Start a new run.'); return }
    const time = sample ? steps[step - 1]?.atMs : now()
    if (time === undefined) return
    const decision = observe(plan, evidence, frame, time)
    if (evidence === decision.state) return
    const revised = decision.state.revision !== evidence.revision
    if (revised && !connection) {
      if (events >= 4096) { stop('Activity limit reached. Start a new run.'); return }
      events++
    }
    const previous = current()
    const lastLine = insight?.headline
    evidence = decision.state
    const refresh = sample || revised || reason !== decision.reason
    reason = decision.reason
    let sameVerdict = false
    const backgroundOnly = revised && !!previous && boardFingerprint(previous) === boardFingerprint(current())
    if (revised) {
      if (!backgroundOnly) caption = undefined
      if (options.insight) {
        updateInsight(frame, previous)
        sameVerdict = !!lastLine && !!insight?.headline && previous?.facts.phase === current()?.facts.phase
          && time < frame.atMs + 9500 && spokenVerdict(lastLine) === spokenVerdict(insight.headline)
      }
      if (!sameVerdict && !(options.externalAdviser && backgroundOnly)) interrupt('reaction')
    }
    const entry = { reason, revision: evidence.revision, matched: decision.matched }
    trace.push(entry)
    if (trace.length > 64) trace.shift()
    const proactiveMode = plan.document.recipe.proactive
    const commentaryOnChanges = proactiveMode === 'changes'
      || (proactiveMode === undefined && Boolean(options.insight))
    const reactionTtl = options.externalAdviser ? 20000 : 9500
    const boardMoment = proactiveMode !== 'rules' && revised && !backgroundOnly && time < frame.atMs + reactionTtl
      && (Boolean(insight?.headline) || (options.externalAdviser && commentaryOnChanges))
    if (boardMoment) {
      const snapshot = current()!
      const phase = snapshot.facts.phase
      const changedPhase = previous?.facts.phase !== phase
      const matchedRule = decision.matched[0]
      const line = insight?.headline ?? decision.caption ?? ''
      const event: Moment = {
        id: decision.occurrenceId ?? ('board-' + frame.sequence),
        rule: matchedRule ?? 'board',
        board: true,
        caption: line,
        snapshot,
      }
      if (mode === 'review') {
        if (line && (changedPhase || lastLine !== line)) {
          highlights.push(event)
          if (highlights.length > 8) highlights.shift()
        }
        reason = 'Saved for review.'
      } else if (mode === 'quiet') reason = 'Quiet mode. Ask when ready.'
      else if (!panel && !question && audio.kind !== 'question') {
        const cooldown = mode === 'active' ? 2500 : 6000
        const suppressSame = !options.externalAdviser && mode !== 'active' && sameVerdict
        const shouldReact = changedPhase ||
          (mode === 'active'
            ? (phase === 'choice' || time - lastSpoken >= cooldown)
            : (phase !== 'combat' && !suppressSame && (phase === 'choice' || time - lastSpoken >= cooldown)))
        if (shouldReact) {
          clearDeferred()
          lastSpoken = time
          void respond(snapshot, frame.atMs + reactionTtl, event)
        } else if (options.externalAdviser && (mode === 'active' || phase !== 'combat')) {
          // Board changed during cooldown: queue one trailing reaction for the latest board
          // instead of silently dropping it or overwriting the external adviser with offline text.
          clearDeferred()
          const waitMs = Math.max(50, cooldown - (time - lastSpoken))
          cancelDeferred = later(() => {
            cancelDeferred = undefined
            const latest = current()
            if (status !== 'running' || !latest || !isLiveMode(mode) || panel || question || audio.kind === 'question' || pending) return
            if (mode !== 'active' && latest.facts.phase === 'combat') return
            const firedAt = now()
            lastSpoken = firedAt
            const deferredEvent: Moment = {
              id: 'board-d' + latest.revision,
              rule: 'board',
              board: true,
              caption: insight?.headline ?? '',
              snapshot: latest,
            }
            void respond(latest, firedAt + reactionTtl, deferredEvent)
          }, waitMs)
        } else if (line) {
          caption = line
          reason = 'Based on the visible board.'
        }
      }
    } else if (decision.occurrenceId && decision.caption && decision.expiresAt) {
      const moment = { id: decision.occurrenceId, rule: decision.matched[0],
        caption: decision.caption, snapshot: current()! }
      if (mode === 'review') {
        highlights.push(moment)
        if (highlights.length > 8) highlights.shift()
        reason = 'Saved for review.'
      } else if (mode === 'quiet') reason = 'Quiet mode. Ask when ready.'
      else if (!sample && !adviser && !options.offlineRuleLines) reason = 'No adviser selected. Review the visible facts.'
      else void respond(moment.snapshot, now() + decision.expiresAt - time, moment)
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
        pinnedInsight = insight
        question = undefined
        break
      case 'closePanel':
        interrupt('question')
        pinned = pinnedInsight = panel = question = undefined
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
        const remembered = boards.find(b => b.snapshot.snapshotId === action.snapshotId)
        if (remembered) remembered.snapshot = fixed.corrected
        updateInsight()
        if (status === 'running') adviser?.corrected?.()
        if (remark?.snapshot.snapshotId === action.snapshotId) remark = undefined
        const obsolete = highlights.findIndex(h => h.snapshot.snapshotId === action.snapshotId)
        if (obsolete >= 0) {
          const saved = highlights[obsolete]
          if (saved.board && current() === fixed.corrected && insight?.headline)
            highlights[obsolete] = { ...saved, snapshot: fixed.corrected, caption: insight.headline }
          else highlights.splice(obsolete, 1)
        }
        reason = (current() === fixed.corrected ? 'Reading' : 'Previous reading') + ' corrected. Ask again to reconsider.'
        question = pinned = pinnedInsight = panel = undefined
        caption = isLiveMode(mode) || status === 'review' ? insight?.headline : undefined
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
    question = pinned = pinnedInsight = panel = caption = insight = undefined
    if (options.insight) {
      // Invalidate the old image and the duplicate key, but never roll back
      // the source sequence, revision or per-run limits across a blank frame.
      boards.length = 0
      remark = undefined
      evidence = { ...evidence, history: [], lastRows: {}, reading: undefined }
    } else {
      evidence = { ...evidence, reading: undefined }
    }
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
      return { status: 'no-board', reason: 'Waiting for a visible board reading.' }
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
      ...(adviser && allowed('facts', ['context']) ? { context } : {}),
      kind: 'question',
      questionId: 'question-' + nextJob,
      question: clean,
      ...(remark?.id ? { replyTo: remark.id } : {}),
    }
    if (!canAdvise(job)) return { status: 'unavailable', reason: 'Adviser access is unavailable.' }

    if (!silent) {
      interrupt()
      panel = pinned = pinnedInsight = question = undefined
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
      const direct = !options.externalAdviser && liveSnap ? insight?.answer(clean) : undefined
      const reply: AdviserReply = direct
        ? {
            protocol: 1,
            runId,
            snapshotId: snapshot.snapshotId,
            revision: snapshot.revision,
            jobId,
            kind: 'answer',
            questionId: job.questionId,
            text: direct,
          }
        : adviser && status !== 'review'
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
