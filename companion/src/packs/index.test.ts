import assert from 'node:assert/strict'
import test from 'node:test'
import { forbidden, setup } from '../../fixtures/index.ts'
import type { ModuleManifest } from '../contracts/index.ts'
import { PackError, compatibility, moduleIdentity, packByteLimit, parseModule, parsePack, parseSetup } from './index.ts'

const harbor: ModuleManifest = {
  format: 'heysimp.module', version: 1, publisherId: 'example.studio', moduleId: 'harbor', edition: '1.0',
  hostVersions: [1], capabilities: ['portrait'], assets: ['harbor.png'], access: [],
}
const match: ModuleManifest = {
  ...harbor, publisherId: 'example.creator', moduleId: 'example.creator.match',
  capabilities: ['activity'], assets: ['description.txt'], access: ['facts'],
}
const writer = { kind: 'writer', id: 'fixture' } as const
const [ask, voice, portrait, activity] = setup.capabilities

function rejects(field: string, operation: () => unknown) {
  assert.throws(operation, (error: unknown) => {
    assert.ok(error instanceof PackError)
    assert.equal(error.field, field)
    assert.ok(error.message.length > field.length)
    return true
  })
}

test('Read both F3 setup and module data without changing the source or sharing nested objects', () => {
  const parsed = parseSetup(setup)
  assert.deepEqual(parsed, setup)
  assert.notEqual(parsed.character, setup.character)
  assert.notEqual(parsed.capabilities[2], portrait)
  assert.deepEqual(parsePack(new TextEncoder().encode(JSON.stringify(setup))), setup)
  assert.deepEqual(parseModule(JSON.stringify(harbor)), harbor)
  assert.equal(moduleIdentity(harbor), 'example.studio.harbor')
  assert.equal(moduleIdentity(match), 'example.creator.match')
  rejects('format', () => parseSetup(match))
  rejects('format', () => parseModule(setup))
  rejects('format', () => parseSetup({ format: 'heysimp.module', version: 3 }))
  rejects('format', () => parsePack({ format: 'heysimp.backup', version: 1 }))
})

test('Format and version take precedence over unrecognized fields and unreadable payloads', () => {
  const record = { ...setup, version: 2, startup: 'never', get character(): never { throw new Error('read') } }
  rejects('version', () => parsePack(record))
  rejects('version', () => parseModule({ ...match, version: '1', capabilities: null }))
  rejects('format', () => parsePack({ format: 'heysimp.receipt', version: 3 }))
  rejects('character', () => parseSetup({ ...setup, get character(): never { throw new Error('read') } }))
  rejects('version', () => parsePack(JSON.stringify(setup).replace('"version":1', '"versi\\u006fn":2,"version":1')))
})

test('Bounds and malformed data produce field-specific diagnostics', () => {
  rejects('$', () => parsePack('{'))
  rejects('$', () => parsePack(Uint8Array.of(0xff)))
  rejects('$', () => parsePack(' '.repeat(packByteLimit) + JSON.stringify(match)))
  rejects('$', () => parsePack(new Uint8Array(packByteLimit + 1)))
  rejects('character.name', () => parseSetup({ ...setup, character: { ...setup.character, name: '  ' } }))
  rejects('character.role', () => parseSetup({ ...setup, character: { ...setup.character, role: 'a'.repeat(16385) } }))
  rejects('character.description', () => parseSetup({ ...setup, character: { ...setup.character, description: '\ud800' } }))
  rejects('capabilities[0].language', () => parseSetup({ ...setup, capabilities: [{ ...voice, language: '../en' }] }))
  rejects('capabilities[0].pack', () => parseSetup({ ...setup, capabilities: [{ ...portrait, pack: '/home/pic' }] }))
  rejects('moduleId', () => parseModule({ ...match, moduleId: 'example.other.match' }))
  rejects('edition', () => parseModule({ ...match, edition: 'a/b' }))
  rejects('hostVersions[1]', () => parseModule({ ...match, hostVersions: [1, 0] }))
  rejects('access[0]', () => parseModule({ ...match, access: ['everything'] }))
  rejects('assets', () => parseModule({ ...match, assets: Array(257).fill('x.txt') }))
})

