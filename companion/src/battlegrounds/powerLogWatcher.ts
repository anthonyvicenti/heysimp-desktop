/**
 * Hearthstone `log.config` auto-configuration and live `Power.log` file tailer.
 *
 * Pure read-only log tailing (identical to Hearthstone Deck Tracker & Firestone):
 * zero memory reading, zero game inputs, works in exclusive fullscreen or windowed
 * mode at any resolution/DPI, and automatically switches when Hearthstone restarts.
 */
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { Candidate, SourceFrame } from '../contracts/modules.ts'
import { BattlegroundsPowerLogParser } from './powerLog.ts'

const POWER_SECTION_LINES = [
  '[Power]',
  'LogLevel=1',
  'FilePrinting=true',
  'ConsolePrinting=false',
  'ScreenPrinting=false',
  'Verbose=true',
]

export function hearthstoneLogConfigPath(platform: NodeJS.Platform = process.platform, env = process.env, home = homedir()): string | undefined {
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    return join(localAppData, 'Blizzard', 'Hearthstone', 'log.config')
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Preferences', 'Blizzard', 'Hearthstone', 'log.config')
  }
  return undefined
}

export interface HearthstoneLogConfigStatus {
  readonly logConfigPath?: string
  readonly clientConfigPath?: string
  readonly logConfigured: boolean
  readonly limitLifted: boolean
  readonly configured: boolean
}

/** Read-only check of whether Hearthstone's log.config and client.config already allow unbounded Power.log output. */
export function inspectHearthstoneLogConfig(
  configPath = hearthstoneLogConfigPath(),
  clientConfigPath?: string,
): HearthstoneLogConfigStatus {
  let logConfigured = false
  if (configPath && existsSync(configPath)) {
    try {
      const lines = readFileSync(configPath, 'utf8').split(/\r?\n/)
      const startIdx = lines.findIndex(line => /^\[Power\]\s*$/i.test(line.trim()))
      if (startIdx >= 0) {
        let endIdx = lines.length
        for (let i = startIdx + 1; i < lines.length; i++) {
          if (/^\s*\[[^\]]+\]\s*$/.test(lines[i])) {
            endIdx = i
            break
          }
        }
        const section = lines.slice(startIdx, endIdx).join('\n')
        logConfigured = /LogLevel\s*=\s*1\b/i.test(section)
          && /FilePrinting\s*=\s*true\b/i.test(section)
          && /Verbose\s*=\s*true\b/i.test(section)
      }
    } catch {
      logConfigured = false
    }
  }
  let limitLifted = !clientConfigPath
  if (clientConfigPath && existsSync(clientConfigPath)) {
    try {
      const lines = readFileSync(clientConfigPath, 'utf8').split(/\r?\n/)
      const startIdx = lines.findIndex(line => /^\[Log\]\s*$/i.test(line.trim()))
      if (startIdx >= 0) {
        let endIdx = lines.length
        for (let i = startIdx + 1; i < lines.length; i++) {
          if (/^\s*\[[^\]]+\]\s*$/.test(lines[i])) {
            endIdx = i
            break
          }
        }
        const sectionLines = lines.slice(startIdx, endIdx)
        limitLifted = sectionLines.some(line => /^\s*FileSizeLimit\.Int\s*=\s*-1\s*$/i.test(line))
      }
    } catch {
      limitLifted = false
    }
  }
  return {
    ...(configPath ? { logConfigPath: configPath } : {}),
    ...(clientConfigPath ? { clientConfigPath } : {}),
    logConfigured,
    limitLifted,
    configured: logConfigured && limitLifted,
  }
}

