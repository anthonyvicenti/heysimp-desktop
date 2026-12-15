import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'

export const app = 'resources/app'
export const entries = [
  'capture-preload.cjs', 'capture.html', 'agent-helper.cjs', 'board-worker.cjs', 'embedded.cjs',
  'overlay-input.node', 'overlay.html', 'overlay.css', 'overlay.js', 'overlay-preload.cjs', 'cooking.heymod', 'battlegrounds.heymod',
  'base.css', 'index.html', 'main.cjs', 'preload.cjs', 'renderer.css', 'renderer.js',
]
export const electron = '43.7.6'
export const runtime = 'node_modules/electron/dist'
// SHA256 of sorted sha256sum records for the pinned Linux x64 runtime, excluding default_app.asar.
const approvedRuntime = 'fefe6aa3192235405e6f959970ea36a5edf9707a565e9a48aba99a2818f8b245'

export interface FileRecord {
  path: string
  bytes: number
  sha256: string
  mode: number
}

export function sha256(bytes: string | Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

export async function hashFile(path: string) {
  assert.ok(lstatSync(path).isFile(), 'Expected regular file')
  const hash = createHash('sha256')
  for await (const block of createReadStream(path)) hash.update(block)
  return hash.digest('hex')
}

function comparePath(a: FileRecord, b: FileRecord) {
  return a.path === b.path ? 0 : a.path < b.path ? -1 : 1
}

export function fingerprint(files: FileRecord[]) {
  return sha256(files.toSorted(comparePath).map(item => item.sha256 + '  ' + item.path + '\n').join(''))
}

export function requireTree(root: string, expected: string[]) {
  // Compare names and file kinds before touching any payload contents. Reject links, including directories.
  assert.ok(lstatSync(root).isDirectory(), 'Expected a real directory')
  const groups = new Map<string, string[]>()
  for (const path of expected) {
    const [name, ...parts] = path.split('/')
    if (!groups.has(name)) groups.set(name, [])
    if (parts.length) groups.get(name)!.push(parts.join('/'))
  }
  assert.deepEqual(readdirSync(root).sort(), [...groups.keys()].sort(), 'Unexpected or missing package contents')
  for (const [name, children] of groups) {
    const path = join(root, name)
    if (children.length) requireTree(path, children)
    else assert.ok(lstatSync(path).isFile(), 'Only regular files can ship')
  }
}

// Parse without running scripts or fetching resources. The main UI has no network grant.
function validatePage(html: string, helper: boolean, overlay = false, capture = false) {
  const { window } = new JSDOM(html)
  try {
    const doc = window.document
    const policy = helper ? 'connect-src ws: wss:' : "style-src 'self'; img-src 'self' data:; media-src blob:"
    const [meta, other] = doc.querySelectorAll('meta[http-equiv]')
    assert.ok(meta && !other && meta.parentElement === doc.head
      && meta.getAttribute('http-equiv') === 'Content-Security-Policy', 'Expected one head policy')
    assert.equal(meta.getAttribute('content'),
      "default-src 'none'; script-src 'self'; " + policy + "; base-uri 'none'; form-action 'none'",
      'Unexpected content security policy')
    const resources = [...doc.querySelectorAll('script, [src], [href]')]
    assert.deepEqual(resources.map(el => [el.localName, el.getAttribute('src') ?? el.getAttribute('href')]),
      capture ? [['link', 'base.css']] : overlay ? [['link', 'overlay.css'], ['script', 'overlay.js']] : helper ? [['script', 'connect-helper.js']] :
        [['link', 'base.css'], ['link', 'renderer.css'], ['script', 'renderer.js']], 'Unexpected page resources')
    assert.ok(resources.every(el => meta.compareDocumentPosition(el) & window.Node.DOCUMENT_POSITION_FOLLOWING),
      'Policy must precede resources')
  } finally {
    window.close()
  }
}

// Pin the entire reviewed Linux binary. The two Ubuntu GCC 13.3 builds
// differ only in .note.gnu.build-id and the version digit in .comment.
export function validatePointerAdapter(bytes: Buffer) {
  const builds = [
    '29d40ea5f22044cf9c27033744d48e8669545948253de3dc6ffddac41d0db691', // 24.04.1
    'b51230f638a46017766f6f882dcc5920658444cc22b8bcede411bff9c240c20a', // 24.04.2
  ]
  assert.ok(builds.includes(sha256(bytes)), 'Review the Linux pointer adapter before including a different native binary')
}

export function validateBundle(dist: string) {
  requireTree(dist, entries)
  const read = (name: string) => readFileSync(join(dist, name), 'utf8')
  for (const file of entries) {
    if (file === 'overlay-input.node') continue
    const text = read(file)
    assert.ok(text.length, 'Empty entry ' + file)
    assert.doesNotMatch(text, /createMutedSink|fakeTransport|node:test|jsdom|samples\/private-scenes/)
    assert.doesNotMatch(text, /\/(?:home|Users|tmp)\/|(?:\.\.\/){3}|[A-Z]:\\+Users\\+/i, 'Local path in ' + file)
    // The local transport, SVG namespace and Electron's request-denial patterns are intentional.
    let rest = text
    if (file === 'renderer.js' || file === 'overlay.js') rest = rest.replaceAll('http://www.w3.org/2000/svg', '')
    if (file === 'main.cjs') rest = rest.replaceAll('"http://127.0.0.1:"', '').replace(/"(?:https?|wss?):\/\/\*\/\*"/g, '')
    assert.doesNotMatch(rest, /(?:https?|wss?):\/\//i, 'Undeclared external address in ' + file)
  }
  validatePage(read('index.html'), false)
  validatePointerAdapter(readFileSync(join(dist, 'overlay-input.node')))
  validatePage(read('capture.html'), false, false, true)
  validatePage(read('overlay.html'), false, true)
  assert.doesNotMatch(read('overlay.js'), /\brequire\(|\b(?:ipcRenderer|WebSocket|RTCPeerConnection|fetch)\b/)
  assert.deepEqual(readFileSync(join(dist, 'cooking.heymod')), readFileSync('examples/cooking/cooking.heymod'))
  assert.deepEqual(readFileSync(join(dist, 'battlegrounds.heymod')), readFileSync('examples/match/battlegrounds.heymod'))
  const main = read('main.cjs')
  assert.doesNotMatch(main, /__MODULE_REGISTRY__|BEGIN PUBLIC KEY|BEGIN PRIVATE KEY|localCatalog\(/, 'Rehearsal configuration in release')
  for (const marker of [
    'disable-background-networking', 'heysimp-open-companion', 'app.heysimp.opencompanion',
    'createDesktopPlayback', 'createPocketVoice', 'createOllamaWriter', 'node:sqlite',
    'assets-v1.json', 'scripted-preview',
  ]) assert.ok(main.includes(marker), 'Missing desktop composition ' + marker)
  const renderer = read('renderer.js')
  assert.match(renderer, /Scripted preview/)
  assert.doesNotMatch(renderer, /\b(?:WebSocket|RTCPeerConnection|connectHost)\b/)
}

export async function inventory() {
  assert.equal(process.platform + '-' + process.arch, 'linux-x64', 'Requires the Linux x64 runtime')
  assert.equal(process.versions.node.split('.')[0], '24')
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
    name: string; version: string; devDependencies: { electron: string; esbuild: string }
  }
  assert.equal(pkg.devDependencies.electron, electron)
  assert.equal(pkg.name, 'heysimp-open-companion')
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
  assert.equal(readFileSync(join(runtime, 'version'), 'utf8'), electron)
  validateBundle('dist')

  const binaries = ['electron', 'chrome-sandbox', 'chrome_crashpad_handler', 'libEGL.so', 'libGLESv2.so',
    'libffmpeg.so', 'libvk_swiftshader.so', 'libvulkan.so.1']
  const locales = readdirSync(join(runtime, 'locales')).filter(file => /^[a-z]{2,3}(-[A-Z0-9]+)?\.pak$/.test(file))
  const paths = [
    ...binaries, 'LICENSE', 'LICENSES.chromium.html', 'chrome_100_percent.pak', 'chrome_200_percent.pak',
    'icudtl.dat', 'resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'version',
    'vk_swiftshader_icd.json', ...locales.map(file => 'locales/' + file),
  ]
  requireTree(runtime, [...paths, 'resources/default_app.asar'])
  const sources = new Map<string, string>()
  const files: FileRecord[] = []
  async function add(path: string, source: string, mode = 0o644) {
    sources.set(path, source)
    files.push({ path, bytes: lstatSync(source).size, mode, sha256: await hashFile(source) })
  }
  for (const path of paths) await add(path, join(runtime, path), binaries.includes(path) ? 0o755 : 0o644)
  assert.equal(fingerprint(files), approvedRuntime, 'Electron distribution differs from the reviewed runtime')
  const extras = ['HeySimp', 'START-HERE.md', 'linux_handlers.py']
  for (const name of extras) await add(name, 'packaging/' + name, name === 'HeySimp' ? 0o755 : 0o644)
  const manifest = JSON.stringify({
    name: pkg.name, productName: 'Open Companion', private: true, version: pkg.version, main: 'dist/main.cjs',
  }, null, 2) + '\n'
  files.push({ path: app + '/package.json', bytes: Buffer.byteLength(manifest), mode: 0o644, sha256: sha256(manifest) })
  for (const name of entries) await add(app + '/dist/' + name, 'dist/' + name)
  files.sort(comparePath)
  const info = {
    format: 'heysimp.desktop', version: 1, platform: 'linux-x64', application: pkg.version, electron,
    node: process.versions.node, esbuild: pkg.devDependencies.esbuild,
    lockSha256: await hashFile('package-lock.json'), runtimeSha256: approvedRuntime,
    inputSha256: fingerprint(files.filter(f => f.path.startsWith(app + '/') || extras.includes(f.path))),
    bytes: files.reduce((count, file) => count + file.bytes, 0), files,
  }
  return { sources, manifest, info }
}

export async function verifyFiles(root: string, expected: FileRecord[]) {
  requireTree(root, expected.map(file => file.path))
  for (const file of expected) {
    const path = join(root, file.path)
    const stat = lstatSync(path)
    assert.equal(stat.mode & 0o7777, file.mode, 'Mode mismatch ' + file.path)
    assert.equal(stat.size, file.bytes, 'Size mismatch ' + file.path)
    assert.equal(await hashFile(path), file.sha256, 'Digest mismatch ' + file.path)
  }
}
