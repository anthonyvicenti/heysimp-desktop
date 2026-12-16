import type { Fact, FieldSpec, ModuleDiagnostic, ModulePlan, ModuleV2, ReaderInput } from '../contracts/index.ts'
import {
  PackError, check, decode, keyName, moduleIdentity, object, packByteLimit, parsePack, publicId, read, text,
} from './parse.ts'
import { editionPattern, HOST_APP_VERSION, moduleSchema, type Shape } from './schema.ts'

export const unsafeTextPattern =
  /[<>\\\u0000-\u0008\u000b\u000c\u000e-\u001f]|(?:[a-z][a-z0-9+.-]*:|^|\s|\.\.)\/|\b(?:javascript|vbscript|data|file):(?=\S)/i

function freeze<T>(item: T): T {
  if (item && typeof item === 'object' && !Object.isFrozen(item)) {
    for (const child of Object.values(item)) freeze(child)
    Object.freeze(item)
  }
  return item
}
freeze(moduleSchema)

function matches(shape: Shape, value: unknown): boolean {
  if ('anyOf' in shape) return shape.anyOf.some(option => matches(option, value))
  if ('enum' in shape) return shape.enum.some(option => value === option)
  if (shape.type === 'object' && 'properties' in shape) {
    const tag = 'op' in shape.properties ? 'op' : 'type'
    const descriptor = value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, tag) : undefined
    return !!descriptor && 'value' in descriptor && matches(shape.properties[tag], descriptor.value)
  }
  return shape.type === 'null' ? value === null : typeof value === shape.type
}

// Walk only the host's own bounded schema. Produce a detached data record in canonical key order.
function copy(shape: Shape, value: unknown, path: string, budget: { steps: number }): unknown {
  if ('anyOf' in shape) {
    const branch = shape.anyOf.find(option => matches(option, value))
    check(branch, path, 'Use a supported field type, condition or scalar value.')
    return copy(branch, value, path, budget)
  }
  if ('enum' in shape) {
    check(matches(shape, value), path, 'Choose ' + shape.enum.join(' or ') + '.')
    return value
  }
  switch (shape.type) {
    case 'integer':
    case 'number':
      check(typeof value === 'number' && value >= shape.minimum && value <= shape.maximum
        && (shape.type === 'number' || Number.isSafeInteger(value)), path,
        `Use a ${shape.type} in the range ${shape.minimum} to ${shape.maximum}.`)
      return value === 0 ? 0 : value
    case 'boolean':
    case 'null':
      check(matches(shape, value), path, 'Choose a valid value.')
      return value
    case 'string': {
      const result = text(value, path, shape.maxLength)
      check(new RegExp(shape.pattern).test(result), path, 'Use the expected identifier or numeric edition format.')
      const bad = unsafeTextPattern.exec(result)
      check(!bad, path, `Use plain text without markup, paths or external addresses (disallowed token "${bad?.[0]}").`)
      return result
    }
    case 'array': {
      check(Array.isArray(value) && value.length >= shape.minItems && value.length <= shape.maxItems
        && Reflect.ownKeys(value).length === value.length + 1, path,
        `Expected a dense list of ${shape.minItems} to ${shape.maxItems} entries.`)
      if (/^examples\[\d+\]\.steps$/.test(path)) {
        budget.steps += value.length
        check(budget.steps <= 256, path, 'Keep at most 256 steps across all examples.')
      }
      const seen = new Set<string>()
      return Array.from({ length: value.length }, (_, index) => {
        const field = `${path}[${index}]`
        const item = copy(shape.items, read(value, String(index), field), field, budget)
        if (shape.uniqueItems) {
          const key = JSON.stringify(item)
          check(!seen.has(key), field, 'Remove the duplicate entry.')
          seen.add(key)
        }
        return item
      })
    }
    case 'object': {
      const source = object(value, path || '$')
      const keys = Reflect.ownKeys(source)
      const child = (name: PropertyKey) => (path ? path + '.' : '') + keyName(name)
      if ('properties' in shape) {
        for (const field of shape.required) check(Object.hasOwn(source, field), child(field), 'Add this required field.')
      } else {
        check(keys.length >= shape.minProperties && keys.length <= shape.maxProperties, path,
          `Expected ${shape.minProperties} to ${shape.maxProperties} fields.`)
      }
      const entries = keys.map(key => {
        const field = child(key)
        check(typeof key === 'string' && !Object.hasOwn(Object.prototype, key), field, 'Choose a different field name.')
        if ('properties' in shape) check(Object.hasOwn(shape.properties, key), field, 'Remove this unsupported field.')
        else copy(shape.propertyNames, key, field, budget)
        return key
      })
      return Object.fromEntries(entries.sort().map(key => {
        const field = child(key)
        const spec = 'properties' in shape ? shape.properties[key] : shape.additionalProperties
        return [key, copy(spec, read(source, key, field), field, budget)]
      }))
    }
  }
}

