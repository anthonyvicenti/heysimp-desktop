// Intentionally separate from npm run build. Copy only to a private temporary directory.
// Local user actions in this demo can contact one ephemeral loopback registry.
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { build } from 'esbuild'
const bundleOptions = { bundle: true, preserveSymlinks: true, logLevel: 'info' }
import { localCatalog } from '../../catalog-worker/scripts/local.mjs'
import { publishExamples } from '../../catalog-worker/scripts/fixtures.mjs'

export async function isolatedPackage(root, local) {
  const result = mkdtempSync(join(tmpdir(), 'catalog-desk-'))
  const app = join(result, 'app')
  const release = realpathSync(root)
  const executable = join(app, 'electron')
  const dist = join(app, 'resources/app/dist')
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(local.origin)) throw Error('Expected the local rehearsal service.')
  const config = { origin: local.origin, keys: [...local.keys] }
  try {
    cpSync(release, app, { recursive: true, errorOnExist: true, force: false })
    await build({
      ...bundleOptions,
      platform: 'node',
      target: 'node24',
      format: 'cjs',
      external: ['electron'],
      entryPoints: ['src/host/main.ts'],
      outfile: join(dist, 'main.cjs'),
      define: { __MODULE_REGISTRY__: JSON.stringify(config) },
    })
    const home = join(result, 'home')
    mkdirSync(home, { mode: 0o700 })
    return { executable, home, dist, dispose: () => rmSync(result, { recursive: true, force: true }) }
  } catch (error) {
    rmSync(result, { recursive: true, force: true })
    throw error
  }
}

if (import.meta.main) {
  if (!process.argv[2]) throw Error('Supply the unpacked Linux package directory.')
  const local = await localCatalog({ assets: true, archive: process.argv[3] && resolve(process.argv[3]) })
  let demo
  try {
    await publishExamples(local)
    demo = await isolatedPackage(process.argv[2], local)
    console.log('Catalog and disposable publisher accounts at ' + local.origin + '/local')
    console.log('Use Library → Discover → Refresh. Closing this demo discards the profile and registry.')
    const child = spawn(demo.executable, [], {
      stdio: 'inherit',
      env: {
        ...process.env,
        XDG_CONFIG_HOME: join(demo.home, 'config'),
        XDG_CACHE_HOME: join(demo.home, 'cache'),
      },
    })
    const [code] = await once(child, 'exit')
    if (code) process.exitCode = code
  } finally {
    demo?.dispose()
    await local.close()
  }
}