/** Ensure `[Power]` with FilePrinting=true and Verbose=true is enabled in Hearthstone's log.config. */
export function ensureHearthstoneLogConfig(
  configPath = hearthstoneLogConfigPath(),
): { path?: string; enabled: boolean; changed: boolean } {
  if (!configPath) return { enabled: false, changed: false }
  try {
    const existing = existsSync(configPath) ? readFileSync(configPath, 'utf8') : ''
    const lines = existing ? existing.split(/\r?\n/) : []
    const startIdx = lines.findIndex(line => /^\[Power\]\s*$/i.test(line.trim()))
    if (startIdx >= 0) {
      let endIdx = lines.length
      for (let i = startIdx + 1; i < lines.length; i++) {
        if (/^\s*\[[^\]]+\]\s*$/.test(lines[i])) {
          endIdx = i
          break
        }
      }
      const section = lines.slice(startIdx, endIdx).join('\n')
      const ok = /LogLevel\s*=\s*1\b/i.test(section)
        && /FilePrinting\s*=\s*true\b/i.test(section)
        && /Verbose\s*=\s*true\b/i.test(section)
      if (ok) return { path: configPath, enabled: true, changed: false }
      const before = lines.slice(0, startIdx)
      const after = lines.slice(endIdx)
      const replacement = after.length > 0 ? [...POWER_SECTION_LINES, ''] : POWER_SECTION_LINES
      const next = [...before, ...replacement, ...after].join('\n').replace(/\n*$/, '\n')
      writeFileSync(configPath, next, 'utf8')
      return { path: configPath, enabled: true, changed: true }
    }
    mkdirSync(dirname(configPath), { recursive: true })
    const powerBlock = POWER_SECTION_LINES.join('\n')
    const next = existing.trim() ? existing.trimEnd() + '\n\n' + powerBlock + '\n' : powerBlock + '\n'
    writeFileSync(configPath, next, 'utf8')
    return { path: configPath, enabled: true, changed: true }
  } catch {
    return { path: configPath, enabled: false, changed: false }
  }
}

/** Locate Hearthstone's `client.config` in the game install folder (parent of `Logs/`). */
export function hearthstoneClientConfigPath(logsDir?: string): string | undefined {
  const candidates: string[] = []
  if (logsDir && basename(logsDir).toLowerCase() === 'logs') {
    const parent = dirname(logsDir)
    if (existsSync(join(parent, 'Hearthstone.exe'))
      || existsSync(join(parent, 'Hearthstone.app'))
      || existsSync(join(parent, 'Hearthstone_Data'))
      || existsSync(join(parent, 'client.config'))) {
      candidates.push(join(parent, 'client.config'))
    }
  }
  const regDir = queryWindowsHearthstoneDir()
  if (regDir) candidates.push(join(regDir, 'client.config'))
  return candidates[0]
}

/**
 * Ensure `[Log]` -> `FileSizeLimit.Int=-1` in Hearthstone's `client.config` so
 * Hearthstone does not stop writing `Power.log` at its default 10,000 KB cap.
 * Preserves all existing sections and keys inside `[Log]`.
 */
export function ensureHearthstoneClientConfig(
  configPath?: string,
): { path?: string; enabled: boolean; changed: boolean } {
  if (!configPath) return { enabled: false, changed: false }
  try {
    const existing = existsSync(configPath) ? readFileSync(configPath, 'utf8') : ''
    const lines = existing ? existing.split(/\r?\n/) : []
    const startIdx = lines.findIndex(line => /^\[Log\]\s*$/i.test(line.trim()))
    if (startIdx >= 0) {
      let endIdx = lines.length
      for (let i = startIdx + 1; i < lines.length; i++) {
        if (/^\s*\[[^\]]+\]\s*$/.test(lines[i])) {
          endIdx = i
          break
        }
      }
      const sectionLines = lines.slice(startIdx, endIdx)
      const limitIdx = sectionLines.findIndex(line => /^\s*FileSizeLimit\.Int\s*=/i.test(line))
      if (limitIdx >= 0) {
        if (/^\s*FileSizeLimit\.Int\s*=\s*-1\s*$/i.test(sectionLines[limitIdx])) {
          return { path: configPath, enabled: true, changed: false }
        }
        sectionLines[limitIdx] = 'FileSizeLimit.Int=-1'
      } else {
        // Insert right after [Log] header (before any trailing blank lines).
        let insertAt = sectionLines.length
        while (insertAt > 1 && sectionLines[insertAt - 1].trim() === '') insertAt--
        sectionLines.splice(insertAt, 0, 'FileSizeLimit.Int=-1')
      }
      const next = [...lines.slice(0, startIdx), ...sectionLines, ...lines.slice(endIdx)]
        .join('\n')
        .replace(/\n*$/, '\n')
      writeFileSync(configPath, next, 'utf8')
      return { path: configPath, enabled: true, changed: true }
    }
    const block = '[Log]\nFileSizeLimit.Int=-1'
    const next = existing.trim() ? existing.trimEnd() + '\n\n' + block + '\n' : block + '\n'
    writeFileSync(configPath, next, 'utf8')
    return { path: configPath, enabled: true, changed: true }
  } catch {
    return { path: configPath, enabled: false, changed: false }
  }
}

