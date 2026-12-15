import type { Fact, FieldSpec, ModuleDraft, ModuleV2, Predicate } from '../contracts/index.ts'
import { compileModule, encodeModule, moduleDiagnostic, PackError } from '../packs/index.ts'
import { replayModule } from '../activities/evidence.ts'

type Editable<T> = { -readonly [K in keyof T]: Editable<T[K]> }
export type WorkingCopy = Editable<ModuleV2>
export type Field = Editable<FieldSpec>
export type Condition = Editable<Predicate>
export type Step = WorkingCopy['examples'][number]['steps'][number]

export function editCopy(document: ModuleV2): WorkingCopy {
  return JSON.parse(JSON.stringify(document))
}

function identity(draftId: string) {
  const suffix = draftId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 56)
  if (!suffix) throw Error('Choose a new draft ID.')
  return { publisherId: 'local', moduleId: 'activity-' + suffix, edition: '1.0.0' }
}

/** The host supplies a fresh ID. No scenes, permissions or device configuration enter the file. */
export function newDraft(kind: 'window' | 'blank', draftId: string): ModuleDraft {
  const visual = kind === 'window'
  const document: ModuleV2 = {
    format: 'heysimp.module', version: 2, hostVersions: [2], capabilities: ['activity'],
    ...identity(draftId), remix: 'closed', title: visual ? 'Follow along' : 'Untitled activity',
    summary: 'Notice a change and react once.',
    recipe: {
      reader: {
        kind: 'visual', version: 1, inputs: visual ? ['sample', 'image', 'window'] : ['sample'],
        fields: { step: { type: 'integer', min: 1, max: 100 } },
      },
      context: 'Watch for the current step. Leave unclear values unknown.',
      feedback: 'Keep it short. Stay quiet while the same step is visible.',
      rules: [{
        id: 'new-step', all: [{ op: 'changed', field: 'step' }],
        frequency: 'oncePerRun', ttlMs: 5000, sampleLine: 'Here comes the next step!',
      }],
    },
    examples: [{ name: 'First change', steps: [
      { atMs: 0, facts: { step: 1 }, expect: [] },
      ...(visual ? [{ atMs: 1000, facts: { step: 2 }, expect: ['new-step'] }] : []),
    ] }],
  }
  return { draftId, revision: 0, document: compileModule(document).document }
}

export function remixDraft(parent: ModuleV2, digest: string, draftId: string): ModuleDraft {
  const { document, qualifiedId } = compileModule(parent)
  if (document.remix !== 'with-credit') throw Error('The creator has not enabled remixes.')
  const child = compileModule({
    ...document, ...identity(draftId), remix: 'closed', title: ('My ' + document.title).slice(0, 80),
    derivedFrom: { qualifiedId, edition: document.edition, credit: document.publisherId.slice(0, 120) },
  }).document
  return { draftId, revision: 0, parentDigest: digest, document: child }
}

export function saveCandidate(current: ModuleDraft, incoming: unknown): ModuleDraft {
  if (!incoming || typeof incoming !== 'object' || !('draftId' in incoming) || !('revision' in incoming)
    || incoming.draftId !== current.draftId || incoming.revision !== current.revision
    || ('parentDigest' in incoming ? incoming.parentDigest : undefined) !== current.parentDigest
    || !('document' in incoming)) throw Error('This draft has changed. Reopen the latest revision.')
  const { document } = compileModule(incoming.document)
  const parent = current.document.derivedFrom
  const next = document.derivedFrom
  if (next?.qualifiedId !== parent?.qualifiedId || next?.edition !== parent?.edition || next?.credit !== parent?.credit) {
    throw Error('Keep the original creator credit.')
  }
  return { ...current, document }
}

export function checkDraft(document: ModuleV2) {
  try {
    const plan = compileModule(document)
    const timeline = replayModule(plan)
    return { plan, timeline, ready: timeline.every(step => step.ok) }
  } catch (error) {
    return { error: moduleDiagnostic(error), timeline: [], ready: false }
  }
}

export function exportDraft(document: ModuleV2): Uint8Array {
  const plan = compileModule(document)
  const different = replayModule(plan).find(item => !item.ok)
  if (different) throw new PackError(`examples[${different.example}].steps[${different.step}].expect`,
    'Replay and check the expected reaction before sharing.')
  return encodeModule(plan.document)
}

