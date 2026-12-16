import type {
  ActivitySnapshot, Candidate, Fact, Facts, FieldSpec, ModuleAction, ModulePlan, Predicate, Rows, SourceFrame,
} from '../contracts/modules.ts'

import { validFact } from '../packs/module.ts'

type Binding = Pick<SourceFrame, 'runId' | 'sourceId' | 'generation'>
type Correction = Extract<ModuleAction, { type: 'correct' | 'correctFact' }>
type Memory = {
  active: boolean
  fired?: number
  pending?: { before: Facts; until: number }
}

export interface Evidence {
  readonly source: Binding
  readonly sequence: number
  readonly time: number
  readonly revision: number
  readonly history: readonly ActivitySnapshot[]
  /** Last normalized reader output, independent of the player’s corrections. */
  readonly reading?: string
  /** Last seen state by row. A temporarily absent row never masquerades as an empty row. */
  readonly lastRows: Readonly<Record<string, ActivitySnapshot>>
  readonly rules: ReadonlyMap<string, Memory>
  /** True when the current snapshot matches recipe.roundEnd. */
  readonly roundEnded?: boolean
}

export interface MatchedRule {
  readonly id: string
  readonly sampleLine: string
  readonly expiresAt: number
  readonly replyTimeoutMs?: number
}

export interface Decision {
  readonly state: Evidence
  readonly reason: string
  readonly matched: string[]
  readonly matchedRules?: readonly MatchedRule[]
  readonly caption?: string
  readonly expiresAt?: number
  readonly replyTimeoutMs?: number
  readonly occurrenceId?: string
}

export function initialEvidence({ runId, sourceId, generation }: Binding): Evidence {
  return { source: { runId, sourceId, generation }, sequence: -1, time: -1, revision: 0,
    history: [], lastRows: {}, rules: new Map() }
}

const record = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v)
const short = (v: unknown, max: number) => typeof v === 'string' && !!v.trim() && v.length <= max && !v.includes('\0')
function valid(spec: FieldSpec, value: Fact | null) {
  return value === null || validFact(spec, value)
}

function normalize(plan: ModulePlan, { facts, rows = {}, confidence = {} }: Candidate) {
  const reader = plan.document.recipe.reader
  if (!record(facts) || !record(rows) || !record(confidence)
    || !Object.keys(facts).every(k => Object.hasOwn(reader.fields, k) && valid(reader.fields[k], facts[k]))
    || !Object.keys(confidence).every(k => Object.hasOwn(reader.fields, k)
      && Number.isFinite(confidence[k]) && confidence[k] >= 0 && confidence[k] <= 1)
    || !Object.keys(rows).every(k => plan.access.rows.includes(k))) return
  // Stable key order means a producer changing serialization order never consumes an occurrence.
  const values: Facts = Object.fromEntries(plan.access.fields.map(key => [
    key, (confidence[key] ?? 1) >= 0.8 && Object.hasOwn(facts, key) ? facts[key] : null,
  ]))
  const ordered: Record<string, readonly (string | null)[]> = {}
  for (const row of reader.rows ?? []) {
    if (!Object.hasOwn(rows, row.id)) continue
    const slots = rows[row.id]
    if (!Array.isArray(slots) || slots.length > 16 || !Array.from(slots).every(x => x === null || short(x, 120))) return
    if (row.when && !values.phase) continue
    if (row.when && values.phase !== row.when) return
    ordered[row.id] = [...slots]
  }
  return { facts: values, rows: ordered as Rows }
}

function test(predicate: Predicate, before: Facts, current: Facts) {
  const past = before[predicate.field]
  const value = current[predicate.field]
  if (value == null) return false
  switch (predicate.op) {
    case 'changed': return past != null && past !== value
    case 'crossDownTo': return typeof past === 'number' && past > predicate.value && value === predicate.value
    case 'crossBelow': return typeof past === 'number' && typeof value === 'number' && past >= predicate.value && value < predicate.value
    case 'crossAbove': return typeof past === 'number' && typeof value === 'number' && past <= predicate.value && value > predicate.value
    case 'eq': return value === predicate.value
    case 'neq': return value !== predicate.value
    case 'gt': return typeof value === 'number' && value > predicate.value
    case 'gte': return typeof value === 'number' && value >= predicate.value
    case 'lt': return typeof value === 'number' && value < predicate.value
    case 'lte': return typeof value === 'number' && value <= predicate.value
  }
}

