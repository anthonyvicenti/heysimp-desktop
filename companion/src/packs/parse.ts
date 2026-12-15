import type { Category, ModuleManifest, SetupChoice, SetupDocument } from '../contracts/index.ts'

export type PackKind = ModuleManifest['capabilities'][number]
export const kinds = ['writer', 'voice', 'portrait', 'activity', 'playback'] as const satisfies readonly PackKind[]
const categories = ['text', 'character', 'pins', 'history', 'recap', 'speech', 'audio', 'facts'] as const satisfies readonly Category[]
export const packByteLimit = 256 * 1024

export class PackError extends Error {
  readonly field: string

  constructor(field: string, message: string) {
    super(`${field} · ${message}`)
    this.name = 'PackError'
    this.field = field
  }
}

export function check(condition: unknown, field: string, message: string): asserts condition {
  if (!condition) throw new PackError(field, message)
}

export function keyName(key: PropertyKey): string {
  return typeof key === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(key) ? key : '[unknown field]'
}

// JSON.parse keeps only the last occurrence. Check keys on the already syntax-checked wire text.
function uniqueKeys(source: string) {
  const stack: Set<string>[] = []
  for (const [token] of source.matchAll(/[{}]|"(?:[^"\\]|\\.)*"\s*:?/g)) {
    if (token === '{') stack.push(new Set())
    else if (token === '}') stack.pop()
    else if (token.endsWith(':')) {
      const key: string = JSON.parse(token.slice(0, -1))
      const keys = stack.at(-1)!
      check(!keys.has(key), keyName(key), 'Remove the duplicate JSON field.')
      keys.add(key)
    }
  }
}

export function decode(input: unknown): unknown {
  if (input instanceof Uint8Array) {
    check(input.byteLength <= packByteLimit, '$', 'File exceeds 256 KiB.')
    try {
      input = new TextDecoder('utf-8', { fatal: true }).decode(input)
    } catch {
      throw new PackError('$', 'Use UTF-8 text.')
    }
  }
  if (typeof input !== 'string') return input
  check(input.length <= packByteLimit && new TextEncoder().encode(input).length <= packByteLimit,
    '$', 'File exceeds 256 KiB.')
  let data: unknown
  try {
    data = JSON.parse(input)
  } catch {
    throw new PackError('$', 'Supply a complete JSON document.')
  }
  uniqueKeys(input)
  return data
}

export function object(input: unknown, field: string): Record<string, unknown> {
  check(input && typeof input === 'object' && !Array.isArray(input)
    && [Object.prototype, null].includes(Object.getPrototypeOf(input)), field, 'Expected a plain object.')
  return input as Record<string, unknown>
}

export function read(input: object, key: string, path: string): unknown {
  const property = Object.getOwnPropertyDescriptor(input, key)
  check(property && 'value' in property && property.enumerable, path, 'Expected a data field.')
  return property.value
}

function fields(input: object, path: string, allowed: readonly string[]) {
  for (const key of Reflect.ownKeys(input)) {
    const field = path ? path + '.' + keyName(key) : keyName(key)
    check(typeof key === 'string' && allowed.includes(key), field, 'Remove this field. Only portable v1 data is allowed.')
    read(input, key, field)
  }
}

export function text(input: unknown, path: string, limit = 256, allowEmpty = false) {
  check(typeof input === 'string' && input.length <= limit && (allowEmpty || input.trim())
    && !/[\u0000\ud800-\udfff]/u.test(input), path,
    `Expected ${allowEmpty ? '' : 'nonblank '}text up to ${limit} characters.`)
  return input
}

function oneOf<T extends string | true>(input: unknown, path: string, ...values: T[]): T {
  const value = values.find(candidate => candidate === input)
  check(value !== undefined, path, 'Expected ' + values.join(' or ') + '.')
  return value
}

function list<T>(input: unknown, path: string, min: number, max: number,
  parse: (input: unknown, field: string) => T, identity: (value: T) => unknown = value => value): T[] {
  check(Array.isArray(input) && input.length >= min && input.length <= max, path,
    `Expected a list of ${min} to ${max} entries.`)
  check(Reflect.ownKeys(input).length === input.length + 1, path, 'Use a dense list with no extra fields.')
  const seen = new Set()
  return Array.from({ length: input.length }, (_, index) => {
    const item = `${path}[${index}]`
    const value = parse(read(input, String(index), item), item)
    const id = identity(value)
    check(!seen.has(id), item, 'Remove the duplicate entry.')
    seen.add(id)
    return value
  })
}

export function publicId(input: unknown, path: string, qualified = false) {
  const id = text(input, path, 128)
  check(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id) && (!qualified || id.includes('.')), path,
    'Use a public identifier such as example.studio.harbor.')
  return id
}

