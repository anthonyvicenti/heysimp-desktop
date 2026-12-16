/**
 * Generic stdio JSON-lines Connector Protocol v1 host for HeySimp modules.
 *
 * Allows any standalone module repository (games, dev tools, creative apps,
 * etc.) to supply a read-only local sensor process that streams
 * structured `Candidate` observations without putting game-specific code in
 * HeySimp core.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Candidate, Facts, Rows } from '../contracts/modules.ts'

export const CONNECTOR_PROTOCOL_VERSION = 1
const MAX_LINE_BYTES = 128 * 1024

/** Minimal OS/runtime environment allowlist so host secrets never leak to third-party connectors. */
const SAFE_ENV_KEYS = new Set([
  'PATH',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'NODE_ENV',
])

export function safeConnectorEnv(sourceEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1' }
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (typeof value !== 'string') continue
    if (SAFE_ENV_KEYS.has(key.toUpperCase())) out[key] = value
  }
  return out
}

export interface ConnectorHostOptions {
  readonly scriptPath: string
  readonly runId: string
  readonly sourceId: string
  readonly generation: number
  readonly config?: Record<string, unknown>
  readonly executable?: string
  /** Starting frame sequence offset (carry forward across connector restarts so evidence never rejects restarted frames). */
  readonly initialSequence?: number
  /** Optional host monotonic clock (e.g. `performance.now`) used to stamp incoming frame times on the host's epoch. */
  readonly now?: () => number
  /** Optional hard timeout (ms) to abort if the connector emits nothing; when omitted, shows a non-fatal waiting status after 10s. */
  readonly readyTimeoutMs?: number
  readonly allowed: () => boolean
  readonly deliver: (candidate: Candidate, meta: { extraContext?: string; notes?: string[] }) => void
  readonly status: (message: string | undefined) => void
  readonly stale?: (message: string) => void
  readonly onReady?: (info: { name: string; version: string }) => void
  readonly onExit?: (code: number | null, detail?: string, fatal?: boolean) => void
}

export interface ConnectorHandle {
  stop(): void
  readonly ready: () => { name: string; version: string } | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sanitizeFacts(raw: Record<string, unknown>): Facts {
  const out: Record<string, number | boolean | string | null> = {}
  let count = 0
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 32) break
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      out[key] = value
      count++
    } else if (typeof value === 'string') {
      out[key] = value.slice(0, 512)
      count++
    }
  }
  return out
}

function sanitizeRows(raw: Record<string, unknown>): Rows {
  const out: Record<string, (string | null)[]> = {}
  let count = 0
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 8 || !Array.isArray(value)) continue
    out[key] = value
      .slice(0, 16)
      .map((item) => (typeof item === 'string' && item.trim() ? item.trim().slice(0, 120) : null))
    count++
  }
  return out
}