const isEdgeOp = (op: Predicate['op']) =>
  op === 'changed' || op === 'crossDownTo' || op === 'crossBelow' || op === 'crossAbove'

function retain(state: Evidence, snapshot: ActivitySnapshot) {
  const lastRows = { ...state.lastRows }
  for (const key of Object.keys(snapshot.rows)) lastRows[key] = snapshot
  return { ...state, revision: snapshot.revision, lastRows, history: [...state.history.slice(-15), snapshot] }
}

/** Deterministic transition. The host stamps frame times on the same clock as now. */
export function observe(plan: ModulePlan, state: Evidence, frame: Candidate, now: number): Decision {
  const { runId, sourceId, generation } = state.source
  const skip = (reason: string, next = state): Decision => ({ state: next, matched: [], reason })
  if (!frame || frame.runId !== runId || frame.sourceId !== sourceId || frame.generation !== generation) {
    return skip('Different source or run.')
  }
  const { sequence, atMs } = frame
  if (!Number.isSafeInteger(sequence) || sequence <= state.sequence || !Number.isFinite(atMs)
    || atMs < 0 || atMs < state.time || atMs > now || !Number.isFinite(now)) return skip('Stale or repeated source sequence.')
  const tick = { ...state, sequence, time: atMs }
  if (frame.transient) return skip('Transient view. Waiting for a stable reading.', tick)
  const values = normalize(plan, frame)
  if (!values) return skip('Invalid reading. Check the selected reader.')
  const previous = state.history.at(-1)
  const reading = JSON.stringify(values)
  if (state.reading === reading) return skip('Same reading. No new change.', tick)

  const roundEnd = plan.document.recipe.roundEnd
  const isRoundEnd = roundEnd !== undefined && values.facts[roundEnd.field] === roundEnd.value
  const startedNewRound = Boolean(
    roundEnd && state.roundEnded && !isRoundEnd && values.facts[roundEnd.field] != null,
  )
  const snapshot = { ...values, snapshotId: 's' + sequence, revision: state.revision + 1 }
  const baseForRetain = startedNewRound ? { ...tick, reading, lastRows: {} } : { ...tick, reading }
  const next = retain(baseForRetain, snapshot)
  const effectivePrevious = startedNewRound ? undefined : previous
  const rules = new Map<string, Memory>()
  const matched: string[] = []
  const matchedRules: MatchedRule[] = []
  let reason = !previous
    ? 'First reading. Waiting for a change.'
    : startedNewRound
      ? 'New round. Waiting for a change.'
      : 'No matching change.'
  let expiresAt: number | undefined
  let replyTimeoutMs: number | undefined
  for (const rule of plan.document.recipe.rules) {
    const rawMemory = state.rules.get(rule.id)
    const memory = startedNewRound
      ? (rule.frequency === 'oncePerMatch'
        ? undefined
        : rawMemory ? { active: false, fired: rawMemory.fired } : undefined)
      : rawMemory
    const result: Memory = { active: false, fired: memory?.fired }
    rules.set(rule.id, result)
    if ((rule.frequency === 'oncePerRun' || rule.frequency === 'oncePerMatch') && result.fired !== undefined) {
      reason = rule.frequency === 'oncePerMatch' ? 'Already celebrated this match.' : 'Already celebrated this run.'
      continue
    }
    const held = memory?.pending && memory.pending.until > atMs ? memory.pending : undefined
    const before = held?.before ?? effectivePrevious?.facts ?? {}
    const until = held?.until ?? atMs + rule.ttlMs
    const allList = rule.all ?? []
    const anyList = rule.any ?? []
    const allFalsified = allList.some(p => values.facts[p.field] != null && !test(p, before, values.facts))
    const allHasNull = allList.some(p => values.facts[p.field] == null)
    const anyPassed = anyList.length === 0 || anyList.some(p => values.facts[p.field] != null && test(p, before, values.facts))
    const anyUncertain = anyList.length > 0 && !anyPassed && anyList.some(p => values.facts[p.field] == null)
    if (!allFalsified && (allHasNull || anyUncertain)) {
      // Keep the pre-transition evidence only as long as this occurrence can matter.
      if (effectivePrevious) result.pending = { before, until }
      result.active = !!memory?.active
      reason = 'Uncertain reading. Waiting for confirmation.'
      continue
    }
    result.active = !allFalsified && !allHasNull && anyPassed
    const edge = allList.some(p => isEdgeOp(p.op))
      || anyList.some(p => values.facts[p.field] != null && isEdgeOp(p.op) && test(p, before, values.facts))
    if (!effectivePrevious || !result.active || (!edge && memory?.active)) continue
    if (now >= until) { reason = 'Moment expired.'; continue }
    if (result.fired !== undefined && atMs - result.fired < (rule.cooldownMs ?? 0)) {
      reason = 'Cooling down.'
      continue
    }
    result.fired = atMs
    matched.push(rule.id)
    const ruleReplyTimeout = rule.replyTimeoutMs ?? plan.document.recipe.replyTimeoutMs
    matchedRules.push({
      id: rule.id,
      sampleLine: rule.sampleLine,
      expiresAt: until,
      ...(ruleReplyTimeout !== undefined ? { replyTimeoutMs: ruleReplyTimeout } : {}),
    })
    expiresAt = expiresAt === undefined ? until : Math.max(expiresAt, until)
    if (ruleReplyTimeout !== undefined) {
      replyTimeoutMs = replyTimeoutMs === undefined ? ruleReplyTimeout : Math.max(replyTimeoutMs, ruleReplyTimeout)
    }
  }
  const caption = matchedRules.length
    ? matchedRules.map(r => r.sampleLine).join(' ')
    : undefined
  const nextRoundEnded = roundEnd
    ? (isRoundEnd ? true : (values.facts[roundEnd.field] == null ? Boolean(state.roundEnded) : false))
    : undefined
  return {
    state: { ...next, rules, ...(roundEnd ? { roundEnded: nextRoundEnded } : {}) },
    reason: matched.length ? 'Matched ' + matched.join(', ') : reason,
    matched,
    ...(matchedRules.length ? { matchedRules } : {}),
    caption,
    expiresAt,
    ...(replyTimeoutMs !== undefined ? { replyTimeoutMs } : {}),
    occurrenceId: matched.length ? 'event-' + sequence : undefined,
  }
}