function choice(input: unknown, path: string): SetupChoice {
  const item = object(input, path)
  const kind = oneOf(read(item, 'kind', path + '.kind'), path + '.kind', 'writer', 'voice', 'portrait', 'activity')
  if (kind === 'writer') {
    fields(item, path, ['kind', 'requiredFor', 'select'])
    return { kind, requiredFor: oneOf(item.requiredFor, path + '.requiredFor', 'conversation'),
      select: oneOf(item.select, path + '.select', 'ask') }
  }
  const optional = oneOf(read(item, 'optional', path + '.optional'), path + '.optional', true)
  if (kind === 'voice') {
    fields(item, path, ['kind', 'optional', 'language', 'prefer'])
    const language = text(item.language, path + '.language', 35)
    check(/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(language), path + '.language',
      'Use a language tag such as en or en-US.')
    return { kind, optional, language, prefer: oneOf(item.prefer, path + '.prefer', 'device') }
  }
  fields(item, path, kind === 'activity' ? ['kind', 'optional', 'pack', 'start'] : ['kind', 'optional', 'pack'])
  const pack = publicId(item.pack, path + '.pack', true)
  if (kind === 'portrait') return { kind, optional, pack }
  return { kind, optional, pack, start: oneOf(item.start, path + '.start', 'external') }
}

function setup(input: Record<string, unknown>): SetupDocument {
  fields(input, '', ['format', 'version', 'name', 'creator', 'character', 'capabilities'])
  const person = object(input.character, 'character')
  fields(person, 'character', ['name', 'role', 'opening', 'description', 'personality'])
  const prose = (key: string) => text(person[key], 'character.' + key, 16384, true)
  return {
    format: 'heysimp.setup', version: 1, name: text(input.name, 'name'), creator: text(input.creator, 'creator'),
    character: {
      name: text(person.name, 'character.name'), role: prose('role'), opening: prose('opening'),
      ...(Object.hasOwn(person, 'description') && { description: prose('description') }),
      ...(Object.hasOwn(person, 'personality') && { personality: prose('personality') }),
    },
    capabilities: list(input.capabilities, 'capabilities', 0, 4, choice, item => item.kind),
  }
}

export function moduleIdentity({ publisherId, moduleId }: Pick<ModuleManifest, 'publisherId' | 'moduleId'>) {
  return moduleId.includes('.') ? moduleId : publisherId + '.' + moduleId
}

function asset(input: unknown, path: string) {
  const id = text(input, path, 128)
  check(/^[a-zA-Z0-9][a-zA-Z0-9_-]*\.(?:json|txt|png|jpg|jpeg|gif|webp|avif|wav)$/i.test(id), path,
    'Use a plain data filename such as portrait.png, with no directories or external address.')
  return id
}

function manifest(input: Record<string, unknown>): ModuleManifest {
  fields(input, '', ['format', 'version', 'publisherId', 'moduleId', 'edition', 'hostVersions', 'capabilities', 'assets', 'access'])
  const publisherId = publicId(input.publisherId, 'publisherId')
  const moduleId = publicId(input.moduleId, 'moduleId')
  const qualified = moduleIdentity({ publisherId, moduleId })
  check(qualified.length <= 128 && qualified.slice(0, qualified.lastIndexOf('.')) === publisherId, 'moduleId',
    'Use a single name or a full identifier in this publisher’s namespace, up to 128 characters total.')
  const edition = text(input.edition, 'edition', 64)
  check(/^[a-zA-Z0-9]+(?:[._-][a-zA-Z0-9]+)*$/.test(edition), 'edition', 'Use a public edition such as 1.2.0.')
  return {
    format: 'heysimp.module', version: 1, publisherId, moduleId, edition,
    hostVersions: list(input.hostVersions, 'hostVersions', 1, 32, (n, field) => {
      check(typeof n === 'number' && Number.isSafeInteger(n) && n > 0, field, 'Expected a positive host version.')
      return n
    }),
    capabilities: list(input.capabilities, 'capabilities', 1, kinds.length, (v, field) => oneOf(v, field, ...kinds)),
    assets: list(input.assets, 'assets', 0, 256, asset, id => id.toLowerCase()),
    access: list(input.access, 'access', 0, categories.length, (v, field) => oneOf(v, field, ...categories)),
  }
}

function header(input: unknown, expected?: SetupDocument['format'] | ModuleManifest['format']) {
  const data = object(decode(input), '$')
  const format = oneOf(read(data, 'format', 'format'), 'format', 'heysimp.setup', 'heysimp.module')
  if (expected) check(format === expected, 'format', 'Expected a ' + expected + ' document.')
  check(read(data, 'version', 'version') === 1, 'version', 'Unsupported version. Supply version 1.')
  return data
}

function bounded<T extends SetupDocument | ModuleManifest>(result: T) {
  check(new TextEncoder().encode(JSON.stringify(result)).length <= packByteLimit, '$', 'Document exceeds 256 KiB.')
  return result
}

export function parsePack(input: unknown): SetupDocument | ModuleManifest {
  const data = header(input)
  return bounded(data.format === 'heysimp.setup' ? setup(data) : manifest(data))
}

export function parseSetup(input: unknown): SetupDocument {
  return bounded(setup(header(input, 'heysimp.setup')))
}

export function parseModule(input: unknown): ModuleManifest {
  return bounded(manifest(header(input, 'heysimp.module')))
}
