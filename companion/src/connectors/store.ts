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
import type { ConnectorInfo } from '../contracts/modules.ts'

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

function extractModuleId(bytes: Uint8Array, fallbackName?: string): string | undefined {
  try {
    const parsed = JSON.parse(Buffer.from(bytes).toString('utf8')) as { moduleId?: unknown }
    if (typeof parsed.moduleId === 'string' && parsed.moduleId.trim()) {
      return parsed.moduleId.trim()
    }
  } catch { /* fall through */ }
  if (fallbackName && fallbackName.toLowerCase().endsWith('.heymod')) {
    return fallbackName.slice(0, -'.heymod'.length) || undefined
  }
  return undefined
}

/** Select the single connector file matching `moduleId` (or a sole generic `connector.*`) and reject ambiguity/mismatch. */
export function selectConnectorName(candidates: readonly string[], moduleId?: string): string | undefined {
  if (candidates.length === 0) return undefined
  const sorted = [...candidates].sort()
  if (moduleId) {
    const expectedPrefix = `${moduleId.toLowerCase()}-connector.`
    const exact = sorted.filter((name) => name.toLowerCase().startsWith(expectedPrefix))
    if (exact.length > 1) {
      throw Error(`Multiple connector files match module "${moduleId}" (${exact.join(', ')}). Clean dist/ and rebuild.`)
    }
    if (exact.length === 1) return exact[0]
  }
  if (sorted.length > 1) {
    throw Error(
      `Multiple connector files found (${sorted.join(', ')})${moduleId ? ` and none matches "${moduleId}-connector"` : ''}. Clean dist/ and rebuild.`,
    )
  }
  const sole = sorted[0]
  if (moduleId && /-connector\.(cjs|mjs|js)$/i.test(sole)) {
    throw Error(`Connector "${sole}" does not match module ID "${moduleId}". Clean dist/ and rebuild.`)
  }
  return sole
}

