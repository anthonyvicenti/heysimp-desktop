import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { compatibility, parseModule, parseSetup } from '../src/packs/index.ts'

function validate(file: string, status: number) {
  const before = readFileSync(file)
  const run = spawnSync(process.execPath, ['creator-kit/validate.mjs', file],
    { encoding: 'utf8', env: {}, timeout: 5000 })
  assert.deepEqual(readFileSync(file), before)
  assert.equal(run.status, status, run.stdout + run.stderr)
  return run.stdout + run.stderr
}

test('read-only public examples keep text without voice and use no paid content', () => {
  validate('creator-kit/template.setup.json', 0)
  for (const kind of ['free', 'paid']) {
    const output = validate('creator-kit/examples/' + kind + '.setup.json', 0)
    assert.match(output, /voice missing/)
    assert.match(output, /Keep text/)
  }
  for (const kind of ['preview', 'paid']) {
    const path = 'creator-kit/examples/' + kind + '.module.json'
    validate(path, 0)
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).assets, [])
  }
})

test('the Battlegrounds setup works without a watcher and recommends the matching external activity', () => {
  const file = 'creator-kit/examples/battlegrounds'
  validate(file + '.setup.json', 0)
  validate(file + '.module.json', 0)
  const setup = parseSetup(readFileSync(file + '.setup.json'))
  const manifest = parseModule(readFileSync(file + '.module.json'))
  const providers = [{ kind: 'writer', id: 'local' }] as const
  const preview = compatibility(setup, { providers })
  assert.equal(preview.compatible, true)
  assert.deepEqual(preview.missing, ['activity'])
  assert.deepEqual(manifest.capabilities, ['activity'])
  assert.deepEqual(manifest.access, ['facts'])
  assert.deepEqual(compatibility(setup, { providers, installed: [manifest] }).missing, [])
})

test('malformed and incompatible editions have different exit codes', t => {
  const temp = mkdtempSync(join(tmpdir(), 'oc-author-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const path = join(temp, 'copy.json')
  const module = JSON.parse(readFileSync('creator-kit/examples/paid.module.json', 'utf8'))
  writeFileSync(path, JSON.stringify({ ...module, start: 'automatic' }))
  assert.match(validate(path, 1), /start/)
  writeFileSync(path, JSON.stringify({ ...module, hostVersions: [2] }))
  assert.match(validate(path, 2), /another host version/)
})
