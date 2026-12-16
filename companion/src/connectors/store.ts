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
  readonly manifestDigest?: string
  readonly originRepo?: string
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

type DirState =
  | {
      readonly status: 'ok'
      readonly ext: '.cjs' | '.mjs'
      readonly bytes: Buffer
      readonly metaRaw: Buffer
      readonly connector: InstalledConnector
      readonly manifestDigest?: string
      readonly originRepo?: string
    }
  | {
      readonly status: 'none'
      readonly raw: Buffer
      readonly manifestDigest?: string
      readonly originRepo?: string
    }
  | { readonly status: 'missing' }
  | { readonly status: 'damaged'; readonly reason: string }

interface DirSnapshot {
  readonly existed: boolean
  readonly meta?: Buffer
  readonly cjs?: Buffer
  readonly mjs?: Buffer
  readonly none?: Buffer
}

function statEntry(path: string): string {
  try {
    const s = statSync(path)
    return `${s.size}:${s.mtimeMs}:${s.ctimeMs}`
  } catch {
    return '-'
  }
}

function dirStatSignature(dir: string): string {
  return [
    statEntry(join(dir, 'none.json')),
    statEntry(join(dir, 'meta.json')),
    statEntry(join(dir, 'connector.cjs')),
    statEntry(join(dir, 'connector.mjs')),
  ].join('|')
}

function readDirState(dir: string): DirState {
  if (!existsSync(dir)) return { status: 'missing' }
  const nonePath = join(dir, 'none.json')
  const metaPath = join(dir, 'meta.json')
  const cjsPath = join(dir, 'connector.cjs')
  const mjsPath = join(dir, 'connector.mjs')
  const hasNone = existsSync(nonePath)
  const hasMeta = existsSync(metaPath)
  const hasScript = existsSync(cjsPath) || existsSync(mjsPath)

  if (hasNone && hasMeta) {
    return { status: 'damaged', reason: 'Connector metadata is ambiguous.' }
  }
  if (hasNone) {
    try {
      const raw = readFileSync(nonePath)
      const parsed = JSON.parse(raw.toString('utf8')) as {
        none?: unknown
        manifestDigest?: unknown
        originRepo?: unknown
      }
      if (!parsed || typeof parsed !== 'object' || parsed.none !== true) {
        return { status: 'damaged', reason: 'Data-only marker is damaged.' }
      }
      return {
        status: 'none',
        raw,
        ...(typeof parsed.manifestDigest === 'string' && parsed.manifestDigest ? { manifestDigest: parsed.manifestDigest } : {}),
        ...(typeof parsed.originRepo === 'string' && parsed.originRepo ? { originRepo: parsed.originRepo } : {}),
      }
    } catch {
      return { status: 'damaged', reason: 'Data-only marker is damaged.' }
    }
  }
  if (hasMeta) {
    let metaRaw: Buffer
    let meta: {
      name?: unknown
      source?: unknown
      sha256?: unknown
      ext?: unknown
      devSourceDir?: unknown
      manifestDigest?: unknown
      originRepo?: unknown
    }
    try {
      metaRaw = readFileSync(metaPath)
      meta = JSON.parse(metaRaw.toString('utf8')) as typeof meta
    } catch {
      return { status: 'damaged', reason: 'Connector metadata is damaged.' }
    }
    const ext = meta.ext === '.mjs' ? '.mjs' : '.cjs'
    const scriptPath = join(dir, `connector${ext}`)
    if (!existsSync(scriptPath) || !statSync(scriptPath).isFile()) {
      return { status: 'damaged', reason: 'Connector script file is missing.' }
    }
    const bytes = readFileSync(scriptPath)
    const actualSha = connectorSha256(bytes)
    if (typeof meta.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(meta.sha256) || actualSha !== meta.sha256.toLowerCase()) {
      return { status: 'damaged', reason: 'Connector script failed integrity check.' }
    }
    return {
      status: 'ok',
      ext,
      bytes,
      metaRaw,
      connector: {
        path: scriptPath,
        label: typeof meta.name === 'string' && meta.name ? meta.name : `connector${ext}`,
        size: bytes.byteLength,
        sha256: actualSha,
        ...(typeof meta.source === 'string' && meta.source ? { source: meta.source } : {}),
        ...(typeof meta.devSourceDir === 'string' && meta.devSourceDir ? { devSourceDir: meta.devSourceDir } : {}),
      },
      ...(typeof meta.manifestDigest === 'string' && meta.manifestDigest ? { manifestDigest: meta.manifestDigest } : {}),
      ...(typeof meta.originRepo === 'string' && meta.originRepo ? { originRepo: meta.originRepo } : {}),
    }
  }
  if (hasScript) {
    return { status: 'damaged', reason: 'Connector metadata is missing.' }
  }
  return { status: 'missing' }
}

