/**
 * Embedded single-process module host for the unified HeySimp desktop app.
 *
 * Runs the modular activity system (installed .heymod packages and standalone
 * connectors) inside HeySimp's single Electron process instead of spawning a
 * detached second Electron process (--heysimp-modules). Active module state is
 * pushed directly to the unified desktop overlay HUD.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow, BrowserWindowConstructorOptions, IpcMainEvent } from 'electron'
import { isHostAction } from '../desktop/actions.ts'
import { createLifecycle } from '../desktop/lifecycle.ts'
import { channels } from '../desktop/preload.ts'
import type {
  HostAction,
  HostView,
  InstalledModule,
  Intent,
  ModuleAction,
  RunView,
} from '../contracts/index.ts'
import type { DesktopPersona, DirectAskResult } from '../activities/module.ts'
import type { AccountChatFn } from './byok.ts'
import type { SecretSealer } from './byokStore.ts'
import { createHost } from './index.ts'
import type { Files } from './files.ts'
import { readModuleFile } from './modules.ts'
import { connectorSha256 } from '../connectors/store.ts'

export interface EmbeddedModuleState {
  runId: string
  revision: number
  title: string
  source: string
  status: string
  mode: 'active' | 'company' | 'quiet' | 'review'
  muted: boolean
  caption: string
  notes: string[]
  facts: Record<string, string>
  rows: Record<string, string[]>
  canNext: boolean
  canAsk: boolean
  canCorrect: boolean
  reason?: string
  busy?: boolean
  adviserLabel?: string
  hasExternalAdviser?: boolean
  offline?: boolean
  framesRead?: number
  notice?: string
  roundEnded?: boolean
  factOrder?: readonly string[]
  factLabels?: Readonly<Record<string, string>>
}

export type EmbeddedModuleCommand =
  | { type: 'stop' }
  | { type: 'mute'; muted: boolean }
  | { type: 'mode'; mode: 'active' | 'company' | 'quiet' | 'review' }
  | { type: 'next' }
  | { type: 'ask'; text: string }
  | { type: 'correct'; text: string }
  | { type: 'open' }

export interface EmbeddedAskResult {
  status: 'answered' | 'no-board' | 'unavailable'
  answer?: string
  reason?: string
  adviser?: string
}

export interface EmbeddedModuleCard {
  id: string
  installationId?: string
  title: string
  summary: string
  installed: boolean
  running: boolean
  status: string
  trust: 'data_only' | 'runs_local_code'
  updateAvailable?: boolean
  starter?: boolean
  repo?: string
  canStartLive: boolean
  canReplay: boolean
}

export interface EmbeddedModulesSnapshot {
  runningTitle: string | null
  runningMode: 'active' | 'company' | 'quiet' | 'review' | null
  modules: EmbeddedModuleCard[]
  notice: string
}

export interface EmbeddedModulesHandle {
  open(): void
  act(command: EmbeddedModuleCommand): Promise<void>
  ask(question: string, timeoutMs?: number): Promise<EmbeddedAskResult>
  summarizeMatch(timeoutMs?: number): Promise<string>
  setLastMatchSummary(summary: string): void
  state(): EmbeddedModuleState | null
  snapshot(): EmbeddedModulesSnapshot
  installStarter(id: string): Promise<EmbeddedModulesSnapshot>
  startModule(installationId: string, replay?: boolean): Promise<EmbeddedModulesSnapshot>
  stopModule(): Promise<EmbeddedModulesSnapshot>
  installFile(): Promise<EmbeddedModulesSnapshot>
  installGithub(repo: string): Promise<EmbeddedModulesSnapshot>
  removeModule(installationId: string): Promise<EmbeddedModulesSnapshot>
  close(): Promise<void>
}

interface StarterManifestEntry {
  id: string
  replaces?: string[]
  title: string
  edition?: string
  repo?: string
  file?: string
  sha256?: string
  connector?: string
  connectorSha256?: string
}

interface StarterMetadata {
  id: string
  replaces?: readonly string[]
  title: string
  summary: string
  repo?: string
  hasLocalFile: boolean
  runsLocalCode: boolean
}

function emptyModulesSnapshot(notice = ''): EmbeddedModulesSnapshot {
  return {
    runningTitle: null,
    runningMode: null,
    modules: [],
    notice,
  }
}

function inspectLocalStarter(
  filePath: string,
  expectedSha256?: string,
): { summary?: string; runsLocalCode: boolean } {
  try {
    const bytes = readModuleFile(filePath)
    if (expectedSha256 && connectorSha256(bytes) !== expectedSha256) {
      return { runsLocalCode: false }
    }
    const parsed = JSON.parse(Buffer.from(bytes).toString('utf8')) as {
      summary?: unknown
      recipe?: { reader?: { inputs?: unknown } }
    }
    const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim()
      : undefined
    const inputs = Array.isArray(parsed.recipe?.reader?.inputs) ? parsed.recipe.reader.inputs : []
    return { summary, runsLocalCode: inputs.includes('connector') }
  } catch {
    return { runsLocalCode: false }
  }
}

function describeModuleStatus(
  item: InstalledModule,
  run: RunView | undefined,
  live: HostView['live'],
): { running: boolean; status: string } {
  if (item.revoked) return { running: false, status: 'Revoked' }
  if (run && run.installationId === item.installationId && run.status !== 'stopped') {
    if (run.status === 'running') return { running: true, status: 'Running' }
    if (run.status === 'review') return { running: true, status: 'Review' }
    if (run.status === 'pending') return { running: false, status: 'Pending approval' }
    if (run.status === 'unconfirmed') return { running: false, status: 'Stop unconfirmed' }
  }
  if (live && live.moduleId === item.qualifiedId) {
    return { running: false, status: 'Setting up' }
  }
  return { running: false, status: 'Installed · Off' }
}

function summarizeModules(
  view: HostView,
  starters: readonly StarterMetadata[],
): EmbeddedModulesSnapshot {
  const installed = view.modules?.installed ?? []
  const run = view.modules?.run
  const activeRun = run && (run.status === 'running' || run.status === 'review') ? run : null
  const runningInstalled = activeRun
    ? installed.find((m) => m.installationId === activeRun.installationId)
    : undefined

  const cards: EmbeddedModuleCard[] = []

  for (const item of installed) {
    const viewStarter = view.starters?.find(
      (s) => s.id === item.qualifiedId || s.replaces?.includes(item.qualifiedId),
    )
    const meta = starters.find(
      (s) => s.id === item.qualifiedId || s.replaces?.includes(item.qualifiedId),
    )
    const { running, status } = describeModuleStatus(item, run, view.live)
    const trust: EmbeddedModuleCard['trust'] =
      item.connector || item.access.inputs.includes('connector') ? 'runs_local_code' : 'data_only'
    const repo = item.originRepo ?? meta?.repo
    cards.push({
      id: item.qualifiedId,
      installationId: item.installationId,
      title: item.title,
      summary: item.summary,
      installed: true,
      running,
      status,
      trust,
      ...(viewStarter?.update ? { updateAvailable: true } : {}),
      ...(viewStarter || meta ? { starter: true } : {}),
      ...(repo ? { repo } : {}),
      canStartLive: !item.revoked && item.access.inputs.some((input) => input !== 'sample'),
      canReplay: !item.revoked,
    })
  }

  for (const starter of view.starters ?? []) {
    const alreadyInstalled = installed.some(
      (item) => item.qualifiedId === starter.id || starter.replaces?.includes(item.qualifiedId),
    )
    if (alreadyInstalled) continue
    const meta = starters.find((s) => s.id === starter.id)
    cards.push({
      id: starter.id,
      title: starter.title,
      summary: meta?.summary ?? (meta?.repo ? `Starter module from ${meta.repo}.` : 'Starter module.'),
      installed: false,
      running: false,
      status: 'Available',
      trust: meta?.runsLocalCode ? 'runs_local_code' : 'data_only',
      starter: true,
      ...(meta?.repo ? { repo: meta.repo } : {}),
      canStartLive: false,
      canReplay: false,
    })
  }

  return {
    runningTitle: activeRun ? (runningInstalled?.title ?? activeRun.source) : null,
    runningMode: activeRun ? activeRun.mode : null,
    modules: cards,
    notice: view.modules?.notice ?? view.notice ?? '',
  }
}

function summarizeRun(view: HostView): EmbeddedModuleState | null {
  const run = view.modules?.run
  if (!run || (run.status !== 'running' && run.status !== 'review')) return null
  const facts: Record<string, string> = {}
  if (run.snapshot?.facts) {
    for (const [k, v] of Object.entries(run.snapshot.facts)) {
      if (v !== null && v !== undefined && String(v).trim()) facts[k] = String(v)
    }
  }
  const rows: Record<string, string[]> = {}
  if (run.snapshot?.rows) {
    for (const [k, list] of Object.entries(run.snapshot.rows)) {
      const items = list.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      if (items.length) rows[k] = items
    }
  }
  const installed = view.modules?.installed.find(m => m.installationId === run.installationId)
  return {
    runId: run.runId,
    revision: view.revision,
    title: installed?.title ?? run.source,
    source: run.source,
    status: run.status,
    mode: run.mode,
    muted: run.muted,
    caption: run.caption ?? '',
    notes: [...(run.notes ?? [])],
    facts,
    rows,
    canNext: run.canChoosePicture === true,
    canAsk: Boolean(run.snapshot),
    canCorrect: Boolean(run.snapshot),
    reason: run.reason,
    busy: Boolean(run.busy),
    adviserLabel: run.adviserLabel,
    hasExternalAdviser: run.externalAdviser === true,
    offline: run.offline === true,
    framesRead: run.framesRead,
    notice: view.modules?.notice,
    roundEnded: run.roundEnded,
    factOrder: run.factOrder,
    factLabels: run.factLabels,
  }
}

export function startEmbeddedModules(
  electron: typeof import('electron'),
  options: {
    distDir: string
    onModuleRun: (state: EmbeddedModuleState | null) => void
    onModulesChange?: (snapshot: EmbeddedModulesSnapshot) => void
    hasDesktopVoice?: () => boolean
    desktopCharacter?: () => DesktopPersona | null
    accountChat?: () => { label: string; chat: AccountChatFn } | null
    sealer?: SecretSealer
  },
): EmbeddedModulesHandle {
  const { app, BrowserWindow, dialog } = electron
  const appDir = join(app.getPath('appData'), 'heysimp-open-companion')
  const profileDir = join(appDir, 'profile')
  mkdirSync(profileDir, { recursive: true, mode: 0o700 })

  const files: Files = {
    async choose(kind) {
      if (kind === 'image' || kind === 'evidence') {
        const opened = await dialog.showOpenDialog({
          title: kind === 'image' ? 'Choose a picture from this PC' : 'Choose a dated reference file',
          properties: ['openFile'],
          filters: kind === 'image'
            ? [{ name: 'PNG or JPEG', extensions: ['png', 'jpg', 'jpeg'] }]
            : [{ name: 'Reference snapshot', extensions: ['json'] }],
        })
        return opened.canceled ? undefined : opened.filePaths[0]
      }
      if (kind === 'project') {
        const result = await dialog.showOpenDialog({
          title: 'Choose a folder for the new project',
          properties: ['openDirectory'],
        })
        return result.canceled ? undefined : result.filePaths[0]
      }
      if (kind === 'module' || kind === 'skill') {
        const isMod = kind === 'module'
        const saved = await dialog.showSaveDialog({
          title: isMod ? 'Export a new module' : 'Export a skill document',
          defaultPath: isMod ? 'activity.heymod' : 'SKILL.md',
          filters: [{ name: isMod ? 'HeySimp module' : 'Markdown', extensions: [isMod ? 'heymod' : 'md'] }],
        })
        return saved.canceled ? undefined : saved.filePath
      }
      const filters = kind === 'setup'
        ? [{ name: 'Modules and character setups', extensions: ['heymod', 'json'] }]
        : [{ name: 'JSON documents', extensions: ['json'] }]
      if (kind === 'export' || kind === 'share') {
        const saved = await dialog.showSaveDialog({
          title: kind === 'share' ? 'Save a shareable setup' : 'Save a new private backup',
          defaultPath: kind === 'share' ? 'character.setup.json' : 'companion-backup.json',
          filters,
        })
        return saved.canceled ? undefined : saved.filePath
      }
      const opened = await dialog.showOpenDialog({
        title: kind === 'setup' ? 'Review a setup or module' : 'Choose a file',
        properties: ['openFile'],
        filters,
      })
      return opened.canceled ? undefined : opened.filePaths[0]
    },
    async confirmAssets(message) {
      const { response } = await dialog.showMessageBox({
        title: 'Review offline assets',
        message,
        buttons: ['Cancel', 'Copy files'],
        defaultId: 0,
        cancelId: 0,
      })
      return response === 1
    },
  }

  let win: BrowserWindow | null = null
  let listening = false
  let closing = false
  let latest: EmbeddedModuleState | null = null
  let shell: ReturnType<typeof createLifecycle> | null = null
  let activityCtrl: { askDirect(question: string, opts?: { silent?: boolean; timeoutMs?: number }): Promise<DirectAskResult> } | null = null
  let lastMatchSummary: { text: string; installationId: string; offline: boolean; destination: string } | null = null
  let lastRunScope: { installationId: string; offline: boolean; destination: string } | null = null
  let unsubscribe: (() => void) | null = null
  let overlayAskRunId: string | null = null
  let starterMeta: StarterMetadata[] = []
  let lastModulesKey = ''

  type IpcListener = (event: IpcMainEvent, ...args: unknown[]) => void
  const blurListeners = new Set<() => void>()
  const closedOnceListeners = new Set<() => void>()
  const ipcListeners = new Map<string, Set<IpcListener>>()

  // Dynamic window facade so `shell` can boot and run headless (e.g. from Settings -> Modules)
  // without forcing the 1120x820 BrowserWindow to open first, while seamlessly binding to the
  // real BrowserWindow whenever interactive setup, window picking, or playback opens it.
  const windowBridge = {
    isDestroyed: () => closing || (win !== null && win.isDestroyed()),
    isFocused: () => Boolean(win && !win.isDestroyed() && win.isFocused()),
    focus: () => {
      if (win && !win.isDestroyed()) win.focus()
    },
    on: (event: string, listener: () => void) => {
      if (event === 'blur') blurListeners.add(listener)
    },
    once: (event: string, listener: () => void) => {
      if (event === 'closed') {
        closedOnceListeners.add(listener)
        if (win && !win.isDestroyed()) win.once('closed', listener)
      }
    },
    off: (event: string, listener: () => void) => {
      if (event === 'blur') blurListeners.delete(listener)
      if (event === 'closed') {
        closedOnceListeners.delete(listener)
        if (win && !win.isDestroyed()) win.off('closed', listener)
      }
    },
    webContents: {
      isDestroyed: () => !win || win.isDestroyed() || win.webContents.isDestroyed(),
      get mainFrame() {
        return win && !win.isDestroyed() && !win.webContents.isDestroyed() ? win.webContents.mainFrame : null
      },
      send: (channel: string, ...args: unknown[]) => {
        if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send(channel, ...args)
        }
      },
      ipc: {
        on: (channel: string, listener: IpcListener) => {
          let set = ipcListeners.get(channel)
          if (!set) {
            set = new Set()
            ipcListeners.set(channel, set)
          }
          set.add(listener)
          if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
            win.webContents.ipc.on(channel, listener)
          }
        },
        off: (channel: string, listener: IpcListener) => {
          ipcListeners.get(channel)?.delete(listener)
          if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
            win.webContents.ipc.off(channel, listener)
          }
        },
      },
    },
  } as unknown as BrowserWindow

  const WrappedBrowserWindow = new Proxy(BrowserWindow, {
    construct(Target, args: unknown[]) {
      const opts = (args[0] && typeof args[0] === 'object' ? args[0] : undefined) as
        | BrowserWindowConstructorOptions
        | undefined
      if (opts && opts.parent === windowBridge) {
        const realParent = win && !win.isDestroyed() ? win : undefined
        if (realParent) {
          return new Target({ ...opts, parent: realParent })
        }
        const { parent: _unused, ...withoutParent } = opts
        return new Target({ ...withoutParent, modal: false })
      }
      return new Target(opts)
    },
  })

  const equipmentElectron = new Proxy({} as typeof import('electron'), {
    get(_target, prop) {
      if (prop === 'BrowserWindow') return WrappedBrowserWindow
      return Reflect.get(electron, prop, electron)
    },
    has(_target, prop) {
      return prop in electron
    },
  })

  function closeStuckAskPanel(runId: string): void {
    if (!shell) return
    const current = shell.view()
    const activeRun = current.modules?.run
    if (!activeRun || activeRun.runId !== runId || activeRun.panel !== 'ask') return
    void Promise.resolve(shell.dispatch({
      id: randomUUID(),
      revision: current.revision,
      type: 'module',
      action: { type: 'closePanel', runId },
    })).catch(() => undefined)
  }

  const waiters = new Set<(view: HostView) => void>()

  function notifyWaiters(view: HostView): void {
    for (const listener of [...waiters]) listener(view)
  }

  function ensureShell(): ReturnType<typeof createLifecycle> {
    if (shell) return shell
    const startersManifest = join(options.distDir, 'starters.json')
    let starterList: StarterManifestEntry[] = []
    if (existsSync(startersManifest)) {
      try {
        const parsed = JSON.parse(readFileSync(startersManifest, 'utf8')) as unknown
        if (Array.isArray(parsed)) starterList = parsed as StarterManifestEntry[]
      } catch {
        starterList = []
      }
    }
    const eligibleStarters = starterList.filter((item) =>
      Boolean((item.file && existsSync(join(options.distDir, item.file))) || item.repo),
    )
    starterMeta = eligibleStarters.map((item) => {
      const localFile = item.file && existsSync(join(options.distDir, item.file))
        ? join(options.distDir, item.file)
        : undefined
      const inspected = localFile ? inspectLocalStarter(localFile, item.sha256) : { runsLocalCode: false }
      return {
        id: item.id,
        ...(item.replaces?.length ? { replaces: item.replaces } : {}),
        title: item.title,
        summary: inspected.summary ?? (item.repo ? `Starter module from ${item.repo}.` : 'Starter module.'),
        ...(item.repo ? { repo: item.repo } : {}),
        hasLocalFile: Boolean(localFile),
        runsLocalCode: Boolean(item.connector) || inspected.runsLocalCode,
      }
    })
    const open = createHost({
      equipment: { electron: equipmentElectron, distDir: options.distDir },
      hasDesktopVoice: options.hasDesktopVoice,
      desktopCharacter: options.desktopCharacter,
      accountChat: options.accountChat,
      sealer: options.sealer,
      lastMatchSummary: (scope) => {
        if (!lastMatchSummary?.text) return undefined
        if (lastMatchSummary.offline && !scope?.offline) return undefined
        if (scope && (lastMatchSummary.installationId !== scope.installationId || lastMatchSummary.destination !== scope.destination)) {
          return undefined
        }
        return `Previous session summary: ${lastMatchSummary.text}`
      },
      onActivity: (ctrl) => { activityCtrl = ctrl },
      starters: eligibleStarters.map((item) => {
        const localFile = item.file && existsSync(join(options.distDir, item.file)) ? join(options.distDir, item.file) : undefined
        return {
          id: item.id,
          ...(item.replaces?.length ? { replaces: item.replaces } : {}),
          title: item.title,
          ...(item.edition ? { edition: item.edition } : {}),
          ...(item.repo ? { repo: item.repo } : {}),
          ...(localFile
            ? {
                read: () => {
                  const bytes = readModuleFile(localFile)
                  if (item.sha256 && connectorSha256(bytes) !== item.sha256) {
                    throw Error(`Bundled starter ${item.id} failed its content hash check.`)
                  }
                  return bytes
                },
              }
            : {}),
          ...(localFile && item.connector && existsSync(join(options.distDir, item.connector))
            ? {
                readConnector: () => {
                  const full = join(options.distDir, item.connector!)
                  const bytes = readFileSync(full)
                  const actualSha = connectorSha256(bytes)
                  if (item.connectorSha256 && actualSha !== item.connectorSha256) {
                    throw Error(`Bundled connector for ${item.id} failed its content hash check.`)
                  }
                  return {
                    bytes,
                    name: item.connector!,
                    sha256: actualSha,
                    source: item.repo || item.connector!,
                  }
                },
              }
            : {}),
        }
      }),
      files,
    })
    const createdShell = createLifecycle({
      profileDir,
      open(context) {
        mkdirSync(profileDir, { recursive: true, mode: 0o700 })
        return open(context)
      },
    }, windowBridge)
    shell = createdShell
    unsubscribe = createdShell.subscribe((view) => {
      latest = summarizeRun(view)
      const activeRun = view.modules?.run
      if (latest && activeRun) {
        const factsDest = activeRun.routes?.find(r => r.operation === 'facts')?.destination.id ?? (latest.offline ? 'local' : '')
        const nextScope = {
          installationId: activeRun.installationId,
          offline: latest.offline === true,
          destination: factsDest,
        }
        if (lastMatchSummary && (
          lastMatchSummary.installationId !== nextScope.installationId
          || lastMatchSummary.destination !== nextScope.destination
          || (lastMatchSummary.offline && !nextScope.offline)
        )) {
          lastMatchSummary = null
        }
        lastRunScope = nextScope
      } else {
        lastMatchSummary = null
        lastRunScope = null
      }
      notifyWaiters(view)
      options.onModuleRun(latest)
      if (options.onModulesChange) {
        const modulesSnapshot = summarizeModules(view, starterMeta)
        const modulesKey = JSON.stringify(modulesSnapshot)
        if (modulesKey !== lastModulesKey) {
          lastModulesKey = modulesKey
          options.onModulesChange(modulesSnapshot)
        }
      }
      if (listening && win && !win.isDestroyed()) {
        win.webContents.send(channels.view, view)
      }
      // If an overlay-initiated question expired while the Modules window is hidden,
      // close the invisible ask panel so live board reactions resume instead of stalling.
      if (overlayAskRunId) {
        const activeRun = view.modules?.run
        if (!activeRun || activeRun.runId !== overlayAskRunId || !activeRun.panel) {
          overlayAskRunId = null
        } else if (
          activeRun.panel === 'ask'
          && !activeRun.busy
          && activeRun.reason
          && /unavailable|expired/i.test(activeRun.reason)
          && (!win || win.isDestroyed() || !win.isVisible())
        ) {
          const stuckRunId = overlayAskRunId
          overlayAskRunId = null
          queueMicrotask(() => closeStuckAskPanel(stuckRunId))
        }
      }
    })
    const initial = createdShell.view()
    if (initial.screen !== 'library' && !initial.modules?.run && initial.history !== 'unavailable') {
      void Promise.resolve(createdShell.dispatch({
        id: randomUUID(),
        revision: initial.revision,
        type: 'navigate',
        screen: 'library',
      })).catch(() => undefined)
    }
    return createdShell
  }

  function ensureWindow(): BrowserWindow {
    if (win && !win.isDestroyed()) return win
    ensureShell()
    const created = new BrowserWindow({
      width: 1120,
      height: 820,
      minWidth: 360,
      minHeight: 520,
      title: 'HeySimp · Modules',
      autoHideMenuBar: true,
      backgroundColor: '#faf8f2',
      show: false,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: false,
        preload: join(options.distDir, 'preload.cjs'),
        partition: 'open-companion',
      },
    })
    const contents = created.webContents
    const { ipc, session } = contents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    session.setPermissionRequestHandler((_c, _p, done) => done(false))
    session.setPermissionCheckHandler(() => false)
    session.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_request, done) => done({ cancel: true }),
    )

    const onBlur = () => {
      for (const listener of [...blurListeners]) listener()
    }
    created.on('blur', onBlur)
    for (const listener of closedOnceListeners) created.once('closed', listener)
    for (const [channel, set] of ipcListeners) {
      for (const listener of set) ipc.on(channel, listener)
    }

    const ready = (event: IpcMainEvent) => {
      if (event.senderFrame !== contents.mainFrame || !shell) return
      listening = true
      contents.send(channels.view, shell.view())
    }
    const action = (event: IpcMainEvent, value: unknown) => {
      if (event.senderFrame !== contents.mainFrame || !isHostAction(value) || !shell) return
      const fail = () => {
        if (!contents.isDestroyed() && shell) {
          contents.send(channels.view, {
            ...shell.view(),
            notice: 'The action failed. Check your local history before retrying.',
          })
        }
      }
      try {
        const pending = shell.dispatch(value)
        if (pending) void pending.catch(fail)
      } catch {
        fail()
      }
    }
    ipc.on(channels.ready, ready)
    ipc.on(channels.action, action)

    // Closing the Modules window hides it while an activity is running on the overlay,
    // so the user can play with just the overlay HUD and reopen the hub anytime.
    created.on('close', (event) => {
      if (closing) return
      event.preventDefault()
      created.hide()
    })
    created.once('closed', () => {
      created.off('blur', onBlur)
      for (const [channel, set] of ipcListeners) {
        for (const listener of set) ipc.off(channel, listener)
      }
      closedOnceListeners.clear()
      ipc.off(channels.ready, ready)
      ipc.off(channels.action, action)
      listening = false
      if (win === created) win = null
    })
    win = created
    void created.loadFile(join(options.distDir, 'index.html'), { query: { embedded: '1' } }).then(() => {
      if (closing || created.isDestroyed()) return
      created.show()
      created.focus()
      if (shell) {
        const current = shell.view()
        if (current.screen !== 'library' && !current.modules?.run && current.history !== 'unavailable') {
          void Promise.resolve(shell.dispatch({
            id: randomUUID(),
            revision: current.revision,
            type: 'navigate',
            screen: 'library',
          })).catch(() => undefined)
        }
      }
    }).catch(() => undefined)
    return created
  }

  function showWindow(): void {
    if (closing) return
    const target = ensureWindow()
    if (target.isMinimized()) target.restore()
    if (!target.isVisible()) target.show()
    target.focus()
  }

  async function dispatchHost(
    activeShell: ReturnType<typeof createLifecycle>,
    intent: Intent,
  ): Promise<HostView> {
    const current = activeShell.view()
    if (closing) return current
    await activeShell.dispatch({
      ...intent,
      id: randomUUID(),
      revision: current.revision,
    })
    return activeShell.view()
  }

  async function ensureLibraryScreen(
    activeShell: ReturnType<typeof createLifecycle>,
  ): Promise<HostView> {
    const current = activeShell.view()
    if (current.screen === 'library' || current.history === 'unavailable') return current
    return dispatchHost(activeShell, { type: 'navigate', screen: 'library' })
  }

  async function cancelPendingReview(
    activeShell: ReturnType<typeof createLifecycle>,
  ): Promise<HostView> {
    const current = activeShell.view()
    const review = current.modules?.review
    if (!review) return current
    return dispatchHost(activeShell, {
      type: 'module',
      action: { type: 'cancel', reviewId: review.reviewId },
    })
  }

  async function clearPendingSetup(
    activeShell: ReturnType<typeof createLifecycle>,
  ): Promise<HostView> {
    let current = await cancelPendingReview(activeShell)
    if (current.live) {
      current = await dispatchHost(activeShell, { type: 'live', action: { type: 'dismiss' } })
    }
    if (current.modules?.run?.status === 'pending') {
      current = await dispatchHost(activeShell, {
        type: 'module',
        action: { type: 'decline', runId: current.modules.run.runId },
      })
    }
    return current
  }

  function snapshot(): EmbeddedModulesSnapshot {
    if (closing) return emptyModulesSnapshot()
    const activeShell = ensureShell()
    return summarizeModules(activeShell.view(), starterMeta)
  }

  async function installStarter(id: string): Promise<EmbeddedModulesSnapshot> {
    if (closing) return emptyModulesSnapshot()
    const cleanId = typeof id === 'string' ? id.trim() : ''
    const activeShell = ensureShell()
    if (!cleanId) return summarizeModules(activeShell.view(), starterMeta)
    await ensureLibraryScreen(activeShell)
    await cancelPendingReview(activeShell)
    const starter = starterMeta.find((s) => s.id === cleanId || s.replaces?.includes(cleanId))
    if (!starter) return summarizeModules(activeShell.view(), starterMeta)

    const afterStarter = await dispatchHost(activeShell, {
      type: 'starter',
      starterId: starter.id,
    })
    if (closing) return emptyModulesSnapshot()
    const review = afterStarter.modules?.review
    if (review) {
      if (!review.connector && starter.hasLocalFile) {
        const afterConfirm = await dispatchHost(activeShell, {
          type: 'module',
          action: { type: 'install', reviewId: review.reviewId },
        })
        return closing ? emptyModulesSnapshot() : summarizeModules(afterConfirm, starterMeta)
      }
      showWindow()
    }
    return summarizeModules(afterStarter, starterMeta)
  }

  async function startModule(installationId: string, replay = false): Promise<EmbeddedModulesSnapshot> {
    if (closing) return emptyModulesSnapshot()
    const cleanId = typeof installationId === 'string' ? installationId.trim() : ''
    const activeShell = ensureShell()
    if (!cleanId) return summarizeModules(activeShell.view(), starterMeta)
    await ensureLibraryScreen(activeShell)
    const before = await clearPendingSetup(activeShell)
    if (closing) return emptyModulesSnapshot()
    const installed = before.modules?.installed.find((item) => item.installationId === cleanId)
    if (!installed) return summarizeModules(before, starterMeta)

    if (replay) {
      const afterPropose = await dispatchHost(activeShell, {
        type: 'module',
        action: { type: 'replay', installationId: cleanId },
      })
      if (closing) return emptyModulesSnapshot()
      const pendingRun = afterPropose.modules?.run
      if (
        pendingRun
        && pendingRun.status === 'pending'
        && pendingRun.installationId === cleanId
        && pendingRun.input === 'sample'
        && (!pendingRun.routes || pendingRun.routes.length === 0)
      ) {
        const afterAllow = await dispatchHost(activeShell, {
          type: 'module',
          action: {
            type: 'allow',
            runId: pendingRun.runId,
            goal: '',
            mode: 'company',
          },
        })
        return closing ? emptyModulesSnapshot() : summarizeModules(afterAllow, starterMeta)
      }
      return summarizeModules(afterPropose, starterMeta)
    }

    const afterStart = await dispatchHost(activeShell, {
      type: 'module',
      action: { type: 'start', installationId: cleanId },
    })
    if (closing) return emptyModulesSnapshot()
    const needsInteractiveUi = Boolean(
      afterStart.live
      || afterStart.modules?.review
      || afterStart.modules?.run?.status === 'pending',
    )
    if (needsInteractiveUi) showWindow()
    return summarizeModules(afterStart, starterMeta)
  }

  async function stopModule(): Promise<EmbeddedModulesSnapshot> {
    if (closing) return emptyModulesSnapshot()
    const activeShell = ensureShell()
    let current = activeShell.view()
    if (current.live) {
      await ensureLibraryScreen(activeShell)
      current = await dispatchHost(activeShell, { type: 'live', action: { type: 'dismiss' } })
    }
    if (closing) return emptyModulesSnapshot()
    const run = current.modules?.run
    if (run) {
      if (run.status === 'pending') {
        current = await dispatchHost(activeShell, {
          type: 'module',
          action: { type: 'decline', runId: run.runId },
        })
      } else if (run.status === 'running' || run.status === 'review') {
        current = await dispatchHost(activeShell, {
          type: 'module',
          action: { type: 'stop', runId: run.runId },
        })
      } else if (run.status === 'unconfirmed') {
        current = await dispatchHost(activeShell, {
          type: 'module',
          action: { type: 'dismissStop', runId: run.runId },
        })
      }
    }
    return closing ? emptyModulesSnapshot() : summarizeModules(current, starterMeta)
  }

  async function installFile(): Promise<EmbeddedModulesSnapshot> {
    if (closing) return emptyModulesSnapshot()
    const activeShell = ensureShell()
    await ensureLibraryScreen(activeShell)
    await cancelPendingReview(activeShell)
    const afterImport = await dispatchHost(activeShell, {
      type: 'module',
      action: { type: 'import' },
    })
    if (closing) return emptyModulesSnapshot()
    if (afterImport.modules?.review) showWindow()
    return summarizeModules(afterImport, starterMeta)
  }

  async function installGithub(repo: string): Promise<EmbeddedModulesSnapshot> {
    if (closing) return emptyModulesSnapshot()
    const cleanRepo = typeof repo === 'string' ? repo.trim().slice(0, 240) : ''
    const activeShell = ensureShell()
    if (!cleanRepo || cleanRepo.includes('\0')) return summarizeModules(activeShell.view(), starterMeta)
    await ensureLibraryScreen(activeShell)
    await cancelPendingReview(activeShell)
    const afterFetch = await dispatchHost(activeShell, {
      type: 'module',
      action: { type: 'installGithub', repo: cleanRepo },
    })
    if (closing) return emptyModulesSnapshot()
    if (afterFetch.modules?.review) showWindow()
    return summarizeModules(afterFetch, starterMeta)
  }

  async function removeModule(installationId: string): Promise<EmbeddedModulesSnapshot> {
    if (closing) return emptyModulesSnapshot()
    const cleanId = typeof installationId === 'string' ? installationId.trim() : ''
    const activeShell = ensureShell()
    if (!cleanId) return summarizeModules(activeShell.view(), starterMeta)
    await ensureLibraryScreen(activeShell)
    const before = await cancelPendingReview(activeShell)
    if (closing) return emptyModulesSnapshot()
    if (!before.modules?.installed.some((item) => item.installationId === cleanId)) {
      return summarizeModules(before, starterMeta)
    }
    const afterReview = await dispatchHost(activeShell, {
      type: 'module',
      action: { type: 'remove', installationId: cleanId },
    })
    if (closing) return emptyModulesSnapshot()
    const review = afterReview.modules?.review
    if (review && review.operation === 'remove' && review.installationId === cleanId) {
      const afterConfirm = await dispatchHost(activeShell, {
        type: 'module',
        action: { type: 'install', reviewId: review.reviewId },
      })
      return closing ? emptyModulesSnapshot() : summarizeModules(afterConfirm, starterMeta)
    }
    return summarizeModules(afterReview, starterMeta)
  }

  async function act(command: EmbeddedModuleCommand): Promise<void> {
    if (command.type === 'open') {
      showWindow()
      return
    }
    if (!shell) return
    const view = shell.view()
    const run = view.modules?.run
    if (!run) return
    let mod: ModuleAction
    switch (command.type) {
      case 'stop':
        mod = { type: 'stop', runId: run.runId }
        break
      case 'mute':
        mod = { type: 'mute', runId: run.runId, muted: command.muted }
        break
      case 'mode':
        mod = { type: 'mode', runId: run.runId, mode: command.mode }
        break
      case 'next':
        mod = { type: 'next', runId: run.runId }
        break
      case 'ask': {
        if (!run.snapshot) return
        // module.ts requires the ask panel to be open (pinning the snapshot) before dispatching 'ask'.
        await shell.dispatch({
          id: randomUUID(),
          revision: view.revision,
          type: 'module',
          action: { type: 'askOpen', runId: run.runId },
        })
        const nextView = shell.view()
        const pinned = nextView.modules?.run?.pinned
        if (!pinned || nextView.modules?.run?.runId !== run.runId) return
        overlayAskRunId = run.runId
        await shell.dispatch({
          id: randomUUID(),
          revision: nextView.revision,
          type: 'module',
          action: {
            type: 'ask',
            runId: run.runId,
            snapshotId: pinned.snapshotId,
            revision: pinned.revision,
            question: command.text,
          },
        })
        return
      }
      case 'correct':
        showWindow()
        mod = { type: 'correctOpen', runId: run.runId }
        break
    }
    const hostAction: HostAction = {
      id: randomUUID(),
      revision: view.revision,
      type: 'module',
      action: mod,
    }
    await shell.dispatch(hostAction)
  }

  async function ask(question: string, timeoutMs = 28_000): Promise<EmbeddedAskResult> {
    const clean = question.trim().slice(0, 1000)
    if (!shell || !clean) return { status: 'unavailable', reason: 'No active module.' }
    const initial = shell.view()
    const run = initial.modules?.run
    if (!run || (run.status !== 'running' && run.status !== 'review')) {
      return { status: 'unavailable', reason: 'No active module.' }
    }
    const adviser = run.adviserLabel
    if (activityCtrl) {
      const result = await activityCtrl.askDirect(clean, { timeoutMs })
      return { ...result, adviser }
    }
    if (!run.snapshot) {
      return {
        status: 'no-board',
        adviser,
        reason: initial.modules?.notice || run.reason || 'Waiting for a live activity reading.',
      }
    }
    return { status: 'unavailable', adviser, reason: 'Module adviser controller unavailable.' }
  }

  async function summarizeMatch(timeoutMs = 12_000): Promise<string> {
    if (!shell || !latest || !latest.hasExternalAdviser || !activityCtrl) return ''
    const title = latest.title.trim() || 'activity'
    const prompt = `Summarize the ${title} session that just happened in 2-3 concise sentences for long-term memory: outcome or standing, key state or items, and notable moments. Plain prose, no markdown or bullet points.`
    try {
      const res = await activityCtrl.askDirect(prompt, { silent: true, timeoutMs })
      if (res.status === 'answered' && res.answer?.trim()) {
        return res.answer.replace(/\s+/g, ' ').trim().slice(0, 500)
      }
    } catch { /* fall through to deterministic summary */ }
    return ''
  }

  function setLastMatchSummary(summary: string): void {
    const clean = summary.replace(/\s+/g, ' ').trim().slice(0, 320)
    if (!clean || !lastRunScope || lastRunScope.offline) {
      lastMatchSummary = null
      return
    }
    lastMatchSummary = { text: clean, ...lastRunScope }
  }

  async function close(): Promise<void> {
    if (closing) return
    closing = true
    waiters.clear()
    blurListeners.clear()
    closedOnceListeners.clear()
    ipcListeners.clear()
    lastModulesKey = ''
    unsubscribe?.()
    unsubscribe = null
    activityCtrl = null
    latest = null
    options.onModuleRun(null)
    if (shell) {
      await shell.close().catch(() => undefined)
      shell = null
    }
    if (win && !win.isDestroyed()) win.destroy()
    win = null
  }

  return {
    open: showWindow,
    act,
    ask,
    summarizeMatch,
    setLastMatchSummary,
    state: () => latest,
    snapshot,
    installStarter,
    startModule,
    stopModule,
    installFile,
    installGithub,
    removeModule,
    close,
  }
}
