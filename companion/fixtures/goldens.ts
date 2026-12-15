import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  hasSetupVersion, type SetupDocument, type Pair, type ActivityEvent, type Offer,
} from '../src/contracts/index.ts'

function sample(name: string): unknown {
  return JSON.parse(readFileSync(new URL('../samples/' + name + '.json', import.meta.url), 'utf8'))
}

export function assertFields(value: object, allowed: readonly string[]) {
  assert.deepEqual(Object.keys(value).sort(), [...allowed].sort(), 'Unexpected request fields')
}

function strings(values: unknown[]) {
  assert.ok(values.length && values.every(v => typeof v === 'string' && v.trim()))
}

// These checks cover the fixed synthetic fixtures only. M1 owns general setup parsing.
export function validateSetup(data: unknown): SetupDocument {
  assert.ok(hasSetupVersion(data), 'Expected a v1 setup')
  const doc = data as SetupDocument
  assertFields(doc, ['format', 'version', 'name', 'creator', 'character', 'capabilities'])
  assertFields(doc.character, ['name', 'role', 'opening'])
  strings([doc.creator, doc.name, ...Object.values(doc.character)])
  const choices: SetupDocument['capabilities'] = [
    { kind: 'writer', requiredFor: 'conversation', select: 'ask' },
    { kind: 'voice', optional: true, language: 'en', prefer: 'device' },
    { kind: 'portrait', optional: true, pack: 'example.studio.harbor' },
    { kind: 'activity', optional: true, pack: 'example.creator.match', start: 'external' },
  ]
  assert.deepEqual(doc.capabilities, choices)
  return doc
}

interface Script {
  id: string
  character: string
  title: string
  turns: Pair[]
  draft?: string
}
export const setup = validateSetup(sample('lighthouse.setup'))
export const [harbor, orchard] = sample('private-scenes') as Script[]
assert.deepEqual([harbor.id, orchard.id], ['harbor', 'orchard'])
assert.equal(harbor.character, setup.character.name)
assert.notEqual(harbor.character, orchard.character)
strings([harbor.title, orchard.title, orchard.character, orchard.draft])
assert.equal(harbor.turns.length, 2)
assert.equal(orchard.turns.length, 0)
for (const pair of harbor.turns) {
  assertFields(pair, ['user', 'assistant'])
  strings([pair.user, pair.assistant])
}

interface Outcome {
  id: string
  owner: string
  inputs: string[]
  visible: string
  permitted: string[]
  counts: Record<string, number>
  forbidden: string[]
}

export function validateOutcomes(data: unknown) {
  assert.ok(Array.isArray(data))
  const cases = data as Outcome[]
  const owners = 'I1 I1 I1 I1 I1 I2 I2 I2 I3 I3 I4 I4 I4 I4 I5 I5 I5 R2 I6 I6'.split(' ')
  assert.deepEqual(cases.map(c => c.id).sort(), owners.map((_, i) => 'A' + String(i + 1).padStart(2, '0')))
  for (const c of cases) {
    assert.equal(c.owner, owners[Number(c.id.slice(1)) - 1])
    for (const list of [c.inputs, c.permitted, c.forbidden, [c.visible]]) strings(list)
    assert.ok(c.counts && !Array.isArray(c.counts) && Object.keys(c.counts).length)
    for (const n of Object.values(c.counts)) assert.ok(Number.isSafeInteger(n) && n >= 0)
  }
  return cases
}

const cases = validateOutcomes(sample('outcomes'))
export function outcome(id: string) {
  const item = cases.find(c => c.id === id)
  assert.ok(item, 'Unknown acceptance case')
  return structuredClone(item)
}
export function assertCounts(id: string, actual: Record<string, number>) {
  assert.deepEqual(actual, outcome(id).counts, id + ' disagrees with the expected effects')
}

type Step = { atMs: number } & (
  | { action: 'start' | 'stop' | 'answer'; text?: string; for?: string }
  | { id: string; kind: ActivityEvent['kind']; timeMs: number; expiresMs: number; facts: ActivityEvent['facts'] }
)
const launcher = sample('launcher') as { runId: string; source: string; steps: Step[] }
export function fakeActivity(runId = launcher.runId) {
  strings([runId, launcher.source])
  return launcher.steps.map(step => {
    if ('action' in step) return { ...step, runId }
    assert.ok(['status', 'observation', 'update', 'question'].includes(step.kind))
    assert.ok(step.expiresMs > step.timeMs && step.timeMs <= step.atMs)
    strings([step.id])
    for (const fact of Object.values(step.facts)) assert.ok(['boolean', 'string', 'number'].includes(typeof fact))
    const event: ActivityEvent = {
      id: step.id, runId, source: launcher.source, kind: step.kind, time: step.timeMs,
      expiresAt: step.expiresMs, facts: { ...step.facts },
    }
    return { atMs: step.atMs, event }
  })
}

type SampleOffer = {
  module: string; seller: string; edition: string; features: string[]
  billing: Offer['billing']; price: number; available: boolean; periodMs?: number
}
const commerce = sample('commerce') as {
  fictionalCosts: boolean; unit: string; offers: SampleOffer[]; events: { atMs: number; action: string }[]
}
assert.equal(commerce.fictionalCosts, true)
export const commerceEvents = commerce.events
export const offers = commerce.offers.map(o => {
  strings([o.seller, o.module, o.edition, commerce.unit])
  assert.ok(['permanent', 'subscription'].includes(o.billing))
  assert.ok(typeof o.available === 'boolean' && Number.isFinite(o.price) && o.price >= 0)
  const offer: Offer = {
    seller: o.seller, moduleId: o.module, edition: o.edition, billing: o.billing,
    capabilities: o.features.map(name => {
      if (name === 'portrait') return 'portrait'
      if (name === 'hosted writer') return 'writer'
      assert.ok(name === 'hosted voice' || name === 'device voice')
      return 'voice'
    }),
    price: o.price + ' fictional ' + commerce.unit,
    ...(o.periodMs ? { renewal: o.periodMs + ' ms' } : {}),
  }
  return { offer, available: o.available }
})