/** Read an unpacked local module repository folder (Dev Mode) without requiring manual packing. */
export function readLocalModuleFolder(folder: string): LocalFolderModule {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    throw Error('Choose a valid module repository folder.')
  }

  let heymodBytes: Uint8Array | undefined
  let moduleId: string | undefined
  const moduleJsonPath = join(folder, 'module.json')
  if (existsSync(moduleJsonPath) && statSync(moduleJsonPath).isFile()) {
    const raw = readFileSync(moduleJsonPath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    heymodBytes = Buffer.from(JSON.stringify(canonicalize(parsed)), 'utf8')
    moduleId = extractModuleId(heymodBytes)
  } else {
    for (const searchDir of [join(folder, 'dist'), folder]) {
      if (!existsSync(searchDir) || !statSync(searchDir).isDirectory()) continue
      const found = readdirSync(searchDir).filter((name) => name.toLowerCase().endsWith('.heymod')).sort()
      if (found.length > 1) {
        throw Error(`Multiple .heymod files found (${found.join(', ')}). Clean dist/ and rebuild.`)
      }
      if (found.length === 1) {
        heymodBytes = readFileSync(join(searchDir, found[0]))
        moduleId = extractModuleId(heymodBytes, found[0])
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
    const candidates = readdirSync(distDir).filter((name) => /connector\.(cjs|mjs|js)$/i.test(name))
    const found = selectConnectorName(candidates, moduleId)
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

  function backupCurrent(dir: string): void {
    const prevDir = join(dir, 'previous')
    const metaPath = join(dir, 'meta.json')
    if (!existsSync(metaPath)) {
      // Mark that the previous edition had no installed connector so rollback removes the new one.
      mkdirSync(prevDir, { recursive: true, mode: 0o700 })
      writeFileSync(join(prevDir, 'none.json'), '{"none":true}\n', { mode: 0o600 })
      return
    }
    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { ext?: string }
      const ext = meta.ext === '.mjs' ? '.mjs' : '.cjs'
      const scriptPath = join(dir, `connector${ext}`)
      if (!existsSync(scriptPath)) return
      rmSync(prevDir, { recursive: true, force: true })
      mkdirSync(prevDir, { recursive: true, mode: 0o700 })
      writeFileSync(join(prevDir, 'meta.json'), readFileSync(metaPath), { mode: 0o600 })
      writeFileSync(join(prevDir, `connector${ext}`), readFileSync(scriptPath), { mode: 0o600 })
    } catch { /* ignore */ }
  }

  function stageSave(installationId: string, staged: StagedConnector): void {
    if (staged.bytes.byteLength <= 0 || staged.bytes.byteLength > MAX_CONNECTOR_BYTES) {
      throw Error('Connector file exceeds the 4 MiB limit.')
    }
    const dir = join(baseDir, safeId(installationId))
    const stageDir = join(dir, 'staged')
    rmSync(stageDir, { recursive: true, force: true })
    mkdirSync(stageDir, { recursive: true, mode: 0o700 })
    const ext = staged.name.toLowerCase().endsWith('.mjs') ? '.mjs' : '.cjs'
    const sha256 = connectorSha256(staged.bytes)
    const stagedScript = join(stageDir, `connector${ext}`)
    writeFileSync(stagedScript, staged.bytes, { mode: 0o600 })
    // Verify written bytes before committing manifest.
    if (connectorSha256(readFileSync(stagedScript)) !== sha256) {
      rmSync(stageDir, { recursive: true, force: true })
      throw Error('Connector write verification failed.')
    }
    writeFileSync(
      join(stageDir, 'meta.json'),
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
  }

  function abortStaged(installationId: string): void {
    const stageDir = join(baseDir, safeId(installationId), 'staged')
    try { rmSync(stageDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  function commitStaged(installationId: string, preservePrevious = false): InstalledConnector {
    const dir = join(baseDir, safeId(installationId))
    const stageDir = join(dir, 'staged')
    const stagedMetaPath = join(stageDir, 'meta.json')
    if (!existsSync(stagedMetaPath)) throw Error('Staged connector metadata is missing. Retry the update.')
    const metaRaw = readFileSync(stagedMetaPath)
    const meta = JSON.parse(metaRaw.toString('utf8')) as {
      name: string
      source?: string
      sha256: string
      size: number
      ext: '.mjs' | '.cjs'
      devSourceDir?: string
    }
    const ext = meta.ext === '.mjs' ? '.mjs' : '.cjs'
    const stagedScript = join(stageDir, `connector${ext}`)
    if (!existsSync(stagedScript) || !statSync(stagedScript).isFile()) {
      throw Error('Staged connector file is missing. Retry the update.')
    }
    const bytes = readFileSync(stagedScript)
    if (connectorSha256(bytes) !== meta.sha256) {
      throw Error('Staged connector integrity check failed. Retry the update.')
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    // Snapshot current state in memory before mutating disk so any unexpected write failure leaves current intact.
    const priorMeta = existsSync(join(dir, 'meta.json')) ? readFileSync(join(dir, 'meta.json')) : undefined
    const priorCjs = existsSync(join(dir, 'connector.cjs')) ? readFileSync(join(dir, 'connector.cjs')) : undefined
    const priorMjs = existsSync(join(dir, 'connector.mjs')) ? readFileSync(join(dir, 'connector.mjs')) : undefined
    const priorNone = existsSync(join(dir, 'none.json')) ? readFileSync(join(dir, 'none.json')) : undefined
    try {
      if (preservePrevious) backupCurrent(dir)
      const otherExt = ext === '.mjs' ? '.cjs' : '.mjs'
      try { rmSync(join(dir, `connector${otherExt}`), { force: true }) } catch { /* ignore */ }
      try { rmSync(join(dir, 'none.json'), { force: true }) } catch { /* ignore */ }
      const scriptPath = join(dir, `connector${ext}`)
      writeFileSync(scriptPath, bytes, { mode: 0o600 })
      writeFileSync(join(dir, 'meta.json'), metaRaw, { mode: 0o600 })
      try { rmSync(stageDir, { recursive: true, force: true }) } catch { /* ignore */ }
      return {
        path: scriptPath,
        label: meta.name,
        size: bytes.byteLength,
        sha256: meta.sha256,
        source: meta.source,
        ...(meta.devSourceDir ? { devSourceDir: meta.devSourceDir } : {}),
      }
    } catch (err) {
      // Restore prior active files if swapping failed mid-way.
      try {
        if (priorMeta) writeFileSync(join(dir, 'meta.json'), priorMeta, { mode: 0o600 })
        else rmSync(join(dir, 'meta.json'), { force: true })
        if (priorCjs) writeFileSync(join(dir, 'connector.cjs'), priorCjs, { mode: 0o600 })
        else rmSync(join(dir, 'connector.cjs'), { force: true })
        if (priorMjs) writeFileSync(join(dir, 'connector.mjs'), priorMjs, { mode: 0o600 })
        else rmSync(join(dir, 'connector.mjs'), { force: true })
        if (priorNone) writeFileSync(join(dir, 'none.json'), priorNone, { mode: 0o600 })
        else rmSync(join(dir, 'none.json'), { force: true })
      } catch { /* best-effort restore */ }
      throw err
    }
  }

  function save(installationId: string, staged: StagedConnector, preservePrevious = false): InstalledConnector {
    stageSave(installationId, staged)
    try {
      return commitStaged(installationId, preservePrevious)
    } catch (err) {
      abortStaged(installationId)
      throw err
    }
  }

  function clearCurrent(installationId: string, preservePrevious = false): void {
    const dir = join(baseDir, safeId(installationId))
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (preservePrevious) backupCurrent(dir)
    for (const file of ['meta.json', 'connector.cjs', 'connector.mjs']) {
      try { rmSync(join(dir, file), { force: true }) } catch { /* ignore */ }
    }
    writeFileSync(join(dir, 'none.json'), '{"none":true}\n', { mode: 0o600 })
  }

  function peekPrevious(installationId: string): ConnectorInfo | undefined {
    const dir = join(baseDir, safeId(installationId))
    const prevDir = join(dir, 'previous')
    if (existsSync(join(prevDir, 'none.json'))) return undefined
    const prevMetaPath = join(prevDir, 'meta.json')
    if (!existsSync(prevMetaPath)) {
      // If current installation has a connector, a missing previous backup must refuse rollback instead of posing as data-only.
      if (existsSync(join(dir, 'meta.json'))) {
        throw Error('Previous connector backup is missing. Cannot restore the earlier edition safely.')
      }
      return undefined
    }
    let meta: {
      name?: string
      source?: string
      sha256?: string
      ext?: string
      devSourceDir?: string
    }
    try {
      meta = JSON.parse(readFileSync(prevMetaPath, 'utf8')) as typeof meta
    } catch {
      throw Error('Previous connector metadata is damaged. Cannot restore the earlier edition safely.')
    }
    const ext = meta.ext === '.mjs' ? '.mjs' : '.cjs'
    const prevScript = join(prevDir, `connector${ext}`)
    if (!existsSync(prevScript) || !statSync(prevScript).isFile()) {
      throw Error('Previous connector backup file is missing. Cannot restore the earlier edition safely.')
    }
    const bytes = readFileSync(prevScript)
    const actualSha = connectorSha256(bytes)
    if (typeof meta.sha256 === 'string' && meta.sha256.length === 64 && actualSha !== meta.sha256) {
      throw Error('Previous connector backup failed integrity check. Cannot restore the earlier edition safely.')
    }
    return {
      name: meta.name || `connector${ext}`,
      size: bytes.byteLength,
      sha256: actualSha,
      ...(meta.source ? { source: meta.source } : {}),
      ...(typeof meta.devSourceDir === 'string' && meta.devSourceDir ? { devFolder: true } : {}),
    }
  }

  function rollback(installationId: string): void {
    const dir = join(baseDir, safeId(installationId))
    const prevDir = join(dir, 'previous')
    // Validate backup completeness/integrity before mutating anything.
    const verified = peekPrevious(installationId)
    if (!verified) {
      if (existsSync(join(prevDir, 'none.json'))) {
        clearCurrent(installationId, false)
        try { rmSync(prevDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
      return
    }
    const prevMetaPath = join(prevDir, 'meta.json')
    const metaRaw = readFileSync(prevMetaPath)
    const meta = JSON.parse(metaRaw.toString('utf8')) as { ext?: string }
    const ext = meta.ext === '.mjs' ? '.mjs' : '.cjs'
    const prevScript = join(prevDir, `connector${ext}`)
    const bytes = readFileSync(prevScript)
    const otherExt = ext === '.mjs' ? '.cjs' : '.mjs'
    try { rmSync(join(dir, `connector${otherExt}`), { force: true }) } catch { /* ignore */ }
    try { rmSync(join(dir, 'none.json'), { force: true }) } catch { /* ignore */ }
    writeFileSync(join(dir, `connector${ext}`), bytes, { mode: 0o600 })
    writeFileSync(join(dir, 'meta.json'), metaRaw, { mode: 0o600 })
    try { rmSync(prevDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  const originsPath = join(baseDir, 'origins.json')
  function readOrigins(): Record<string, string> {
    if (!existsSync(originsPath)) return {}
    try {
      const parsed = JSON.parse(readFileSync(originsPath, 'utf8')) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return Object.fromEntries(
          Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === 'string' && v.trim()),
        ) as Record<string, string>
      }
    } catch { /* ignore */ }
    return {}
  }
  function setOriginRepo(installationId: string, repoSlug: string): void {
    mkdirSync(baseDir, { recursive: true, mode: 0o700 })
    const map = readOrigins()
    map[installationId] = repoSlug.toLowerCase()
    writeFileSync(originsPath, JSON.stringify(map, null, 2), { mode: 0o600 })
  }
  function getOriginRepo(installationId: string): string | undefined {
    return readOrigins()[installationId]
  }
  function removeOriginRepo(installationId: string): void {
    if (!existsSync(originsPath)) return
    const map = readOrigins()
    if (!(installationId in map)) return
    delete map[installationId]
    try { writeFileSync(originsPath, JSON.stringify(map, null, 2), { mode: 0o600 }) } catch { /* ignore */ }
  }

  function remove(installationId: string): void {
    const dir = join(baseDir, safeId(installationId))
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch { /* ignore */ }
    removeOriginRepo(installationId)
  }

  function resolve(installationId: string, qualifiedId: string): InstalledConnector | undefined {
    const dir = join(baseDir, safeId(installationId))
    if (existsSync(join(dir, 'none.json'))) return undefined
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

  return {
    stageSave,
    commitStaged,
    abortStaged,
    save,
    clearCurrent,
    peekPrevious,
    rollback,
    remove,
    resolve,
    setOriginRepo,
    getOriginRepo,
    removeOriginRepo,
  }
}
