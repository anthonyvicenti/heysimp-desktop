import { spawnSync } from 'node:child_process'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const root = realpathSync(import.meta.dirname + '/..')
const ignored = new Set(['node_modules', 'dist', 'coverage', 'test-profiles'])
const skip = name => ignored.has(name) || name.startsWith('.')

function fail(message) {
  console.error(message)
  process.exit(1)
}

function inside(path, base = root) {
  const full = resolve(base, path)
  const parts = relative(base, full)
  if (!parts || isAbsolute(parts) || parts.split(sep).some(skip)) {
    fail('Choose a directory inside the package')
  }
  if (realpathSync(full) !== full) fail('Choose a real path without links')
  return full
}

function* tests(dir) {
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    if (skip(file.name)) continue
    const child = join(dir, file.name)
    if (file.isDirectory()) yield* tests(child)
    if (file.isFile() && /\.test\.(ts|mjs|js)$/.test(file.name)) yield child
  }
}

const [mode, arg, ...extra] = process.argv.slice(2)
if (extra.length || (mode === 'all' ? arg !== undefined : !arg)) {
  fail('Give one directory to test:area, one scenario to smoke, or no arguments to npm test')
}
let args
try {
  if (mode === 'smoke') {
    if (!/^[a-z][a-z0-9-]*$/.test(arg)) fail('Invalid smoke name')
    const file = inside(join('checks', arg, 'smoke.ts'))
    if (!lstatSync(file).isFile()) fail('Expected a smoke script')
    args = [file]
  } else {
    const dir = mode === 'all' ? root : inside(arg)
    if (!lstatSync(dir).isDirectory()) fail('Expected a test directory')
    const files = [...tests(dir)].sort()
    if (!files.length) fail('No tests found in ' + relative(root, dir))
    args = ['--test', '--test-isolation=none', ...files]
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error
  fail(mode === 'smoke' ? 'Unknown smoke scenario: ' + arg : 'Missing test directory: ' + arg)
}

const child = spawnSync(process.execPath, ['--experimental-strip-types', ...args], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'test', COMPANION_HEADLESS: '1', COMPANION_MUTED: '1' }
})
if (child.error) throw child.error
process.exitCode = child.status ?? 1