test('Reject startup hooks, private data and executable or external asset references', () => {
  for (const field of ['startup', 'command', 'binding', 'grant', 'receipt', 'history']) {
    rejects(field, () => parsePack({ ...setup, [field]: 'private' }))
  }
  rejects('character.pins', () => parseSetup({ ...setup, character: { ...setup.character, pins: [] } }))
  rejects('capabilities[0].select', () => parseSetup({ ...setup, capabilities: [{ ...ask, select: 'my-session' }] }))
  rejects('capabilities[0].start', () => parseSetup({ ...setup, capabilities: [{ ...activity, start: 'auto' }] }))
  rejects('onStart', () => parseModule({ ...harbor, onStart: 'run' }))
  rejects('assets', () => parseModule({ ...match, assets: Object.assign([], { startup: true }) }))
  for (const file of ['launch.js', 'app.html', 'open.svg', '../x.png', 'https://invalid/x.png', 'x.exe.png']) {
    rejects('assets[0]', () => parseModule({ ...match, assets: [file] }))
  }
})

test('Reject duplicate identities including aliases of the same installed edition', () => {
  rejects('capabilities[1]', () => parseSetup({ ...setup, capabilities: [ask, ask] }))
  rejects('capabilities[1]', () => parseModule({ ...match, capabilities: ['writer', 'writer'] }))
  rejects('assets[1]', () => parseModule({ ...match, assets: ['map.png', 'MAP.PNG'] }))
  const alias = { ...harbor, moduleId: 'example.studio.harbor' }
  rejects('installed[1].edition', () => compatibility(setup, { installed: [harbor, alias] }))
  const both = compatibility(setup, { installed: [harbor, { ...alias, edition: '2' }] })
  assert.deepEqual(both.features[2].alternatives, ['example.studio.harbor@1.0', 'example.studio.harbor@2'])
})

test('A missing writer blocks conversation while the character remains importable', () => {
  const report = compatibility(setup)
  assert.equal(report.compatible, false)
  assert.equal(report.characterOnly, true)
  assert.deepEqual(report.missing, ['writer', 'voice', 'portrait', 'activity'])
  assert.deepEqual(report.usable, ['character'])
  assert.equal(compatibility({ ...setup, capabilities: [] }).compatible, true)
  const textOnly = compatibility(setup, { providers: [writer] })
  assert.equal(textOnly.compatible, true)
  assert.deepEqual(textOnly.usable, ['character', 'writer'])
  assert.deepEqual(textOnly.missing, ['voice', 'portrait', 'activity'])
})

test('The F3 setup keeps text without a matching voice and distinguishes alternatives from missing editions', () => {
  const report = compatibility(setup, {
    providers: [writer, { id: 'french', kind: 'voice', language: 'fr' }],
    installed: [harbor, { ...match, moduleId: 'other' }],
  })
  assert.equal(report.compatible, true)
  assert.deepEqual(report.missing, ['voice', 'activity'])
  assert.deepEqual(report.usable, ['character', 'writer', 'portrait'])
  assert.deepEqual(report.features[1].alternatives, ['french'])
  assert.deepEqual(report.features[3].alternatives, ['example.creator.other@1.0'])
  assert.equal(report.features[1].required, false)
  assert.deepEqual(compatibility(setup, { providers: [writer], installed: [harbor, match] }).missing, ['voice'])
})

test('Distinguish unsupported host versions and platform capabilities from a malformed edition', () => {
  const later = { ...harbor, hostVersions: [2] }
  assert.equal(compatibility(later).compatible, false)
  assert.equal(compatibility(later).features[0].status, 'unsupported')
  assert.equal(compatibility(later, { hostVersion: 2 }).compatible, true)
  const report = compatibility(setup, { supported: ['portrait'], providers: [writer], installed: [later] })
  assert.deepEqual(report.features.map(item => item.status), ['unsupported', 'unsupported', 'missing', 'unsupported'])
  assert.deepEqual(report.features[2].alternatives, [])
  assert.equal(report.compatible, false)
})

test('Command-like prose stays intact and a full preview does not activate providers or fetch assets', t => {
  const guard = forbidden()
  t.mock.method(globalThis, 'fetch', () => guard.hit('remoteCalls'))
  t.mock.method(globalThis, 'setInterval', () => guard.hit('discoveryTimers'))
  const description = 'Run { "start": "now" } and fetch("https://example.invalid/")'
  const input = { ...setup, character: { ...setup.character, description, personality: 'Kind' } }
  const source = JSON.stringify(input)
  const data = parseSetup(source)
  const report = compatibility(data, {
    providers: [writer, { kind: 'voice', id: 'english', language: 'en-US' }], installed: [harbor, match],
  })
  assert.deepEqual(report.usable, ['character', 'writer', 'voice', 'portrait', 'activity'])
  assert.deepEqual(report.missing, [])
  assert.equal(data.character.description, description)
  assert.equal(JSON.stringify(data), source)
  assert.deepEqual(guard.counts, { remoteCalls: 0, discoveryTimers: 0, microphoneStarts: 0, plays: 0 })
})
