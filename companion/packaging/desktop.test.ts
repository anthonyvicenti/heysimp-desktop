import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { entries, fingerprint, requireTree, sha256, validateBundle, validatePointerAdapter, verifyFiles } from './inventory.ts'

function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'companion-pack-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('an extra profile or test harness fails inventory before reading its contents', t => {
  const dir = scratch(t)
  writeFileSync(join(dir, 'main.cjs'), 'approved')
  requireTree(dir, ['main.cjs'])
  const privateDir = join(dir, 'profile')
  mkdirSync(privateDir)
  writeFileSync(join(privateDir, 'scenes.sqlite'), 'synthetic')
  assert.throws(() => requireTree(dir, ['main.cjs']), /Unexpected or missing/)
  assert.throws(() => requireTree(dir, ['main.cjs', 'profile/scenes.sqlite', 'voice.test.ts']), /Unexpected or missing/)
})

test('missing preload, symlinks and undeclared startup URLs fail before the headless check', t => {
  const dir = scratch(t)
  for (const name of entries.filter(name => name !== 'preload.cjs')) writeFileSync(join(dir, name), 'placeholder')
  assert.throws(() => validateBundle(dir), /missing/)
  writeFileSync(join(dir, 'preload.cjs'), 'placeholder')
  writeFileSync(join(dir, 'main.cjs'), 'fetch("https://example.invalid/catalog")')
  assert.throws(() => validateBundle(dir), /Undeclared external address/)
  const child = scratch(t)
  try { symlinkSync(join(dir, 'main.cjs'), join(child, 'main.cjs')) } catch (error) {
    // Windows needs a privilege for file links, but not for a junction.
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    symlinkSync(dir, join(child, 'main.cjs'), 'junction')
  }
  assert.throws(() => requireTree(child, ['main.cjs']), /regular files/)
  const nested = scratch(t)
  symlinkSync(dir, join(nested, 'dist'), 'junction')
  assert.throws(() => requireTree(nested, ['dist/main.cjs']), /real directory/)
})

test('the main UI page keeps a strict CSP and cannot ship local checkout paths', t => {
  const dir = scratch(t)
  for (const name of entries) writeFileSync(join(dir, name), 'placeholder')
  const ui = readFileSync('src/host/index.html', 'utf8')
  const page = join(dir, 'index.html')
  writeFileSync(page, ui.replace("default-src 'none'", "default-src 'none'; connect-src wss:"))
  assert.throws(() => validateBundle(dir), /Unexpected content security policy/)
  writeFileSync(page, ui)
  writeFileSync(join(dir, 'renderer.js'), '// ../../../private/project/node_modules/sample.js')
  assert.throws(() => validateBundle(dir), /Local path/)
})

test('matching file lengths cannot hide changed bytes or executable permissions', async t => {
  const dir = scratch(t)
  const path = join(dir, 'electron')
  // Windows keeps only the write bit of a mode.
  const [mode, changed] = process.platform === 'win32' ? [0o666, 0o444] : [0o755, 0o644]
  writeFileSync(path, 'original')
  chmodSync(path, mode)
  const expected = [{ path: 'electron', mode, bytes: 8, sha256: sha256('original') }]
  await verifyFiles(dir, expected)
  chmodSync(path, changed)
  await assert.rejects(verifyFiles(dir, expected), /Mode mismatch/)
  chmodSync(path, mode)
  writeFileSync(path, 'modified')
  await assert.rejects(verifyFiles(dir, expected), /Digest mismatch/)
})

test('input fingerprints sort filenames and include both path and digest', () => {
  const a = { path: 'preload.cjs', mode: 0o644, bytes: 1, sha256: sha256('a') }
  const b = { path: 'main.cjs', mode: 0o644, bytes: 1, sha256: sha256('b') }
  assert.equal(fingerprint([b, a]), fingerprint([a, b]))
  assert.notEqual(fingerprint([b, a]), fingerprint([a, { ...b, path: 'other' }]))
  assert.notEqual(fingerprint([b, a]), fingerprint([a, { ...b, sha256: a.sha256 }]))
})

test('a substituted native input adapter cannot ship', () => {
  assert.throws(() => validatePointerAdapter(Buffer.from('placeholder')), /Review the Linux pointer adapter/)
})