export function validFact(spec: FieldSpec, value: unknown): value is Fact {
  switch (spec.type) {
    case 'boolean': return typeof value === 'boolean'
    case 'text': return typeof value === 'string' && value.length <= 512 && !!value.trim() && !value.includes('\0')
    case 'choice': return typeof value === 'string' && spec.values.includes(value)
    case 'integer':
    case 'number': return typeof value === 'number' && value >= spec.min && value <= spec.max
      && (spec.type !== 'integer' || Number.isSafeInteger(value))
  }
}

function semantics(doc: ModuleV2) {
  const { reader, rules } = doc.recipe
  const { fields, inputs, rows = [] } = reader
  const expected = reader.kind === 'visual' ? ['sample', 'image', 'window', 'connector'] : ['sample', 'connector']
  const visualConnectorOnly = reader.kind === 'visual' && inputs.includes('connector')
    && !inputs.includes('image') && !inputs.includes('window')
  check(inputs.includes('sample') && !visualConnectorOnly && inputs.every(input => expected.includes(input)), 'recipe.reader.inputs',
    visualConnectorOnly
      ? 'Use reader kind "facts" for a connector-only module, or add image or window for hybrid visual support.'
      : 'Include sample and use only ' + expected.join(', ') + '.')
  for (const [key, field] of Object.entries(fields)) {
    if (field.type === 'integer' || field.type === 'number') {
      check(validFact(field, field.min) && validFact(field, field.max), 'recipe.reader.fields.' + key,
        'Set an ordered range matching the number type.')
    }
  }
  const rowIds = new Set<string>()
  rows.forEach(({ id, when }, index) => {
    const path = `recipe.reader.rows[${index}]`
    check(!rowIds.has(id) && !Object.hasOwn(fields, id) && !Object.hasOwn(Object.prototype, id), path + '.id',
      'Choose a distinct row identifier.')
    rowIds.add(id)
    if (when !== undefined) check(fields.phase?.type === 'choice' && fields.phase.values.includes(when),
      path + '.when', 'Choose one of the declared phase values.')
  })
  const settingIds = new Set<string>()
  const settingsList = reader.settings ?? []
  if (settingsList.length > 0) {
    check(inputs.includes('connector'), 'recipe.reader.settings', 'Connector settings require "connector" in reader.inputs.')
  }
  settingsList.forEach((setting, index) => {
    const path = `recipe.reader.settings[${index}]`
    check(!settingIds.has(setting.id) && !Object.hasOwn(Object.prototype, setting.id), path + '.id',
      'Choose a distinct setting identifier.')
    settingIds.add(setting.id)
    if (setting.type === 'choice' && setting.default !== undefined) {
      check(setting.values.includes(setting.default), path + '.default', 'Default value must be one of the declared choices.')
    }
    if (setting.type === 'number') {
      if (setting.min !== undefined && setting.max !== undefined) {
        check(setting.min <= setting.max, path, 'Set a minimum value less than or equal to the maximum.')
      }
      if (setting.default !== undefined) {
        check(
          (setting.min === undefined || setting.default >= setting.min)
          && (setting.max === undefined || setting.default <= setting.max),
          path + '.default',
          'Default value must be within the declared number range.',
        )
      }
    }
  })
  if (doc.recipe.roundEnd) {
    const { field, value } = doc.recipe.roundEnd
    check(Object.hasOwn(fields, field), 'recipe.roundEnd.field', 'Choose a declared field.')
    check(validFact(fields[field], value), 'recipe.roundEnd.value', 'Use a value within the declared field range or choices.')
  }
  const numericOps = new Set(['gt', 'gte', 'lt', 'lte', 'crossDownTo', 'crossBelow', 'crossAbove'])
  const ids = new Set<string>()
  rules.forEach((rule, index) => {
    const path = `recipe.rules[${index}]`
    check(!ids.has(rule.id), path + '.id', 'Use a unique rule name.')
    ids.add(rule.id)
    check(rule.frequency === 'perOccurrence' || rule.cooldownMs === undefined, path + '.cooldownMs',
      'Only recurring events have a cooldown.')
    check(rule.frequency !== 'oncePerMatch' || doc.recipe.roundEnd !== undefined, path + '.frequency',
      'oncePerMatch requires recipe.roundEnd to declare when a round or match ends.')
    check(Boolean(rule.all?.length || rule.any?.length), path, 'Add at least one condition under all or any.')
    const checkPredicateList = (branch: 'all' | 'any', list: readonly import('../contracts/index.ts').Predicate[] | undefined) => {
      list?.forEach((condition, i) => {
        const field = `${path}.${branch}[${i}]`
        const spec = fields[condition.field]
        check(Object.hasOwn(fields, condition.field), field + '.field', 'Choose a declared field.')
        if (condition.op === 'changed') return
        if (numericOps.has(condition.op)) {
          check(spec.type === 'integer' || spec.type === 'number', field + '.op', 'Numeric comparison requires an integer or number field.')
        }
        check(validFact(spec, condition.value), field + '.value', 'Use a value within the declared field range or choices.')
      })
    }
    checkPredicateList('all', rule.all)
    checkPredicateList('any', rule.any)
  })
  doc.examples.forEach((example, e) => {
    let last = -1
    example.steps.forEach((step, index) => {
      const path = `examples[${e}].steps[${index}]`
      check(step.atMs > last, path + '.atMs', 'Move the step after the preceding observation.')
      last = step.atMs
      for (const [key, value] of Object.entries(step.facts)) {
        check(Object.hasOwn(fields, key) && (value === null || validFact(fields[key], value)),
          path + '.facts.' + key, 'Choose a declared field and an allowed value or null.')
      }
      for (const key of Object.keys(step.rows ?? {})) {
        const row = rows.find(row => row.id === key)
        check(row && (row.when === undefined || row.when === step.facts.phase),
          path + '.rows.' + key, 'Choose a row visible in this phase.')
      }
      step.expect.forEach((id, i) => check(ids.has(id), `${path}.expect[${i}]`, 'Choose a declared rule ID.'))
    })
  })
}