function queryWindowsHearthstoneDir(): string | undefined {
  if (process.platform !== 'win32') return undefined
  for (const key of [
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Hearthstone',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Hearthstone',
  ]) {
    try {
      const out = execFileSync('reg', ['query', key, '/v', 'InstallLocation'], { encoding: 'utf8', timeout: 2000 })
      const match = /InstallLocation\s+REG_\w+\s+(.+)/i.exec(out)
      const dir = match?.[1]?.trim()
      if (dir && existsSync(dir)) return dir
    } catch {
      // Registry key absent on this system.
    }
  }
  return undefined
}

/** Locate Hearthstone's Logs directory across default drives, Windows registry, and AppData. */
export function findHearthstoneLogsDir(
  platform: NodeJS.Platform = process.platform,
  env = process.env,
  home = homedir(),
  customDir?: string,
): string | undefined {
  const candidates: string[] = []
  if (customDir) {
    candidates.push(customDir, join(customDir, 'Logs'))
  }
  if (platform === 'win32') {
    const regDir = queryWindowsHearthstoneDir()
    if (regDir) candidates.push(join(regDir, 'Logs'))
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const pf = env.ProgramFiles || 'C:\\Program Files'
    const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    candidates.push(
      join(pf86, 'Hearthstone', 'Logs'),
      join(pf, 'Hearthstone', 'Logs'),
      'D:\\Hearthstone\\Logs',
      'D:\\Games\\Hearthstone\\Logs',
      'D:\\Program Files (x86)\\Hearthstone\\Logs',
      'E:\\Hearthstone\\Logs',
      'E:\\Games\\Hearthstone\\Logs',
      join(localAppData, 'Blizzard', 'Hearthstone', 'Logs'),
      join(home, 'AppData', 'LocalLow', 'Blizzard Entertainment', 'Hearthstone', 'Logs'),
    )
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Hearthstone/Logs',
      join(home, 'Library', 'Logs', 'Blizzard', 'Hearthstone'),
    )
  } else {
    candidates.push(
      join(home, 'Games', 'battlenet', 'drive_c', 'Program Files (x86)', 'Hearthstone', 'Logs'),
      join(home, '.wine', 'drive_c', 'Program Files (x86)', 'Hearthstone', 'Logs'),
    )
  }
  for (const dir of candidates) {
    try {
      if (dir && existsSync(dir) && statSync(dir).isDirectory()) return dir
    } catch { /* skip */ }
  }
  return undefined
}

const SESSION_DIR_RE = /^Hearthstone_\d{4}_\d{2}_\d{2}_\d{2}_\d{2}_\d{2}$/i

/** Find the newest timestamped Hearthstone session folder inside Logs/, if any. */
export function findLatestHearthstoneSessionDir(logsDir: string): string | undefined {
  try {
    let newestName: string | undefined
    for (const entry of readdirSync(logsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !SESSION_DIR_RE.test(entry.name)) continue
      if (!newestName || entry.name > newestName) newestName = entry.name
    }
    return newestName ? join(logsDir, newestName) : undefined
  } catch {
    return undefined
  }
}

/**
 * Find the newest Power.log inside Hearthstone's Logs directory (supports timestamped subfolders).
 * When timestamped `Hearthstone_YYYY_MM_DD_HH_MM_SS` session folders exist, never falls back to an
 * older session's Power.log while the newest Hearthstone session hasn't created Power.log yet.
 */
