import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { compileModule, encodeModule } from '../src/packs/index.ts'
import { applyAgentEdit, exportProject, exportSkill, packDraft, reviewAgentEdit } from './author.ts'

const source = compileModule(readFileSync('examples/match/module.json')).document
const returned = readFileSync('creator-kit/examples/top-four.returned.json')
const draft = { draftId: 'PRIVATE-profile', revision: 8, document: source, calibration: 'PRIVATE-photo', history: 'PRIVATE-chat' }

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'module-project-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return join(root, 'tavern')
}

test('project exports public examples without private state or executable instructions and never overwrites a folder', t => {
  const dir = fixture(t)
  const { base, prompt } = exportProject(dir, draft, 'Claude Code')
  assert.equal(base.revision, 8)
  assert.match(prompt, /only module.json/)
  const names = readdirSync(dir).sort()
  assert.deepEqual(names, ['BRIEF.md', 'GUIDE.md', 'examples.json', 'module.json', 'schema.json'])
  for (const name of names) assert.doesNotMatch(readFileSync(join(dir, name), 'utf8'), /PRIVATE/)
  assert.match(readFileSync(join(dir, 'BRIEF.md'), 'utf8'), /Claude Code/)
  assert.throws(() => exportProject(dir, draft), /EEXIST/)
  assert.deepEqual(compileModule(readFileSync(join(dir, 'module.json'))).document, source)
  const skill = join(dir, 'SKILL.md')
  exportSkill(skill, source)
  const contents = readFileSync(skill, 'utf8')
  assert.doesNotMatch(contents, /PRIVATE/)
  assert.match(contents, /final-two/)
  assert.throws(() => exportSkill(skill, source), /EEXIST/)
})

test('one returned candidate explains changed access, rule, and step, and cannot replace concurrent edits', () => {
  const result = reviewAgentEdit(draft, draft, returned)
  assert.equal(result.canApply, true)
  assert.deepEqual(result.errors, [])
  assert.ok(result.changes.some(line => line.includes('inputs') && line.includes('window')))
  assert.ok(result.changes.some(line => line.includes('Rule top-four')))
  assert.ok(result.changes.some(line => line.includes('Example 3, step 2')))
  const edited = applyAgentEdit(draft, draft, result.candidate)
  assert.equal(edited.revision, draft.revision)
  assert.deepEqual(edited.document, result.candidate)
  const current = { ...draft, revision: 9, document: { ...source, title: 'New work' } }
  const review = reviewAgentEdit(draft, current, returned)
  assert.equal(review.stale, true)
  assert.equal(review.canApply, false)
  assert.equal(review.candidate.title, 'Arena Match · Top four')
  assert.throws(() => applyAgentEdit(draft, current, result.candidate), /changed/)
  assert.equal(current.document.title, 'New work')
  const reassigned = encodeModule({ ...source, publisherId: 'someone' })
  assert.equal(reviewAgentEdit(draft, draft, reassigned).canApply, false)
})

test('CLI init, check, replay and pack use only module.json and reproduce Studio bytes', t => {
  const dir = fixture(t)
  function run(command: string, status = 0) {
    const result = spawnSync(process.execPath, ['scripts/module.mjs', command, dir],
      { encoding: 'utf8', timeout: 5000, env: {} })
    assert.equal(result.status, status, result.stderr)
    return result.stdout + result.stderr
  }
  run('init')
  run('init', 1)
  const file = join(dir, 'module.json')
  const document = compileModule(readFileSync(file)).document
  assert.equal(document.derivedFrom?.qualifiedId, 'example.arena.match')
  writeFileSync(join(dir, 'calibration.png'), 'PRIVATE')
  writeFileSync(join(dir, 'SKILL.md'), 'PRIVATE')
  writeFileSync(join(dir, 'examples.json'), 'PRIVATE')
  run('check')
  assert.match(run('replay'), /Matched final-two/)
  run('pack')
  const output = dir + '.heymod'
  const before = readFileSync(output)
  assert.deepEqual(new Uint8Array(before), packDraft(document))
  assert.doesNotMatch(before.toString(), /PRIVATE/)
  run('pack')
  assert.deepEqual(readFileSync(output), before)
  writeFileSync(file, JSON.stringify({ ...document, recipe: { ...document.recipe, rules: [] } }))
  assert.match(run('check', 1), /recipe.rules/)
  assert.match(run('pack', 1), /recipe.rules/)
  const broken = { ...document, examples: [{ name: 'Mismatch', steps: [{ atMs: 0, facts: {}, expect: ['final-two'] }] }] }
  writeFileSync(file, JSON.stringify(broken))
  assert.match(run('replay', 1), /examples\[0\].steps\[0\].expect.*got quiet/)
  assert.match(run('pack', 1), /Review the rule/)
  assert.equal(reviewAgentEdit(draft, draft, encodeModule(broken)).canApply, false)
  assert.deepEqual(readFileSync(output), before)
  rmSync(file)
  try { symlinkSync(output, file) } catch (error) {
    // Windows needs a privilege for file links, but not for a junction.
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    symlinkSync(dir, file, 'junction')
  }
  run('pack', 1)
  assert.deepEqual(readFileSync(output), before)
})