export function compileModule(input: unknown): ModulePlan {
  const data = object(decode(input), '$')
  check(read(data, 'format', 'format') === 'heysimp.module', 'format', 'Choose a module file.')
  check(read(data, 'version', 'version') === 2, 'version', 'Unsupported version. Choose a v2 module.')
  const rawMinApp = Object.hasOwn(data, 'minAppVersion') ? read(data, 'minAppVersion', 'minAppVersion') : undefined
  if (typeof rawMinApp === 'string' && new RegExp(editionPattern).test(rawMinApp)) {
    check(compareEditions(rawMinApp, HOST_APP_VERSION) <= 0, 'minAppVersion',
      `This module requires HeySimp Desktop ${rawMinApp} or newer (current ${HOST_APP_VERSION}).`)
  }
  const document = copy(moduleSchema, data, '', { steps: 0 }) as ModuleV2
  check(new TextEncoder().encode(JSON.stringify(document)).length <= packByteLimit, '$', 'Document exceeds 256 KiB.')
  const qualifiedId = publicId(moduleIdentity(document), 'moduleId', true)
  if (document.derivedFrom) {
    const parent = publicId(document.derivedFrom.qualifiedId, 'derivedFrom.qualifiedId', true)
    check(parent !== qualifiedId, 'derivedFrom.qualifiedId', 'A remix needs its own identity.')
  }
  if (document.minAppVersion) {
    check(compareEditions(document.minAppVersion, HOST_APP_VERSION) <= 0, 'minAppVersion',
      `This module requires HeySimp Desktop ${document.minAppVersion} or newer (current ${HOST_APP_VERSION}).`)
  }
  semantics(document)
  const { reader, references = [] } = document.recipe
  return freeze({
    document, qualifiedId,
    access: { inputs: reader.inputs, fields: Object.keys(reader.fields), rows: reader.rows?.map(row => row.id) ?? [], references },
  })
}

export function parseDocument(input: unknown) {
  const data = object(decode(input), '$')
  if (read(data, 'format', 'format') === 'heysimp.module' && read(data, 'version', 'version') === 2) {
    return compileModule(data).document
  }
  return parsePack(data)
}

export function encodeModule(input: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(compileModule(input).document))
}

export function compareEditions(a: string, b: string): number {
  const valid = new RegExp(editionPattern)
  check([a, b].every(value => typeof value === 'string' && value.length <= 64 && valid.test(value)),
    'edition', 'Use three numeric edition components.')
  const left = a.split('.')
  const right = b.split('.')
  for (let i = 0; i < 3; i++) {
    const difference = left[i].length - right[i].length
    if (difference !== 0) return Math.sign(difference)
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1
  }
  return 0
}

export function moduleDiagnostic(error: unknown): ModuleDiagnostic {
  if (!(error instanceof PackError)) return { code: 'invalid', path: '$', message: 'Invalid module.', remedy: 'Choose a v2 file.' }
  const path = error.field
  const code = ['version', 'minAppVersion', 'recipe.reader.version', 'hostVersions[0]'].includes(path) ? 'unsupported'
    : error.message.includes('256 KiB') ? 'limit' : 'invalid'
  return { path, code, message: error.message, remedy: error.message.slice(path.length + 3) }
}

export function moduleCompatibility(plan: ModulePlan, availableInputs: readonly ReaderInput[] = ['sample']) {
  const usable = plan.access.inputs.filter(input => availableInputs.includes(input))
  const missing = plan.access.inputs.filter(input => !availableInputs.includes(input))
  return { compatible: usable.length > 0, usable, missing }
}
