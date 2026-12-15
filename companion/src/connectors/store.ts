/**
 * Local storage and dev-folder discovery for HeySimp module connectors.
 *
 * Connectors are stored per installed module (`<profileDir>/connectors/<id>/`)
 * only after explicit user confirmation on the module review screen, and are
 * removed automatically when the module is uninstalled.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

export const MAX_CONNECTOR_BYTES = 4 * 1024 * 1024

export function connectorSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export interface InstalledConnector {
  readonly path: string
  readonly label: string
  readonly size: number
  readonly sha256: string
  readonly source?: string
  readonly devSourceDir?: string
}

export interface StagedConnector {
  readonly bytes: Uint8Array
  readonly name: string
  readonly sha256: string
  readonly source: string
  readonly devSourceDir?: string
}

export interface LocalFolderModule {
  readonly heymodBytes: Uint8Array
  readonly connector?: StagedConnector
}

function safeId(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96) || 'module'
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key]
      if (v !== undefined) out[key] = canonicalize(v)
    }
    return out
  }
  return value
}

/** Read an unpacked local module repository folder (Dev Mode) without requiring manual packing. */
export function readLocalModuleFolder(folder: string): LocalFolderModule {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    throw Error('Choose a valid module repository folder.')
  }

  let heymodBytes: Uint8Array | undefined
  const moduleJsonPath = join(folder, 'module.json')
  if (existsSync(moduleJsonPath) && statSync(moduleJsonPath).isFile()) {
    const raw = readFileSync(moduleJsonPath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    heymodBytes = Buffer.from(JSON.stringify(canonicalize(parsed)), 'utf8')
  } else {
    for (const searchDir of [join(folder, 'dist'), folder]) {
      if (!existsSync(searchDir) || !statSync(searchDir).isDirectory()) continue
      const found = readdirSync(searchDir).find((name) => name.toLowerCase().endsWith('.heymod'))
      if (found) {
        heymodBytes = readFileSync(join(searchDir, found))
        break
      }
    }
  }
  if (!heymodBytes) {
    throw Error('No module.json or .heymod file found in that folder.')
  }

  // Auto-discover a bundled or standalone connector inside dist/ or src/.
  let connector: StagedConnector | undefined
  const distDir = join(folder, 'dist')
  if (existsSync(distDir) && statSync(distDir).isDirectory()) {
    const found = readdirSync(distDir).find((name) => /connector\.(cjs|mjs|js)$/i.test(name))
    if (found) {
      const full = join(distDir, found)
      const size = statSync(full).size
      if (size > 0 && size <= MAX_CONNECTOR_BYTES) {
        const bytes = readFileSync(full)
        connector = { bytes, name: found, sha256: connectorSha256(bytes), source: full, devSourceDir: folder }
      }
    }
  }
  if (!connector) {
    for (const rel of ['src/connector.mjs', 'src/connector.cjs', 'connector.cjs', 'connector.mjs']) {
      const full = join(folder, rel)
      if (existsSync(full) && statSync(full).isFile()) {
        const size = statSync(full).size
        if (size > 0 && size <= MAX_CONNECTOR_BYTES) {
          const bytes = readFileSync(full)
          connector = { bytes, name: basename(full), sha256: connectorSha256(bytes), source: full, devSourceDir: folder }
          break
        }
      }
    }
  }

  return { heymodBytes, ...(connector ? { connector } : {}) }
}

/** Persistent per-profile store for approved module connectors, with bundled starter fallback. */
export function connectorStore(profileDir: string, distDir?: string) {
  const baseDir = join(profileDir, 'connectors')

  function save(installationId: string, staged: StagedConnector): InstalledConnector {
    if (staged.bytes.byteLength <= 0 || staged.bytes.byteLength > MAX_CONNECTOR_BYTES) {
      throw Error('Connector file exceeds the 4 MiB limit.')
    }
    const dir = join(baseDir, safeId(installationId))
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const ext = staged.name.toLowerCase().endsWith('.mjs') ? '.mjs' : '.cjs'
    const scriptPath = join(dir, `connector${ext}`)
    writeFileSync(scriptPath, staged.bytes, { mode: 0o600 })
    const sha256 = connectorSha256(staged.bytes)
    writeFileSync(
      join(dir, 'meta.json'),
      JSON.stringify({
        name: staged.name,
        source: staged.source,
        sha256,
        size: staged.bytes.byteLength,
        ext,
        ...(staged.devSourceDir ? { devSourceDir: staged.devSourceDir } : {}),
        installedAt: Date.now(),
      }, null, 2),
      { mode: 0o600 },
    )
    return {
      path: scriptPath,
      label: staged.name,
      size: staged.bytes.byteLength,
      sha256,
      source: staged.source,
      ...(staged.devSourceDir ? { devSourceDir: staged.devSourceDir } : {}),
    }
  }

  function remove(installationId: string): void {
    const dir = join(baseDir, safeId(installationId))
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch { /* ignore */ }
  }

  function resolve(installationId: string, qualifiedId: string): InstalledConnector | undefined {
    const dir = join(baseDir, safeId(installationId))
    const metaPath = join(dir, 'meta.json')
    if (existsSync(metaPath)) {
      try {
        const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as {
          name?: string
          source?: string
          sha256?: string
          size?: number
          ext?: string
          devSourceDir?: string
        }
        const ext = meta.ext === '.mjs' ? '.mjs' : '.cjs'
        const scriptPath = join(dir, `connector${ext}`)
        if (existsSync(scriptPath) && statSync(scriptPath).isFile()) {
          const bytes = readFileSync(scriptPath)
          const actualSha = connectorSha256(bytes)
          // Fail closed if the installed connector bytes were modified outside the review flow.
          if (typeof meta.sha256 === 'string' && meta.sha256.length === 64 && actualSha !== meta.sha256) {
            return undefined
          }
          return {
            path: scriptPath,
            label: meta.name || `connector${ext}`,
            size: bytes.byteLength,
            sha256: actualSha,
            source: meta.source,
            ...(typeof meta.devSourceDir === 'string' && meta.devSourceDir ? { devSourceDir: meta.devSourceDir } : {}),
          }
        }
      } catch { /* ignore corrupt meta */ }
    }
    if (distDir) {
      const startersPath = join(distDir, 'starters.json')
      if (existsSync(startersPath)) {
        try {
          const starters = JSON.parse(readFileSync(startersPath, 'utf8')) as { id?: string; connector?: string; repo?: string }[]
          const match = starters.find((s) => s.id === qualifiedId && typeof s.connector === 'string')
          if (match?.connector) {
            const bundled = join(distDir, match.connector)
            if (existsSync(bundled) && statSync(bundled).isFile()) {
              const bytes = readFileSync(bundled)
              return {
                path: bundled,
                label: match.connector,
                size: bytes.byteLength,
                sha256: connectorSha256(bytes),
                source: match.repo,
              }
            }
          }
        } catch { /* ignore */ }
      }
    }
    return undefined
  }

  return { save, remove, resolve }
}
