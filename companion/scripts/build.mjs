import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { build } from 'esbuild'

const bundleOptions = { bundle: true, preserveSymlinks: true, logLevel: 'info' }
const host = 'src/host'
const base = 'src/ui/base'
const desktop = existsSync(host) || existsSync('checks/text')
await mkdir('dist', { recursive: true })
await copyFile(base + '/base.css', 'dist/base.css')
if (desktop) {
  const desktopPkgPath = resolve('../desktop/package.json')
  if (existsSync(desktopPkgPath) && existsSync('src/packs/schema.ts')) {
    const desktopVersion = JSON.parse(readFileSync(desktopPkgPath, 'utf8')).version
    const schemaMatch = /HOST_APP_VERSION\s*=\s*'([^']+)'/.exec(readFileSync('src/packs/schema.ts', 'utf8'))
    if (schemaMatch && desktopVersion && schemaMatch[1] !== desktopVersion) {
      throw Error(`HOST_APP_VERSION (${schemaMatch[1]}) in companion/src/packs/schema.ts does not match desktop/package.json (${desktopVersion}).`)
    }
  }
  await build({
    entryPoints: [host + '/main.ts', host + '/embedded.ts', host + '/preload.ts'],
    outdir: 'dist', outExtension: { '.js': '.cjs' },
    platform: 'node', target: 'node24', format: 'cjs',
    ...bundleOptions, define: { __MODULE_REGISTRY__: 'null' }, external: ['electron']
  })
  await build({
    entryPoints: {
      'capture-preload': 'src/capture/capture-preload.ts',
      'agent-helper': 'agent-helper/main.ts',
    },
    outdir: 'dist', outExtension: { '.js': '.cjs' },
    platform: 'node', target: 'node24', format: 'cjs', external: ['electron'], ...bundleOptions
  })
  await copyFile('src/capture/capture.html', 'dist/capture.html')
  await copyFile(host + '/index.html', 'dist/index.html')

  // Sync starter modules (and optional standalone connectors) from their own repos via desktop/modules.json.
  const manifestPath = resolve('../desktop/modules.json')
  const bundledStarters = []
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    for (const starter of manifest.starters ?? []) {
      const repoRoot = starter.localPath ? resolve('..', starter.localPath) : ''
      const externalHeymod = repoRoot && starter.heymod ? join(repoRoot, starter.heymod) : ''
      const usingExternal = Boolean(externalHeymod && existsSync(externalHeymod))
      const sourceHeymod = usingExternal
        ? externalHeymod
        : (starter.fallbackHeymod && existsSync(starter.fallbackHeymod) ? resolve(starter.fallbackHeymod) : '')
      if (!sourceHeymod) {
        if (starter.repo) {
          bundledStarters.push({
            id: starter.id,
            ...(Array.isArray(starter.replaces) && starter.replaces.length ? { replaces: starter.replaces } : {}),
            title: starter.title,
            repo: starter.repo,
            ...(starter.edition ? { edition: starter.edition } : {}),
          })
        }
        continue
      }
      const rawHeymod = readFileSync(sourceHeymod)
      const heymodSha256 = createHash('sha256').update(rawHeymod).digest('hex')
      if (usingExternal && starter.sha256 && heymodSha256 !== starter.sha256) {
        throw Error(`Starter ${starter.id} manifest sha256 ${starter.sha256} drifted from built bytes ${heymodSha256}`)
      }
      const parsedStarter = JSON.parse(rawHeymod.toString('utf8'))
      const actualId = parsedStarter.publisherId && parsedStarter.moduleId
        ? `${parsedStarter.publisherId}.${parsedStarter.moduleId}`
        : starter.id
      const actualEdition = typeof parsedStarter.edition === 'string' && parsedStarter.edition
        ? parsedStarter.edition
        : starter.edition
      if (actualId !== starter.id) {
        throw Error(`Starter ${starter.id} bytes declare ${actualId} in ${sourceHeymod}`)
      }
      if (usingExternal && starter.edition && actualEdition !== starter.edition) {
        throw Error(`Starter ${starter.id} manifest edition ${starter.edition} drifted from built bytes ${actualEdition}`)
      }
      if (!usingExternal && starter.edition && actualEdition !== starter.edition) {
        console.warn(`[build] Starter ${starter.id}: sibling build missing; using fallback edition ${actualEdition} instead of manifest ${starter.edition}`)
      }
      const file = basename(sourceHeymod)
      await copyFile(sourceHeymod, join('dist', file))
      let connectorFile
      let connectorSha256
      const externalConnector = repoRoot && starter.connector ? join(repoRoot, starter.connector) : ''
      if (usingExternal && externalConnector && existsSync(externalConnector)) {
        const rawConnector = readFileSync(externalConnector)
        connectorSha256 = createHash('sha256').update(rawConnector).digest('hex')
        if (starter.connectorSha256 && connectorSha256 !== starter.connectorSha256) {
          throw Error(`Starter ${starter.id} connector sha256 ${starter.connectorSha256} drifted from built bytes ${connectorSha256}`)
        }
        connectorFile = basename(externalConnector)
        await copyFile(externalConnector, join('dist', connectorFile))
      }
      bundledStarters.push({
        id: actualId,
        ...(Array.isArray(starter.replaces) && starter.replaces.length ? { replaces: starter.replaces } : {}),
        title: typeof parsedStarter.title === 'string' && parsedStarter.title ? parsedStarter.title : starter.title,
        repo: starter.repo,
        edition: actualEdition,
        file,
        sha256: heymodSha256,
        ...(connectorFile ? { connector: connectorFile, connectorSha256 } : {}),
      })
    }
  } else {
    if (existsSync('examples/cooking/cooking.heymod')) {
      const parsed = JSON.parse(readFileSync('examples/cooking/cooking.heymod', 'utf8'))
      await copyFile('examples/cooking/cooking.heymod', 'dist/cooking.heymod')
      bundledStarters.push({
        id: `${parsed.publisherId}.${parsed.moduleId}`,
        title: parsed.title,
        edition: parsed.edition,
        file: 'cooking.heymod',
      })
    }
  }
  writeFileSync('dist/starters.json', JSON.stringify(bundledStarters, null, 2) + '\n', 'utf8')
  await build({
    entryPoints: ['src/overlay/overlay-preload.ts'], outfile: 'dist/overlay-preload.cjs',
    platform: 'node', target: 'node24', format: 'cjs', external: ['electron'], ...bundleOptions
  })
  await build({
    entryPoints: ['src/overlay/overlay.ts'], outfile: 'dist/overlay.js',
    platform: 'browser', target: 'es2023', format: 'iife', ...bundleOptions
  })
  await copyFile('src/overlay/overlay.html', 'dist/overlay.html')
  if (process.platform === 'linux') {
    const headers = resolve(dirname(process.execPath), '../include/node')
    execFileSync('cc', ['-shared', '-fPIC', '-O2', '-Wall', '-Werror', '-s', '-I' + headers,
      'src/overlay/input.c', '-o', 'dist/overlay-input.node', '-lxcb', '-l:libxcb-shape.so.0'], { stdio: 'inherit' })
  }
}
await build({
  entryPoints: [desktop ? host + '/renderer.ts' : base + '/index.ts'],
  outfile: desktop ? 'dist/renderer.js' : 'dist/bootstrap.js',
  platform: 'browser', target: 'es2023', format: 'iife',
  ...bundleOptions,
  globalName: desktop ? undefined : 'CompanionBase'
})
