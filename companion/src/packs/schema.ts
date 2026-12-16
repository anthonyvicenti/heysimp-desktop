/** Structural JSON Schema for authoring tools. Run compileModule for cross-field constraints. */
export const referenceIdPattern = '^[a-z0-9]+(?:-[a-z0-9]+)*\\.[a-z0-9]+(?:[.-][a-z0-9]+)*$'
export const HOST_APP_VERSION = '0.5.27'

export type Shape =
  | { enum: readonly (string | number)[] }
  | { type: 'string'; maxLength: number; pattern: string }
  | { type: 'integer' | 'number'; minimum: number; maximum: number }
  | { type: 'boolean' | 'null' }
  | { type: 'object'; properties: Record<string, Shape>; required: string[]; additionalProperties: false }
  | { type: 'object'; propertyNames: Shape; additionalProperties: Shape; minProperties: number; maxProperties: number }
  | { type: 'array'; items: Shape; minItems: number; maxItems: number; uniqueItems: boolean }
  | { anyOf: Shape[] }

const choice = (...values: (number | string)[]): Shape => ({ enum: values })
const text = (maxLength: number, pattern = '\\S'): Shape => ({ type: 'string', maxLength, pattern })
const integer = (minimum: number, maximum: number): Shape => ({ type: 'integer', minimum, maximum })
const list = (items: Shape, minItems: number, maxItems: number, uniqueItems = false): Shape =>
  ({ type: 'array', items, minItems, maxItems, uniqueItems })
const record = (properties: Record<string, Shape>, optional: string[] = []): Shape => ({
  type: 'object', properties, required: Object.keys(properties).filter(key => !optional.includes(key)), additionalProperties: false,
})
const id = text(64, '^[a-zA-Z][a-zA-Z0-9_-]*$')
const dictionary = (additionalProperties: Shape, minProperties: number, maxProperties: number): Shape =>
  ({ type: 'object', propertyNames: id, additionalProperties, minProperties, maxProperties })

const numeric: Shape = { type: 'number', minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }
const scalar: Shape = { anyOf: [numeric, { type: 'boolean' }, text(512)] }
const fieldPresentation = {
  label: text(40),
  hudPriority: integer(1, 32),
  volatile: { type: 'boolean' as const },
}
const fieldPresentationOptional = ['label', 'hudPriority', 'volatile']
const field: Shape = {
  anyOf: [
    record({ type: choice('integer', 'number'), min: numeric, max: numeric, ...fieldPresentation }, fieldPresentationOptional),
    record({ type: choice('choice'), values: list(text(80), 1, 64, true), ...fieldPresentation }, fieldPresentationOptional),
    record({ type: choice('boolean', 'text'), ...fieldPresentation }, fieldPresentationOptional),
  ],
}
const target = record({
  name: text(80),
  windows: list(text(80), 1, 8, true),
  hint: text(240),
}, ['windows', 'hint'])
const setting: Shape = {
  anyOf: [
    record({ id, type: choice('boolean'), label: text(80), description: text(240), default: { type: 'boolean' } }, ['description', 'default']),
    record({ id, type: choice('text', 'path'), label: text(80), description: text(240), default: text(240) }, ['description', 'default']),
    record({ id, type: choice('number'), label: text(80), description: text(240), min: numeric, max: numeric, default: numeric }, ['description', 'min', 'max', 'default']),
    record({ id, type: choice('choice'), label: text(80), description: text(240), values: list(text(80), 1, 32, true), default: text(80) }, ['description', 'default']),
  ],
}
const reader = record({
  kind: choice('visual', 'facts'), version: choice(1),
  inputs: list(choice('sample', 'image', 'window', 'connector'), 1, 4, true),
  fields: dictionary(field, 1, 32),
  rows: list(record({ id, hint: text(256), when: text(80) }, ['when']), 0, 8),
  target,
  settings: list(setting, 0, 12),
}, ['rows', 'target', 'settings'])
const predicate: Shape = {
  anyOf: [
    record({ op: choice('changed'), field: id }),
    record({ op: choice('eq', 'neq'), field: id, value: scalar }),
    record({ op: choice('gt', 'gte', 'lt', 'lte', 'crossDownTo', 'crossBelow', 'crossAbove'), field: id, value: numeric }),
  ],
}
const rule = record({
  id,
  all: list(predicate, 1, 8, true),
  any: list(predicate, 1, 8, true),
  frequency: choice('oncePerRun', 'oncePerMatch', 'perOccurrence'),
  cooldownMs: integer(0, 86_400_000), ttlMs: integer(1000, 30000), replyTimeoutMs: integer(1000, 30000), sampleLine: text(240),
}, ['all', 'any', 'cooldownMs', 'replyTimeoutMs'])
const roundEnd = record({ field: id, value: scalar })
const step = record({
  atMs: integer(0, 86_400_000),
  facts: dictionary({ anyOf: [scalar, { type: 'null' }] }, 0, 32),
  rows: dictionary(list({ anyOf: [text(120), { type: 'null' }] }, 0, 16), 0, 8),
  expect: list(id, 0, 32, true),
}, ['rows'])
export const editionPattern = '^(0|[1-9][0-9]*)(\\.(0|[1-9][0-9]*)){2}$'
const edition = text(64, editionPattern)

export const moduleSchema = record({
  format: choice('heysimp.module'), version: choice(2),
  publisherId: text(128, '^[a-z0-9]+([.-][a-z0-9]+)*$'),
  moduleId: text(128, '^[a-z0-9]+(-[a-z0-9]+)*$'), edition,
  hostVersions: list(choice(2), 1, 1),
  minAppVersion: edition,
  capabilities: list(choice('activity'), 1, 1),
  remix: choice('closed', 'with-credit'),
  derivedFrom: record({ qualifiedId: text(128), edition, credit: text(120) }),
  title: text(80), summary: text(300),
  recipe: record({
    reader, context: text(2048), feedback: text(1024),
    references: list(text(64, referenceIdPattern), 0, 8, true),
    proactive: choice('rules', 'changes'),
    sessionMinutes: integer(5, 480),
    replyTimeoutMs: integer(1000, 30000),
    roundEnd,
    rules: list(rule, 1, 32),
  }, ['references', 'proactive', 'sessionMinutes', 'replyTimeoutMs', 'roundEnd']),
  examples: list(record({ name: text(80), steps: list(step, 1, 256) }), 1, 256),
}, ['minAppVersion', 'remix', 'derivedFrom'])