export function startConnector(options: ConnectorHostOptions): ConnectorHandle {
  let closed = false
  let readyInfo: { name: string; version: string } | undefined
  let heardFromChild = false
  let sequence = Math.max(0, Math.trunc(options.initialSequence ?? 0))
  let lastAtMs = -1
  let lastStderr = ''
  let killTimer: ReturnType<typeof setTimeout> | undefined
  let readyTimer: ReturnType<typeof setTimeout> | undefined

  const env = safeConnectorEnv(process.env)
  const child: ChildProcess = spawn(options.executable ?? process.execPath, [options.scriptPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env,
    windowsHide: true,
  })
  const hardReadyTimeoutMs = options.readyTimeoutMs
  if (hardReadyTimeoutMs !== undefined && hardReadyTimeoutMs > 0) {
    readyTimer = setTimeout(() => {
      if (closed || heardFromChild) return
      const detail = lastStderr || 'Connector did not report ready within ' + Math.round(hardReadyTimeoutMs / 1000) + 's.'
      closed = true
      rl?.close()
      try { child.kill() } catch { /* ignore */ }
      options.onExit?.(null, detail)
    }, hardReadyTimeoutMs)
    readyTimer.unref?.()
  } else if (hardReadyTimeoutMs === undefined) {
    // Non-fatal hint for silent connectors waiting on their target app — never kill a quiet waiting process.
    readyTimer = setTimeout(() => {
      if (closed || heardFromChild) return
      options.status(lastStderr || 'Waiting for connector to respond…')
    }, 10_000)
    readyTimer.unref?.()
  }

  child.stderr?.on('data', (chunk: Buffer | string) => {
    const lines = String(chunk).split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    if (lines.length) lastStderr = lines[lines.length - 1].slice(0, 240)
  })

  const rl = child.stdout ? createInterface({ input: child.stdout, crlfDelay: Infinity }) : null
  rl?.on('line', (line) => {
    if (closed || !options.allowed()) return
    if (!line.trim() || Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return
    }
    if (!isRecord(parsed) || parsed.protocol !== CONNECTOR_PROTOCOL_VERSION || typeof parsed.type !== 'string') return
    if (!heardFromChild) {
      heardFromChild = true
      clearTimeout(readyTimer)
    }

    switch (parsed.type) {
      case 'ready': {
        if (typeof parsed.name === 'string' && parsed.name.trim()) {
          readyInfo = {
            name: parsed.name.trim().slice(0, 120),
            version: typeof parsed.version === 'string' ? parsed.version.trim().slice(0, 40) : '1.0.0',
          }
          options.onReady?.(readyInfo)
        }
        break
      }
      case 'frame': {
        if (!isRecord(parsed.facts)) break
        // Always stamp frame times on the host's own clock when provided so
        // child `Date.now()` timestamps never collide with `performance.now()`.
        const rawAtMs = options.now
          ? options.now()
          : (typeof parsed.atMs === 'number' && Number.isFinite(parsed.atMs) ? parsed.atMs : Date.now())
        const atMs = Math.max(lastAtMs, rawAtMs)
        lastAtMs = atMs
        const facts = sanitizeFacts(parsed.facts)
        const rows = isRecord(parsed.rows) ? sanitizeRows(parsed.rows) : undefined
        const extraContext = typeof parsed.extraContext === 'string' && parsed.extraContext.trim()
          ? parsed.extraContext.trim().slice(0, 1500)
          : undefined
        const notes = Array.isArray(parsed.notes)
          ? parsed.notes
              .filter((n): n is string => typeof n === 'string' && n.trim().length > 0)
              .slice(0, 16)
              .map((n) => n.trim().slice(0, 300))
          : undefined
        const candidate: Candidate = {
          runId: options.runId,
          sourceId: options.sourceId,
          generation: options.generation,
          sequence: ++sequence,
          atMs,
          facts,
          ...(rows ? { rows } : {}),
        }
        options.deliver(candidate, { ...(extraContext ? { extraContext } : {}), ...(notes?.length ? { notes } : {}) })
        break
      }
      case 'status': {
        if (parsed.message === null) options.status(undefined)
        else if (typeof parsed.message === 'string') options.status(parsed.message.trim().slice(0, 400) || undefined)
        break
      }
      case 'stale': {
        if (typeof parsed.message === 'string' && parsed.message.trim()) {
          const msg = parsed.message.trim().slice(0, 400)
          options.status(msg)
          options.stale?.(msg)
        }
        break
      }
      case 'error': {
        const errMsg = typeof parsed.message === 'string' && parsed.message.trim()
          ? parsed.message.trim().slice(0, 400)
          : undefined
        if (errMsg) options.status(errMsg)
        if (parsed.fatal === true) {
          if (errMsg) lastStderr = errMsg
          clearTimeout(readyTimer)
          if (!closed) {
            closed = true
            rl?.close()
            try { child.kill() } catch { /* ignore */ }
            options.onExit?.(1, errMsg || lastStderr || undefined, true)
          }
        }
        break
      }
    }
  })

  child.once('exit', (code) => {
    clearTimeout(readyTimer)
    clearTimeout(killTimer)
    rl?.close()
    if (!closed) {
      closed = true
      options.onExit?.(code, lastStderr || undefined)
    }
  })

  child.once('error', (err) => {
    clearTimeout(readyTimer)
    if (!closed) {
      closed = true
      rl?.close()
      options.onExit?.(null, err instanceof Error ? err.message : 'Connector process could not start.')
    }
  })

  if (child.stdin && !child.stdin.destroyed) {
    child.stdin.write(JSON.stringify({
      protocol: CONNECTOR_PROTOCOL_VERSION,
      type: 'start',
      runId: options.runId,
      sourceId: options.sourceId,
      generation: options.generation,
      config: options.config ?? {},
    }) + '\n')
  }

  function stop(): void {
    if (closed) return
    closed = true
    clearTimeout(readyTimer)
    rl?.close()
    try {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write(JSON.stringify({ protocol: CONNECTOR_PROTOCOL_VERSION, type: 'stop' }) + '\n')
        child.stdin.end()
      }
    } catch { /* ignore */ }
    killTimer = setTimeout(() => {
      try { child.kill() } catch { /* ignore */ }
    }, 1000)
  }

  return {
    stop,
    ready: () => readyInfo,
  }
}