export function fact(text: string, spec?: FieldSpec): Fact | null {
  if (!text.trim()) return null
  if (spec?.type === 'boolean') return text === 'true'
  if (spec?.type === 'integer' || spec?.type === 'number') return Number(text)
  return text
}

export function defaultValue(spec?: FieldSpec): Fact {
  if (!spec || spec.type === 'text') return 'visible'
  if (spec.type === 'choice') return spec.values[0] ?? ''
  if (spec.type === 'boolean') return true
  return 'min' in spec ? spec.min : ''
}

export function nextName(prefix: string, used: readonly string[]) {
  let number = 1
  while (used.includes(prefix + number)) number++
  return prefix + number
}

export function renameField(work: WorkingCopy, from: string, to: string) {
  if (from === to) return
  const { fields } = work.recipe.reader
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(to) || Object.hasOwn(fields, to) || Object.hasOwn(Object.prototype, to)) {
    throw Error('Give this field a unique name beginning with a letter. Use letters, numbers, hyphens or underscores.')
  }
  fields[to] = fields[from]
  delete fields[from]
  for (const rule of work.recipe.rules) {
    for (const condition of [...(rule.all ?? []), ...(rule.any ?? [])]) {
      if (condition.field === from) condition.field = to
    }
  }
  for (const example of work.examples) for (const { facts } of example.steps) {
    if (Object.hasOwn(facts, from)) {
      facts[to] = facts[from]
      delete facts[from]
    }
  }
}

export function removeField(work: WorkingCopy, field: string) {
  if (Object.keys(work.recipe.reader.fields).length < 2) throw Error('Keep at least one observation.')
  if (work.recipe.rules.some(rule => [...(rule.all ?? []), ...(rule.any ?? [])].some(p => p.field === field))) {
    throw Error('Change the rules that use this field first.')
  }
  delete work.recipe.reader.fields[field]
  for (const example of work.examples) for (const step of example.steps) delete step.facts[field]
}

export function removeRule(work: WorkingCopy, index: number) {
  if (work.recipe.rules.length < 2) throw Error('Keep at least one rule.')
  const [removed] = work.recipe.rules.splice(index, 1)
  for (const example of work.examples) for (const step of example.steps) {
    step.expect = step.expect.filter(id => id !== removed.id)
  }
}

/** Generate a transition from a numeric threshold. Keep earlier examples for comparison. */
export function addDropExample(
  work: WorkingCopy,
  ruleIndex: number,
  conditionIndex: number,
  branch: 'all' | 'any' = 'all',
) {
  const rule = work.recipe.rules[ruleIndex]
  const list = (branch === 'any' ? rule.any : rule.all) ?? []
  const condition = list[conditionIndex]
  if (!condition || (condition.op !== 'crossDownTo' && condition.op !== 'crossBelow')) throw Error('Choose a drop first.')
  const { field, value } = condition
  const spec = work.recipe.reader.fields[field]
  if (!spec || (spec.type !== 'integer' && spec.type !== 'number') || !Number.isFinite(value) || spec.max < value + 1) {
    throw Error('Choose a threshold below the maximum.')
  }
  const targetValue = condition.op === 'crossBelow' ? Math.max(spec.min, value - 1) : value
  const required = [...(rule.all ?? []), ...(branch === 'any' ? [condition] : [])]
  const facts = Object.fromEntries(required.map(p => {
    const spec = work.recipe.reader.fields[p.field]
    return [p.field, p.op === 'changed' ? defaultValue(spec)
      : p.op === 'gt' || p.op === 'crossAbove' ? p.value + 1
      : p.op === 'lt' || p.op === 'crossBelow' ? Math.max('min' in spec ? spec.min : p.value - 1, p.value - 1)
      : p.value]
  }))
  const next = { ...facts, [field]: targetValue }
  work.examples.push({ name: (field + ' drops ' + (condition.op === 'crossBelow' ? 'below ' : 'to ') + value).slice(0, 80), steps: [
    { atMs: 0, facts: { ...facts, [field]: value + 1 }, expect: [] },
    { atMs: 1000, facts: { ...next }, expect: [rule.id] },
    { atMs: 2000, facts: { ...next }, expect: [] },
  ] })
}