function snapshotDir(dir: string): DirSnapshot {
  if (!existsSync(dir)) return { existed: false }
  return {
    existed: true,
    meta: existsSync(join(dir, 'meta.json')) ? readFileSync(join(dir, 'meta.json')) : undefined,
    cjs: existsSync(join(dir, 'connector.cjs')) ? readFileSync(join(dir, 'connector.cjs')) : undefined,
    mjs: existsSync(join(dir, 'connector.mjs')) ? readFileSync(join(dir, 'connector.mjs')) : undefined,
    none: existsSync(join(dir, 'none.json')) ? readFileSync(join(dir, 'none.json')) : undefined,
  }
}

function restoreDir(dir: string, snap: DirSnapshot): void {
  if (!snap.existed) {
    rmSync(dir, { recursive: true, force: true })
    return
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (snap.meta) writeFileSync(join(dir, 'meta.json'), snap.meta, { mode: 0o600 })
  else rmSync(join(dir, 'meta.json'), { force: true })
  if (snap.cjs) writeFileSync(join(dir, 'connector.cjs'), snap.cjs, { mode: 0o600 })
  else rmSync(join(dir, 'connector.cjs'), { force: true })
  if (snap.mjs) writeFileSync(join(dir, 'connector.mjs'), snap.mjs, { mode: 0o600 })
  else rmSync(join(dir, 'connector.mjs'), { force: true })
  if (snap.none) writeFileSync(join(dir, 'none.json'), snap.none, { mode: 0o600 })
  else rmSync(join(dir, 'none.json'), { force: true })
}

/** Persistent per-profile store for approved module connectors, with bundled starter fallback. */
export function connectorStore(profileDir: string, distDir?: string) {
  const baseDir = join(profileDir, 'connectors')
  const stateCache = new Map<string, { sig: string; state: DirState }>()
  const reconciled = new Set<string>()

  function readCachedDirState(dir: string, bypassCache = false): DirState {
    if (bypassCache) {
      const fresh = readDirState(dir)
      if (existsSync(dir)) stateCache.set(dir, { sig: dirStatSignature(dir), state: fresh })
      else stateCache.delete(dir)
      return fresh
    }
    if (!existsSync(dir)) {
      stateCache.delete(dir)
      return { status: 'missing' }
    }
    const sig = dirStatSignature(dir)
    const hit = stateCache.get(dir)
    if (hit && hit.sig === sig) return hit.state
    const fresh = readDirState(dir)
    stateCache.set(dir, { sig, state: fresh })
    return fresh
  }

  function invalidate(installationId: string): void {
    const dir = join(baseDir, safeId(installationId))
    stateCache.delete(dir)
    stateCache.delete(join(dir, 'staged'))
    stateCache.delete(join(dir, 'previous'))
  }

  function backupCurrent(dir: string): void {
    const prevDir = join(dir, 'previous')
    const current = readDirState(dir)
    if (current.status === 'damaged') {
      // Current storage is incomplete or damaged: never keep an older backup posing as the current edition.
      rmSync(prevDir, { recursive: true, force: true })
      stateCache.delete(prevDir)
      return
    }
    rmSync(prevDir, { recursive: true, force: true })
    mkdirSync(prevDir, { recursive: true, mode: 0o700 })
    if (current.status === 'ok') {
      writeFileSync(join(prevDir, `connector${current.ext}`), current.bytes, { mode: 0o600 })
      writeFileSync(join(prevDir, 'meta.json'), current.metaRaw, { mode: 0o600 })
    } else if (current.status === 'none') {
      writeFileSync(join(prevDir, 'none.json'), current.raw, { mode: 0o600 })
    } else {
      // Mark that the previous edition had no installed connector so rollback removes the new one.
      writeFileSync(join(prevDir, 'none.json'), '{"none":true}\n', { mode: 0o600 })
    }
    stateCache.delete(prevDir)
  }

  function stageSave(installationId: string, staged: StagedConnector): void {
    if (staged.bytes.byteLength <= 0 || staged.bytes.byteLength > MAX_CONNECTOR_BYTES) {
      throw Error('Connector file exceeds the 4 MiB limit.')
    }
    reconciled.add(safeId(installationId))
    invalidate(installationId)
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
        ...(staged.manifestDigest ? { manifestDigest: staged.manifestDigest } : {}),
        ...(staged.originRepo ? { originRepo: staged.originRepo.toLowerCase() } : {}),
        installedAt: Date.now(),
      }, null, 2),
      { mode: 0o600 },
    )
    invalidate(installationId)
  }

  function stageClear(installationId: string, opts?: { manifestDigest?: string; originRepo?: string }): void {
    reconciled.add(safeId(installationId))
    invalidate(installationId)
    const dir = join(baseDir, safeId(installationId))
    const stageDir = join(dir, 'staged')
    rmSync(stageDir, { recursive: true, force: true })
    mkdirSync(stageDir, { recursive: true, mode: 0o700 })
    writeFileSync(
      join(stageDir, 'none.json'),
      JSON.stringify({
        none: true,
        ...(opts?.manifestDigest ? { manifestDigest: opts.manifestDigest } : {}),
        ...(opts?.originRepo ? { originRepo: opts.originRepo.toLowerCase() } : {}),
      }) + '\n',
      { mode: 0o600 },
    )
    invalidate(installationId)
  }

  function abortStaged(installationId: string): void {
    invalidate(installationId)
    const stageDir = join(baseDir, safeId(installationId), 'staged')
    try { rmSync(stageDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  function commitStaged(installationId: string, preservePrevious = false): InstalledConnector | undefined {
    reconciled.add(safeId(installationId))
    invalidate(installationId)
    const dir = join(baseDir, safeId(installationId))
    const stageDir = join(dir, 'staged')
    const prevDir = join(dir, 'previous')
    const staged = readDirState(stageDir)
    if (staged.status !== 'ok' && staged.status !== 'none') {
      throw Error('Staged connector is missing or damaged. Retry the update.')
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    // Snapshot both active and previous states in memory before mutating disk so any failure restores the exact prior pair.
    const priorCurrent = snapshotDir(dir)
    const priorPrev = snapshotDir(prevDir)
    try {
      if (preservePrevious) backupCurrent(dir)
      if (staged.status === 'ok') {
        const scriptPath = join(dir, `connector${staged.ext}`)
        const otherExt = staged.ext === '.mjs' ? '.cjs' : '.mjs'
        writeFileSync(scriptPath, staged.bytes, { mode: 0o600 })
        writeFileSync(join(dir, 'meta.json'), staged.metaRaw, { mode: 0o600 })
        try { rmSync(join(dir, `connector${otherExt}`), { force: true }) } catch { /* ignore */ }
        try { rmSync(join(dir, 'none.json'), { force: true }) } catch { /* ignore */ }
        if (staged.originRepo) setOriginRepo(installationId, staged.originRepo)
        try { rmSync(stageDir, { recursive: true, force: true }) } catch { /* ignore */ }
        invalidate(installationId)
        return { ...staged.connector, path: scriptPath }
      }
      writeFileSync(join(dir, 'none.json'), staged.raw, { mode: 0o600 })
      for (const file of ['meta.json', 'connector.cjs', 'connector.mjs']) {
        try { rmSync(join(dir, file), { force: true }) } catch { /* ignore */ }
      }
      if (staged.originRepo) setOriginRepo(installationId, staged.originRepo)
      try { rmSync(stageDir, { recursive: true, force: true }) } catch { /* ignore */ }
      invalidate(installationId)
      return undefined
    } catch (err) {
      try {
        restoreDir(dir, priorCurrent)
        restoreDir(prevDir, priorPrev)
      } catch { /* best-effort restore */ }
      invalidate(installationId)
      throw err
    }
  }

  function save(installationId: string, staged: StagedConnector, preservePrevious = false): InstalledConnector {
    stageSave(installationId, staged)
    try {
      return commitStaged(installationId, preservePrevious)!
    } catch (err) {
      abortStaged(installationId)
      throw err
    }
  }

  function clearCurrent(installationId: string, preservePrevious = false, manifestDigest?: string): void {
    reconciled.add(safeId(installationId))
    invalidate(installationId)
    const dir = join(baseDir, safeId(installationId))
    const prevDir = join(dir, 'previous')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const priorCurrent = snapshotDir(dir)
    const priorPrev = snapshotDir(prevDir)
    try {
      if (preservePrevious) backupCurrent(dir)
      writeFileSync(
        join(dir, 'none.json'),
        JSON.stringify({
          none: true,
          ...(manifestDigest ? { manifestDigest } : {}),
        }) + '\n',
        { mode: 0o600 },
      )
      for (const file of ['meta.json', 'connector.cjs', 'connector.mjs']) {
        try { rmSync(join(dir, file), { force: true }) } catch { /* ignore */ }
      }
      try { rmSync(join(dir, 'staged'), { recursive: true, force: true }) } catch { /* ignore */ }
      invalidate(installationId)
    } catch (err) {
      try {
        restoreDir(dir, priorCurrent)
        restoreDir(prevDir, priorPrev)
      } catch { /* best-effort restore */ }
      invalidate(installationId)
      throw err
    }
  }

  function peekPrevious(
    installationId: string,
    expectedPreviousDigest?: string,
    previousNeedsConnector?: boolean,
    expectedPreviousConnectorSha256?: string | null,
  ): ConnectorInfo | undefined {
    const dir = join(baseDir, safeId(installationId))
    const prevDir = join(dir, 'previous')
    const prev = readDirState(prevDir)
    const current = readDirState(dir)
    if (prev.status === 'damaged') {
      throw Error('Previous connector backup is damaged. Cannot restore the earlier edition safely.')
    }
    if (prev.status === 'none') {
      if (previousNeedsConnector || typeof expectedPreviousConnectorSha256 === 'string') {
        throw Error('Previous connector backup is missing. Cannot restore the earlier edition safely.')
      }
      if (expectedPreviousDigest && prev.manifestDigest && prev.manifestDigest !== expectedPreviousDigest) {
        throw Error('Previous connector backup does not match the earlier edition. Cannot restore safely.')
      }
      return undefined
    }
    if (prev.status === 'missing') {
      if (previousNeedsConnector || typeof expectedPreviousConnectorSha256 === 'string' || current.status !== 'missing' || existsSync(prevDir)) {
        throw Error('Previous connector backup is missing. Cannot restore the earlier edition safely.')
      }
      return undefined
    }
    if (expectedPreviousConnectorSha256 === null) {
      throw Error('Previous connector backup does not match the earlier data-only edition. Cannot restore safely.')
    }
    if (expectedPreviousDigest && prev.manifestDigest && prev.manifestDigest !== expectedPreviousDigest) {
      throw Error('Previous connector backup does not match the earlier edition. Cannot restore safely.')
    }
    if (typeof expectedPreviousConnectorSha256 === 'string' && prev.connector.sha256 !== expectedPreviousConnectorSha256) {
      throw Error('Previous connector backup failed approved hash verification. Cannot restore safely.')
    }
    return {
      name: prev.connector.label,
      size: prev.connector.size,
      sha256: prev.connector.sha256,
      ...(prev.connector.source ? { source: prev.connector.source } : {}),
      ...(prev.connector.devSourceDir ? { devFolder: true } : {}),
    }
  }

  function rollback(
    installationId: string,
    expectedPreviousDigest?: string,
    previousNeedsConnector?: boolean,
    expectedPreviousConnectorSha256?: string | null,
  ): void {
    reconciled.add(safeId(installationId))
    const dir = join(baseDir, safeId(installationId))
    const prevDir = join(dir, 'previous')
    // Validate backup completeness, manifest-digest binding, and approved SQLite hash before mutating anything.
    peekPrevious(installationId, expectedPreviousDigest, previousNeedsConnector, expectedPreviousConnectorSha256)
    const prev = readDirState(prevDir)
    if (prev.status === 'missing') return
    if (prev.status === 'damaged') {
      throw Error('Previous connector backup is damaged. Cannot restore the earlier edition safely.')
    }
    const priorCurrent = snapshotDir(dir)
    try {
      if (prev.status === 'none') {
        writeFileSync(join(dir, 'none.json'), prev.raw, { mode: 0o600 })
        for (const file of ['meta.json', 'connector.cjs', 'connector.mjs']) {
          try { rmSync(join(dir, file), { force: true }) } catch { /* ignore */ }
        }
      } else {
        const otherExt = prev.ext === '.mjs' ? '.cjs' : '.mjs'
        writeFileSync(join(dir, `connector${prev.ext}`), prev.bytes, { mode: 0o600 })
        writeFileSync(join(dir, 'meta.json'), prev.metaRaw, { mode: 0o600 })
        try { rmSync(join(dir, `connector${otherExt}`), { force: true }) } catch { /* ignore */ }
        try { rmSync(join(dir, 'none.json'), { force: true }) } catch { /* ignore */ }
      }
      try { rmSync(prevDir, { recursive: true, force: true }) } catch { /* ignore */ }
      invalidate(installationId)
    } catch (err) {
      try {
        restoreDir(dir, priorCurrent)
      } catch { /* best-effort restore */ }
      invalidate(installationId)
      throw err
    }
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
    reconciled.add(safeId(installationId))
    invalidate(installationId)
    const dir = join(baseDir, safeId(installationId))
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch { /* ignore */ }
    removeOriginRepo(installationId)
  }

  function matchesApprovedPin(
    state: DirState,
    expectedManifestDigest: string,
    expectedConnectorSha256?: string | null,
  ): boolean {
    if (state.status !== 'ok' && state.status !== 'none') return false
    if (state.manifestDigest !== expectedManifestDigest) return false
    if (expectedConnectorSha256 === null) return state.status === 'none'
    if (typeof expectedConnectorSha256 === 'string') {
      return state.status === 'ok' && state.connector.sha256 === expectedConnectorSha256
    }
    return true
  }

  function reconcileInstallation(
    installationId: string,
    expectedManifestDigest: string,
    expectedConnectorSha256?: string | null,
  ): void {
    const safe = safeId(installationId)
    if (reconciled.has(safe)) return
    reconciled.add(safe)
    const dir = join(baseDir, safe)
    if (!existsSync(dir)) return
    const stageDir = join(dir, 'staged')
    const prevDir = join(dir, 'previous')

    if (existsSync(stageDir)) {
      const staged = readDirState(stageDir)
      if (matchesApprovedPin(staged, expectedManifestDigest, expectedConnectorSha256)) {
        const curBefore = readDirState(dir)
        const preserve = (curBefore.status === 'ok' || curBefore.status === 'none')
          && curBefore.manifestDigest !== expectedManifestDigest
        try {
          commitStaged(installationId, preserve)
        } catch { /* fail closed below if recovery cannot write */ }
      } else {
        // Staged files do not match the committed SQLite (digest, approved connector hash) pair: discard orphan/unapproved stage.
        abortStaged(installationId)
      }
    }
    if (existsSync(prevDir)) {
      const curNow = readDirState(dir)
      if (!matchesApprovedPin(curNow, expectedManifestDigest, expectedConnectorSha256)) {
        const prev = readDirState(prevDir)
        if (matchesApprovedPin(prev, expectedManifestDigest, expectedConnectorSha256)) {
          try {
            rollback(installationId, expectedManifestDigest, undefined, expectedConnectorSha256)
          } catch { /* fail closed below */ }
        }
      }
    }
  }

  function resolve(
    installationId: string,
    qualifiedId: string,
    expectedManifestDigest?: string,
    expectedConnectorSha256?: string | null,
    bypassCache = false,
  ): InstalledConnector | undefined {
    const safe = safeId(installationId)
    const dir = join(baseDir, safe)

    // Startup-only reconciliation: runs at most once per store open, NEVER during a live mid-run update.
    if (expectedManifestDigest && !reconciled.has(safe)) {
      reconcileInstallation(installationId, expectedManifestDigest, expectedConnectorSha256)
    }

    // If SQLite explicitly pinned this edition as data-only (`null`), never resolve or fall back to any script.
    if (expectedConnectorSha256 === null) {
      return undefined
    }

    const current = readCachedDirState(dir, bypassCache)
    if (current.status === 'ok') {
      if (expectedManifestDigest && current.manifestDigest && current.manifestDigest !== expectedManifestDigest) {
        return undefined
      }
      if (typeof expectedConnectorSha256 === 'string' && current.connector.sha256 !== expectedConnectorSha256) {
        return undefined
      }
      return current.connector
    }
    if (current.status === 'none' || current.status === 'damaged') {
      // Explicit data-only edition or damaged per-profile storage must never silently fall back to distDir.
      return undefined
    }
    if (typeof expectedConnectorSha256 === 'string') {
      // SQLite pinned an approved connector hash, but the per-profile file is missing -> fail closed.
      return undefined
    }
    if (distDir) {
      const startersPath = join(distDir, 'starters.json')
      if (existsSync(startersPath)) {
        try {
          const starters = JSON.parse(readFileSync(startersPath, 'utf8')) as {
            id?: string
            replaces?: string[]
            connector?: string
            repo?: string
          }[]
          const match = starters.find(
            (s) => (s.id === qualifiedId || s.replaces?.includes(qualifiedId)) && typeof s.connector === 'string',
          )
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

  /** Reconcile connector storage against committed SQLite installations on startup, cleaning orphan folders and origins. */
  function reconcile(
    installed: readonly {
      installationId: string
      qualifiedId: string
      digest: string
      connectorSha256?: string | null
    }[],
  ): void {
    const keepSafe = new Set<string>()
    const keepIds = new Set<string>()
    for (const item of installed) {
      keepSafe.add(safeId(item.installationId))
      keepIds.add(item.installationId)
      reconcileInstallation(item.installationId, item.digest, item.connectorSha256)
    }
    if (existsSync(baseDir)) {
      try {
        for (const entry of readdirSync(baseDir)) {
          if (entry === 'origins.json') continue
          if (!keepSafe.has(entry)) {
            rmSync(join(baseDir, entry), { recursive: true, force: true })
          }
        }
      } catch { /* ignore */ }
    }
    if (existsSync(originsPath)) {
      const origins = readOrigins()
      let dirty = false
      for (const id of Object.keys(origins)) {
        if (!keepIds.has(id)) {
          delete origins[id]
          dirty = true
        }
      }
      if (dirty) {
        try { writeFileSync(originsPath, JSON.stringify(origins, null, 2), { mode: 0o600 }) } catch { /* ignore */ }
      }
    }
  }

  return {
    stageSave,
    stageClear,
    commitStaged,
    abortStaged,
    save,
    clearCurrent,
    peekPrevious,
    rollback,
    remove,
    resolve,
    verifyForLaunch: (
      installationId: string,
      qualifiedId: string,
      expectedManifestDigest?: string,
      expectedConnectorSha256?: string | null,
    ) => resolve(installationId, qualifiedId, expectedManifestDigest, expectedConnectorSha256, true),
    reconcile,
    setOriginRepo,
    getOriginRepo,
    removeOriginRepo,
  }
}
