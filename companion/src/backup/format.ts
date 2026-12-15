import type { Snapshot } from '../contracts/index.ts'

export const byteLimit = 16 * 1024 * 1024
export const sceneLimit = 2000
const textLimit = 1_048_576
const recordLimit = 100_000

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error('Invalid private backup')
}

function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  requireValid(value && typeof value === 'object' && !Array.isArray(value))
  requireValid(Object.keys(value).every(key => keys.includes(key)))
}

function text(value: unknown, required = false) {
  requireValid(typeof value === 'string' && value.length <= textLimit && !/[\u0000\ud800-\udfff]/u.test(value))
  if (required) requireValid(value.trim())
}

function validate(value: unknown): asserts value is Snapshot {
  fields(value, ['format', 'version', 'characters', 'scenes'])
  if (value.format !== 'heysimp.backup' || value.version !== 1) {
    throw new Error('Unsupported private backup format or version')
  }
  const { characters, scenes } = value
  requireValid(Array.isArray(characters) && characters.length > 0 && characters.length <= sceneLimit)
  requireValid(Array.isArray(scenes) && scenes.length > 0 && scenes.length <= sceneLimit)
  const ids = new Set<string>()
  function unique(id: unknown, prefix: string): string {
    requireValid(typeof id === 'string' && id.startsWith(prefix) && /^[cspt][1-9][0-9]{0,5}$/.test(id))
    requireValid(!ids.has(id))
    ids.add(id)
    return id
  }

  const people = new Set<string>()
  const used = new Set<string>()
  for (const person of characters as unknown[]) {
    fields(person, ['id', 'name', 'role', 'opening', 'description', 'personality', 'archived'])
    people.add(unique(person.id, 'c'))
    text(person.name, true)
    text(person.role)
    text(person.opening)
    if ('description' in person) text(person.description)
    if ('personality' in person) text(person.personality)
    if ('archived' in person) requireValid(typeof person.archived === 'boolean')
  }
  let total = 0
  for (const scene of scenes as unknown[]) {
    fields(scene, ['id', 'title', 'characterId', 'pins', 'exchanges'])
    unique(scene.id, 's')
    text(scene.title, true)
    requireValid(typeof scene.characterId === 'string' && people.has(scene.characterId))
    used.add(scene.characterId)
    requireValid(Array.isArray(scene.pins) && Array.isArray(scene.exchanges))
    total += scene.pins.length + scene.exchanges.length
    requireValid(total <= recordLimit)
    for (const pin of scene.pins as unknown[]) {
      fields(pin, ['id', 'text', 'approved'])
      unique(pin.id, 'p')
      text(pin.text, true)
      requireValid(typeof pin.approved === 'boolean')
    }
    for (const [index, turn] of (scene.exchanges as unknown[]).entries()) {
      fields(turn, ['turnId', 'sequence', 'speaker', 'user', 'assistant'])
      unique(turn.turnId, 't')
      requireValid(turn.sequence === index + 1)
      text(turn.speaker, true)
      text(turn.user, true)
      text(turn.assistant, true)
    }
  }
  requireValid(used.size === people.size)
}

export function parse(bytes: Buffer): Snapshot {
  if (bytes.length > byteLimit) throw new Error('Private backup exceeds 16 MiB')
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error('Unreadable private backup')
  }
  validate(value)
  return { characters: value.characters, scenes: value.scenes }
}

export function encode(snapshot: Snapshot): Buffer {
  const people = new Map<string, string>()
  let pinId = 0
  let turnId = 0
  const characters = snapshot.characters.map(({ id, name, role, opening, description, personality, archived }, i) => {
    const local = 'c' + (i + 1)
    people.set(id, local)
    return { id: local, name, role, opening, description, personality, archived }
  })
  const scenes = snapshot.scenes.map(({ title, characterId, pins, exchanges }, i) => ({
    id: 's' + (i + 1), title, characterId: people.get(characterId),
    pins: pins.map(({ text, approved }) => ({ id: 'p' + ++pinId, text, approved })),
    exchanges: exchanges.map(({ sequence, speaker, user, assistant }) =>
      ({ turnId: 't' + ++turnId, sequence, speaker, user, assistant })),
  }))
  return Buffer.from(JSON.stringify({ format: 'heysimp.backup', version: 1, characters, scenes }) + '\n')
}