export function correctObservation(plan: ModulePlan, state: Evidence, target: ActivitySnapshot, action: Correction) {
  if (action.runId !== state.source.runId || action.snapshotId !== target.snapshotId
    || action.revision !== target.revision) return
  const corrected = { ...target, revision: state.revision + 1 }
  if (action.type === 'correct') {
    const { row, slot, value } = action
    const slots = target.rows[row]
    if (!Object.hasOwn(target.rows, row) || !Number.isInteger(slot) || slot < 1 || slot > slots.length
      || !(value === null || short(value, 120))) return
    corrected.rows = { ...target.rows, [row]: slots.with(slot - 1, value) }
  } else {
    const { field, value } = action
    const specs = plan.document.recipe.reader.fields
    if (!Object.hasOwn(specs, field) || !valid(specs[field], value)) return
    corrected.facts = { ...target.facts, [field]: value }
    const rows = { ...target.rows }
    for (const row of plan.document.recipe.reader.rows ?? []) {
      if (row.when && row.when !== corrected.facts.phase) delete rows[row.id]
    }
    corrected.rows = rows
  }
  const history = state.history.map(s => s.snapshotId === target.snapshotId ? corrected : s)
  const lastRows = { ...state.lastRows }
  for (const [row, s] of Object.entries(lastRows)) {
    if (s.snapshotId !== target.snapshotId) continue
    if (Object.hasOwn(corrected.rows, row)) lastRows[row] = corrected
    else delete lastRows[row]
  }
  const rules = new Map(state.rules)
  if (history.at(-1) === corrected) {
    for (const [key, memory] of rules) rules.set(key, { ...memory, pending: undefined })
  }
  return { state: { ...state, revision: corrected.revision, history, lastRows, rules }, corrected }
}

export interface ReplayStep {
  example: number
  step: number
  matched: string[]
  expected: readonly string[]
  ok: boolean
  reason: string
  caption?: string
}

/** Used by Studio, the CLI and the registry. No I/O, clocks or user preferences. */
export function replayModule(plan: ModulePlan): ReplayStep[] {
  return plan.document.examples.flatMap(({ steps }, example) => {
    const binding = { runId: 'replay', sourceId: 'example', generation: example }
    let state = initialEvidence(binding)
    return steps.map(({ atMs, facts, rows, expect: expected }, step) => {
      const result = observe(plan, state, { ...binding, sequence: step, atMs, facts, rows }, atMs)
      const { reason, matched, caption } = result
      const ok = state !== result.state && expected.length === matched.length && expected.every(id => matched.includes(id))
      state = result.state
      return { example, step, matched, expected, ok, reason, caption }
    })
  })
}
