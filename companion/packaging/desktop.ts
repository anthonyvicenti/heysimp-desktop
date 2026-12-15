import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync, copyFileSync, createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync,
  readdirSync, realpathSync, writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { app, electron, hashFile, inventory, runtime, verifyFiles } from './inventory.ts'

const [command, path, ...extra] = process.argv.slice(2)
if (extra.length || !path || !isAbsolute(path) || (command !== 'pack' && command !== 'inspect')) {
  throw Error('Use node packaging/desktop.ts pack|inspect /absolute/output-directory')
}
assert.equal(resolve(import.meta.dirname, '..'), process.cwd(), 'Run from the trusted companion package')
const output = resolve(path)
assert.equal(realpathSync(dirname(output)), dirname(output), 'Use an existing parent without links')
assert.ok(!output.startsWith(process.cwd() + sep) && output !== process.cwd(), 'Keep outputs outside the package')
for (let dir = output; dir !== dirname(dir); dir = dirname(dir)) {
  const git = join(dir, '.git')
  assert.ok(!existsSync(git) || (lstatSync(git).isDirectory() && !existsSync(join(git, 'HEAD'))),
    'Keep outputs outside source control')
}

const { sources, manifest, info } = await inventory()
const name = 'open-companion-' + info.application + '-linux-x64'
const root = join(output, name)
const archive = join(output, name + '.tar.gz')
const inventoryPath = join(output, 'inventory.json')

// Stream a normalized tar through gzip. During inspection recreate the stream without extracting or executing it.
async function compress(write: boolean) {
  const tar = spawn('tar', [
    '--format=ustar', '--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner',
    '--mode=u+rwX,go+rX,go-w', '-cf', '-', name,
  ], { cwd: output, env: { PATH: process.env.PATH, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'inherit'] })
  const exit = once(tar, 'close')
  const sink = write ? createWriteStream(archive, { flags: 'wx' }) : new Writable({
    write(_chunk, _encoding, done) { done() },
  })
  const hash = createHash('sha256')
  const gzip = createGzip({ level: 1 })
  gzip.on('data', chunk => hash.update(chunk))
  const [[code]] = await Promise.all([exit, pipeline(tar.stdout, gzip, sink)])
  assert.equal(code, 0, 'GNU tar failed')
  return hash.digest('hex')
}

if (command === 'pack') {
  if (!existsSync(output)) mkdirSync(output, { mode: 0o700 })
  assert.ok(lstatSync(output).isDirectory() && readdirSync(output).length === 0, 'Use a fresh directory')
  mkdirSync(root)
  for (const file of info.files) {
    const dest = join(root, file.path)
    mkdirSync(dirname(dest), { recursive: true })
    if (file.path === app + '/package.json') writeFileSync(dest, manifest, { flag: 'wx' })
    else copyFileSync(sources.get(file.path)!, dest)
    chmodSync(dest, file.mode)
  }
  await verifyFiles(root, info.files)
  const digest = await compress(true)
  assert.equal(await hashFile(archive), digest)
  writeFileSync(inventoryPath, JSON.stringify({ ...info, archive: name + '.tar.gz', sha256: digest }, null, 2) + '\n',
    { flag: 'wx' })
} else {
  assert.ok(lstatSync(output).isDirectory())
  await verifyFiles(root, info.files)
  const digest = await hashFile(archive)
  assert.equal(digest, await compress(false), 'Archive differs from verified files')
  assert.ok(lstatSync(inventoryPath).isFile())
  assert.deepEqual(JSON.parse(readFileSync(inventoryPath, 'utf8')), {
    ...info, archive: name + '.tar.gz', sha256: digest,
  }, 'Inventory differs from the pinned inputs')

  // The installed executable has the same digest as the packaged runtime. Never run a binary out of output.
  execFileSync(resolve(runtime, 'electron'), ['-e', `
    const db = new (require('node:sqlite').DatabaseSync)(':memory:')
    db.exec('CREATE TABLE sample (n INTEGER)')
    db.prepare('INSERT INTO sample VALUES (?)').run(3)
    const row = db.prepare('SELECT n, sqlite_version() AS sqlite FROM sample').get()
    db.close()
    if (row.n !== 3 || process.versions.electron !== '${electron}') process.exit(1)
    console.log(JSON.stringify({ electron: process.versions.electron, node: process.versions.node, sqlite: row.sqlite }))
  `], { env: { ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit', timeout: 15_000 })

  // Run the existing I2 checker against these byte-matched resources in a clean process.
  execFileSync(process.execPath, [join(import.meta.dirname, 'headless.ts')], {
    cwd: join(root, app), stdio: 'inherit', timeout: 30_000,
    env: { NODE_ENV: 'test', COMPANION_HEADLESS: '1', COMPANION_MUTED: '1' },
  })
}

console.log(JSON.stringify({
  command, name, files: info.files.length, bytes: info.bytes, inputSha256: info.inputSha256,
  inventorySha256: await hashFile(inventoryPath), archiveBytes: lstatSync(archive).size, sha256: await hashFile(archive),
}))