export function findLatestPowerLog(logsDir: string): string | undefined {
  try {
    const newestSession = findLatestHearthstoneSessionDir(logsDir)
    if (newestSession) {
      const sessionLog = join(newestSession, 'Power.log')
      try {
        if (existsSync(sessionLog) && statSync(sessionLog).isFile()) return sessionLog
      } catch { /* skip */ }
      return undefined
    }
    let bestPath: string | undefined
    let bestMtime = -1
    const direct = join(logsDir, 'Power.log')
    if (existsSync(direct)) {
      const s = statSync(direct)
      if (s.isFile()) {
        bestPath = direct
        bestMtime = s.mtimeMs
      }
    }
    for (const entry of readdirSync(logsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const candidate = join(logsDir, entry.name, 'Power.log')
      try {
        if (!existsSync(candidate)) continue
        const s = statSync(candidate)
        if (s.isFile() && s.mtimeMs > bestMtime) {
          bestMtime = s.mtimeMs
          bestPath = candidate
        }
      } catch { /* skip */ }
    }
    return bestPath
  } catch {
    return undefined
  }
}

export interface PowerLogWatchOptions {
  runId: string
  sourceId: string
  generation: number
  logsDir?: string
  configPath?: string
  clientConfigPath?: string
  /** When false, never modify Hearthstone's log.config or client.config automatically. Defaults to true for standalone usage. */
  autoConfigure?: boolean
  pollMs?: number
  debounceMs?: number
  /** Ignore initial backfill when the newest Power.log has not been written in this long (default 10 min; 0 disables). */
  maxInitialAgeMs?: number
  now(): number
  /** Wall-clock timestamp source for checking Power.log freshness (defaults to Date.now). */
  wallNow?(): number
  allowed(): boolean
  deliver(candidate: Candidate, extraContext: string): void
  /** Called when the attached log is dead/truncated on initial open so the UI never displays a frozen old board. */
  stale?(message: string): void
  status(message: string | undefined): void
}

const SCAN_CHUNK_BYTES = 1024 * 1024
const SCAN_OVERLAP_BYTES = 128
const READ_CHUNK_BYTES = 512 * 1024
const DEFAULT_POLL_MS = 400
const DEFAULT_DEBOUNCE_MS = 450
const DEFAULT_MAX_INITIAL_AGE_MS = 10 * 60_000
const GAME_STATE_PREFIX = Buffer.from('GameState.DebugPrintPower()', 'ascii')
const GAME_STATE_CREATE_LINE = /^GameState\.DebugPrintPower\(\)\s*-\s*CREATE_GAME\b/
const LOG_TRUNCATED_RE = /Truncating log,\s*which has reached the size limit/i

/**
 * Scan backward through an open Power.log descriptor in bounded chunks to locate the
 * exact byte offset of the latest `GameState.DebugPrintPower() - CREATE_GAME` line.
 * Deliberately skips `PowerTaskList.DebugPrintPower() - CREATE_GAME` duplicates and
 * works on logs of any size (even > 50 MiB).
 */
export function findLastCreateGameOffset(fd: number, fileSize: number, chunkBytes = SCAN_CHUNK_BYTES): number | undefined {
  if (fileSize <= 0) return undefined
  const step = Math.max(256, chunkBytes)
  const buf = Buffer.allocUnsafe(step + SCAN_OVERLAP_BYTES)
  let cursor = fileSize
  while (cursor > 0) {
    const start = Math.max(0, cursor - step)
    const end = Math.min(fileSize, cursor + SCAN_OVERLAP_BYTES)
    const bytesRead = readSync(fd, buf, 0, end - start, start)
    if (bytesRead <= 0) break
    const slice = buf.subarray(0, bytesRead)
    let searchFrom = bytesRead
    while (searchFrom >= 0) {
      const idx = slice.lastIndexOf(GAME_STATE_PREFIX, searchFrom)
      if (idx < 0) break
      const lineEnd = slice.indexOf(0x0a, idx)
      const tail = slice.subarray(idx, lineEnd >= 0 ? lineEnd : bytesRead).toString('utf8')
      if (GAME_STATE_CREATE_LINE.test(tail)) {
        const prevNl = slice.lastIndexOf(0x0a, idx)
        return prevNl >= 0 ? start + prevNl + 1 : (start === 0 ? 0 : start + idx)
      }
      searchFrom = idx - 1
    }
    cursor = start
  }
  return undefined
}

/** Tail Hearthstone's live Power.log and emit structured Battlegrounds Candidates. */
export function watchPowerLog(options: PowerLogWatchOptions) {
  const parser = new BattlegroundsPowerLogParser()
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
  const maxInitialAgeMs = options.maxInitialAgeMs ?? DEFAULT_MAX_INITIAL_AGE_MS
  const wallNow = options.wallNow ?? (() => Date.now())
  let closed = false
  let sequence = 0
  let currentFile: string | undefined
  let offset = 0
  let remainder = ''
  let decoder = new StringDecoder('utf8')
  let truncated = false
  let lastStatus: string | undefined
  let emitTimer: ReturnType<typeof setTimeout> | undefined
  let pollTimer: ReturnType<typeof setInterval> | undefined

  const autoConfigure = options.autoConfigure !== false
  const resolvedConfigPath = options.configPath ?? hearthstoneLogConfigPath()
  let resolvedLogsDir = options.logsDir ?? findHearthstoneLogsDir()
  const resolvedClientConfigPath = options.clientConfigPath ?? hearthstoneClientConfigPath(resolvedLogsDir)
  const configResult = autoConfigure
    ? ensureHearthstoneLogConfig(resolvedConfigPath)
    : (() => {
        const status = inspectHearthstoneLogConfig(resolvedConfigPath, resolvedClientConfigPath)
        return { path: resolvedConfigPath, enabled: status.logConfigured, changed: false }
      })()
  const clientConfigResult = autoConfigure
    ? ensureHearthstoneClientConfig(resolvedClientConfigPath)
    : (() => {
        const status = inspectHearthstoneLogConfig(resolvedConfigPath, resolvedClientConfigPath)
        return { path: resolvedClientConfigPath, enabled: status.limitLifted, changed: false }
      })()

  function truncatedMessage(): string {
    return clientConfigResult.enabled
      ? 'Hearthstone Power.log hit its 10 MB limit and stopped updating. HeySimp removed the limit in client.config — restart Hearthstone once to resume live updates.'
      : 'Hearthstone Power.log hit its 10 MB limit and stopped updating. Restart Hearthstone, add [Log] FileSizeLimit.Int=-1 to Hearthstone\\client.config, or switch to Watch window.'
  }

  function report(message: string | undefined) {
    if (message === lastStatus) return
    lastStatus = message
    options.status(message)
  }

  function flushSnapshot(initial = false) {
    if (closed || !options.allowed()) return
    if (!parser.consumeDirty()) return
    if (initial && truncated) {
      const msg = truncatedMessage()
      report(msg)
      options.stale?.(msg)
      return
    }
    const frame: SourceFrame = {
      runId: options.runId,
      sourceId: options.sourceId,
      generation: options.generation,
      sequence: ++sequence,
      atMs: options.now(),
    }
    const reading = parser.snapshot(frame)
    if (!reading) {
      if (truncated) {
        report(truncatedMessage())
      } else if (!parser.hasGame) {
        report(configResult.changed
          ? 'Enabled Hearthstone Power.log — restart Hearthstone once, then start a Battlegrounds match.'
          : 'Connected to Hearthstone Power.log — waiting for a Battlegrounds match to start.')
      }
      return
    }
    if (initial && reading.candidate.facts.phase === 'end') {
      report('Last Hearthstone match ended — start a new Battlegrounds match.')
      return
    }
    report(truncated ? truncatedMessage() : undefined)
    options.deliver(reading.candidate, reading.extraContext)
  }

  function scheduleFlush() {
    if (emitTimer) clearTimeout(emitTimer)
    emitTimer = setTimeout(() => {
      emitTimer = undefined
      flushSnapshot()
    }, debounceMs)
  }

  function streamForward(fd: number, targetSize: number): boolean {
    let changed = false
    const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, Math.max(1, targetSize - offset)))
    while (offset < targetSize) {
      const toRead = Math.min(buf.length, targetSize - offset)
      const bytesRead = readSync(fd, buf, 0, toRead, offset)
      if (bytesRead <= 0) break
      offset += bytesRead
      const text = remainder + decoder.write(buf.subarray(0, bytesRead))
      const lines = text.split(/\r?\n/)
      remainder = lines.pop() ?? ''
      for (const line of lines) {
        if (!line) continue
        if (LOG_TRUNCATED_RE.test(line)) truncated = true
        if (parser.feedLine(line)) changed = true
      }
    }
    if (remainder && LOG_TRUNCATED_RE.test(remainder)) truncated = true
    return changed
  }

  function readDelta(file: string, initial: boolean) {
    let fd: number | undefined
    try {
      const stats = statSync(file)
      if (stats.size < offset) {
        // Log file truncated/rotated in place.
        offset = 0
        remainder = ''
        decoder = new StringDecoder('utf8')
        truncated = false
        parser.reset()
      }
      if (initial) {
        // Scan backward across the entire file for the latest GameState CREATE_GAME
        // (ignoring PowerTaskList duplicates and supporting logs larger than 8 MiB).
        if (stats.size > 0) {
          if (maxInitialAgeMs > 0 && wallNow() - stats.mtimeMs > maxInitialAgeMs) {
            // Do not backfill or warn about a dead log from an earlier session; wait at EOF for new live lines.
            offset = stats.size
            remainder = ''
            decoder = new StringDecoder('utf8')
            report('Waiting for a live Battlegrounds match (latest Power.log is from an earlier session).')
            return
          }
          fd = openSync(file, 'r')
          // Check tail for Hearthstone's 10 MB truncation banner before backfilling.
          const tailStart = Math.max(0, stats.size - 4096)
          const tailBuf = Buffer.allocUnsafe(stats.size - tailStart)
          const tailRead = readSync(fd, tailBuf, 0, tailBuf.length, tailStart)
          if (tailRead > 0 && LOG_TRUNCATED_RE.test(tailBuf.subarray(0, tailRead).toString('utf8'))) {
            truncated = true
            offset = stats.size
            remainder = ''
            decoder = new StringDecoder('utf8')
            const msg = truncatedMessage()
            report(msg)
            options.stale?.(msg)
            return
          }
          const createOffset = findLastCreateGameOffset(fd, stats.size)
          if (createOffset === undefined) {
            offset = stats.size
            remainder = ''
            decoder = new StringDecoder('utf8')
            return
          }
          offset = createOffset
          remainder = ''
          decoder = new StringDecoder('utf8')
          streamForward(fd, stats.size)
          flushSnapshot(true)
          if (truncated) report(truncatedMessage())
        } else {
          offset = 0
        }
        return
      }
      if (stats.size <= offset) return
      fd = openSync(file, 'r')
      const changed = streamForward(fd, stats.size)
      if (truncated) report(truncatedMessage())
      if (changed) scheduleFlush()
    } catch {
      // Transient file lock or rotation; retry on next poll tick.
    } finally {
      if (fd !== undefined) try { closeSync(fd) } catch { /* ignore */ }
    }
  }

  function poll() {
    if (closed || !options.allowed()) return
    if (!resolvedLogsDir || !existsSync(resolvedLogsDir)) {
      resolvedLogsDir = options.logsDir ?? findHearthstoneLogsDir()
    }
    if (!resolvedLogsDir) {
      report('Hearthstone Logs folder not found yet. Start Hearthstone or switch to Watch window.')
      return
    }
    const latest = findLatestPowerLog(resolvedLogsDir)
    if (!latest) {
      if (configResult.changed) {
        report('Enabled Hearthstone Power.log — restart Hearthstone once so it starts writing Power.log.')
      } else if (findLatestHearthstoneSessionDir(resolvedLogsDir)) {
        report('Connected to Hearthstone — start a Battlegrounds match.')
      } else {
        report('Waiting for Hearthstone to write Power.log (start or restart Hearthstone).')
      }
      return
    }
    if (latest !== currentFile) {
      currentFile = latest
      offset = 0
      remainder = ''
      decoder = new StringDecoder('utf8')
      truncated = false
      parser.reset()
      const priorStatus = lastStatus
      readDelta(latest, true)
      if (!parser.hasGame && !truncated && lastStatus === priorStatus) {
        report('Connected to Hearthstone Power.log — start a Battlegrounds match.')
      }
      return
    }
    readDelta(latest, false)
  }

  poll()
  pollTimer = setInterval(poll, pollMs)

  return {
    stop() {
      if (closed) return
      closed = true
      if (emitTimer) clearTimeout(emitTimer)
      if (pollTimer) clearInterval(pollTimer)
      emitTimer = pollTimer = undefined
    },
    file: () => currentFile,
    logsDir: () => resolvedLogsDir,
    configChanged: configResult.changed,
    clientConfigChanged: clientConfigResult.changed,
    truncated: () => truncated,
  }
}
