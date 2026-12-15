// Build the separate offline trial materials with an explicit file list. Never copy a profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { packDraft } from '../creator-kit/author.ts'

const [parent, ...extra] = process.argv.slice(2)
assert.ok(parent && !extra.length, 'Use node packaging/kit.mjs /path/to/candidate-output')
assert.equal(resolve(import.meta.dirname, '..'), process.cwd())
const output = realpathSync(parent)
const pkg = JSON.parse(readFileSync(join(output, 'inventory.json')))
assert.equal(pkg.format, 'heysimp.desktop')
const name = 'HeySimp-test-kit'
const kit = join(output, name)
const archive = kit + '.tar.gz'
assert.ok(!existsSync(archive) && !existsSync(kit), 'Use a fresh output')
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const hashes = []
function add(path, bytes) {
  const file = join(kit, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, bytes, { flag: 'wx' })
  hashes.push(digest(bytes) + '  ' + path)
}
add('README.md', readFileSync('release-plan/modules/KIT.md'))
add('TRIALS.md', readFileSync('release-plan/modules/TRIALS.md'))
add('creator-kit/module-guide.md', readFileSync('creator-kit/module-guide.md'))
add('creator-kit/examples/top-four.returned.json', readFileSync('creator-kit/examples/top-four.returned.json'))
for (const [folder, file] of [
  ['match', 'battlegrounds'],
  ['cooking', 'cooking'],
]) {
  const path = 'examples/' + folder + '/'
  const source = readFileSync(path + 'module.json')
  const bytes = readFileSync(path + file + '.heymod')
  const entry = pkg.files.find((f) => f.path === 'resources/app/dist/' + file + '.heymod')
  assert.equal(digest(bytes), entry.sha256)
  const draft = JSON.parse(source)
  assert.ok(bytes.equals(packDraft(draft)))
  add(path + 'module.json', source)
  add(path + file + '.heymod', bytes)
  if (folder === 'match') {
    const [major, minor] = draft.edition.split('.')
    draft.edition = major + '.' + (Number(minor) + 1) + '.0'
    draft.title = 'Second round'
    draft.recipe.reader.fields.round = { type: 'integer', min: 1, max: 100 }
    add(path + 'second-round.heymod', packDraft(draft))
  }
}
const bundle = await build({
  entryPoints: ['scripts/module.mjs'],
  platform: 'node',
  target: 'node24',
  format: 'esm',
  bundle: true,
  write: false,
})
assert.equal(bundle.outputFiles.length, 1)
add('scripts/module.mjs', bundle.outputFiles[0].contents)
add(
  'package.json',
  JSON.stringify({ private: true, type: 'module', scripts: { module: 'node scripts/module.mjs' } }, null, 2) +
    '\n',
)
writeFileSync(join(kit, 'SHA256SUMS'), hashes.sort().join('\n') + '\n', { flag: 'wx' })

const temp = mkdtempSync(join(tmpdir(), 'hs-kit-'))
try {
  const project = join(temp, 'offline')
  const run = (verb) =>
    execFileSync(process.execPath, ['scripts/module.mjs', verb, project], {
      cwd: kit,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 5000,
    })
  for (const verb of ['init', 'check', 'replay', 'pack']) run(verb)
  const saved = readFileSync(project + '.heymod')
  run('pack')
  assert.deepEqual(readFileSync(project + '.heymod'), saved)
  writeFileSync(join(project, 'module.json'), '{}')
  assert.throws(() => run('pack'), /Invalid|Expected|Unsupported|Missing|Unknown/i)
  assert.deepEqual(readFileSync(project + '.heymod'), saved)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
execFileSync(
  'tar',
  ['--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-czf', archive, name],
  { cwd: output },
)
console.log(
  JSON.stringify({
    name,
    files: hashes.length + 1,
    sha256: digest(readFileSync(archive)),
    deterministicPack: true,
    invalidDraftPreservedExport: true,
  }),
)
