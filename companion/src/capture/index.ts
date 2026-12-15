import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { BrowserWindow, DesktopCapturerSource, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import type { ReaderTarget } from '../contracts/modules.ts'
import { captureFrames, type CaptureOptions, type CaptureStats } from './frames.ts'

export { captureFrames, type CaptureOptions, type CaptureStats }

type Desktop = Pick<typeof import('electron'), 'BrowserWindow' | 'desktopCapturer' | 'nativeImage'>
interface PickerOptions {
  owner: BrowserWindow
  distDir: string
  signal: AbortSignal
  target?: ReaderTarget
  preferredWindow?: string
}
export interface WindowSelection {
  readonly sourceId: string
  readonly label: string
  onLost(listener: (reason: string) => void): () => void
  start(options: CaptureOptions): void
  stop(): void
  stats(): CaptureStats
}

/** Case-insensitive match of open window labels against a module's declared target window patterns. */
export function matchTargetWindows(labels: readonly string[], patterns?: readonly string[]): string[] {
  if (!patterns?.length) return []
  const needles = patterns.map(p => p.trim().toLowerCase()).filter(Boolean)
  if (!needles.length) return []
  const matched: string[] = []
  const seen = new Set<string>()
  for (const label of labels) {
    const clean = label.trim()
    if (!clean || seen.has(clean)) continue
    const lower = clean.toLowerCase()
    if (needles.some(needle => lower.includes(needle))) {
      seen.add(clean)
      matched.push(clean)
    }
  }
  return matched
}

/** List eligible open window titles (excluding HeySimp's own windows) without opening a picker. */
export async function listWindowTitles(electron: Desktop): Promise<string[]> {
  if (!captureSupport().available) return []
  try {
    const sources = await electron.desktopCapturer.getSources({
      types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false,
    })
    const own = electron.BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).map(w => w.getMediaSourceId())
    return sources
      .filter(item => eligible(item.id, own))
      .map(item => item.name.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 140))
      .filter(Boolean)
  } catch {
    return []
  }
}

export function captureSupport(platform: string = process.platform, display = process.env.DISPLAY,
  wayland = process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland') {
  // Availability here only offers the picker. The preview checks the exact
  // window and refuses a display, unknown surface or audio track before use.
  if (platform === 'win32') return {
    available: true,
    reason: 'Experimental Windows preview. Check the selected window first. If it cannot be verified, use a picture.',
  }
  const available = platform === 'linux' && !!display && !wayland
  return { available, reason: available ? 'Experimental X11 window preview. Video only.'
    : 'This desktop cannot verify a window-only source. Use a screenshot or replay instead.' }
}

function nativeId(id: string) { return /^window:([1-9]\d*):[01]$/.exec(id)?.[1] }

export function eligible(id: string, own: readonly string[]) {
  const number = nativeId(id)
  return !!number && id.endsWith(':0') && !own.some(item => nativeId(item) === number)
}

/** A selection is a single-use live track, never a title to search for again. */
export function pickWindow(electron: Desktop, { owner, distDir, signal, target, preferredWindow }: PickerOptions) {
  if (!captureSupport().available || signal.aborted || owner.isDestroyed()) return Promise.resolve(undefined)
  const pickerTitle = target ? 'Select your ' + target.name + ' window' : 'Select a window'
  const picker = new electron.BrowserWindow({
    parent: owner, modal: true, width: 570, height: 600, minWidth: 420, minHeight: 410,
    title: pickerTitle, autoHideMenuBar: true, show: false, backgroundColor: '#faf8f2',
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, backgroundThrottling: false,
      partition: 'open-companion-window-' + randomUUID(), preload: join(distDir, 'capture-preload.cjs'),
    },
  })
  const contents = picker.webContents
  const { ipc, session } = contents
  const sourceId = randomUUID()
  const lost = new Set<(reason: string) => void>()
  const unavailable = 'The selected window is unavailable. Choose it again or review a screenshot.'
  let frames: ReturnType<typeof captureFrames> | undefined
  let watcher: ReturnType<typeof setInterval> | undefined
  let checking = false
  let claimed = false
  let selected = false
  let closed = false
  let selectedId: string | undefined
  let choices: DesktopCapturerSource[] = []
  const own = () => electron.BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).map(w => w.getMediaSourceId())
  async function windows() {
    const sources = await electron.desktopCapturer.getSources({
      types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false,
    })
    const blocked = own()
    return sources.filter(item => eligible(item.id, blocked))
  }
  const current = (e: IpcMainEvent | IpcMainInvokeEvent) =>
    !closed && e.sender === contents && e.senderFrame === contents.mainFrame

  return new Promise<WindowSelection | undefined>(resolve => {
    function stop() {
      if (closed) return
      closed = true
      frames?.stop()
      signal.removeEventListener('abort', stop)
      owner.off('closed', stop)
      clearInterval(watcher)
      session.setDisplayMediaRequestHandler(null)
      choices = []
      lost.clear()
      if (!picker.isDestroyed()) {
        if (!contents.isDestroyed()) contents.send('capture:stop')
        picker.destroy()
      }
      resolve(undefined)
    }
    function fail(reason: string) {
      if (closed) return
      const notify = [...lost]
      stop()
      for (const listener of notify) listener(reason)
    }
    function unavailableSource() { fail(unavailable) }
    let consecutiveMisses = 0
    async function checkIdentity() {
      if (closed || checking) return
      if (frames && !frames.permitted()) return
      checking = true
      try {
        const items = await windows()
        if (items.some(item => item.id === selectedId)) {
          consecutiveMisses = 0
        } else if (++consecutiveMisses >= 5) {
          unavailableSource()
        }
      } catch {
        if (++consecutiveMisses >= 5) unavailableSource()
      } finally {
        checking = false
      }
    }
    const onLost = (listener: (reason: string) => void) => {
      if (closed) listener(unavailable)
      else lost.add(listener)
      return () => { lost.delete(listener) }
    }
    function start(options: CaptureOptions) {
      if (!selected || frames || closed) return options.lost(unavailable)
      lost.clear()
      onLost(options.lost)
      frames = captureFrames(sourceId, { ...options, lost: fail })
      if (frames.permitted()) contents.send('capture:start', !!options.animatedBoard)
    }

    signal.addEventListener('abort', stop, { once: true })
    owner.once('closed', stop)
    picker.once('closed', unavailableSource)
    picker.once('unresponsive', unavailableSource)
    contents.once('render-process-gone', unavailableSource)
    contents.once('preload-error', unavailableSource)
    contents.on('will-navigate', event => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    session.setPermissionCheckHandler(() => false)
    // Electron 43 on X11 asks for "media" with an empty device list before its display handler.
    // Real microphone/camera requests contain device types and are always denied.
    session.setPermissionRequestHandler((web, permission, done, details) => {
      const display = permission === 'display-capture' || (permission === 'media' && 'mediaTypes' in details
        && details.mediaTypes?.length === 0)
      done(display && web === contents && details.isMainFrame && !!selectedId && !claimed && !selected && !closed)
    })
    session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, done) => done({ cancel: true }))
    session.setDisplayMediaRequestHandler((request, done) => {
      const source = choices.find(item => item.id === selectedId)
      if (closed || claimed || !source || request.frame !== contents.mainFrame || !request.userGesture
        || request.audioRequested || !request.videoRequested || !eligible(source.id, own())) return done({})
      claimed = true
      done({ video: source })
    }, { useSystemPicker: false })
    ipc.handle('capture:choose', async (event, index: unknown) => {
      if (!current(event) || claimed || selectedId || typeof index !== 'number' || !Number.isInteger(index)) return false
      const candidate = choices[index]
      if (!candidate) return false
      selectedId = candidate.id
      try {
        choices = (await windows()).filter(item => item.id === selectedId && item.name === candidate.name)
        return !closed && choices.length === 1
      } catch { return false }
    })
    ipc.on('capture:selected', event => {
      if (!current(event) || !claimed || selected || !selectedId || choices.length !== 1) return
      selected = true
      const label = choices[0].name.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 100) || 'Selected window'
      choices = []
      picker.hide()
      owner.focus()
      watcher = setInterval(() => { void checkIdentity() }, 1500)
      resolve({
        label, sourceId, stop, start, onLost,
        stats: () => frames?.stats() ?? { active: 0, pending: 0, peak: 0, reads: 0, dropped: 0 },
      })
    })
    ipc.on('capture:cancel', event => { if (current(event)) stop() })
    ipc.on('capture:lost', event => { if (current(event)) unavailableSource() })
    ipc.on('capture:blank', event => { if (current(event)) frames?.pause() })
    ipc.on('capture:raw', (event, payload: unknown) => {
      if (!current(event) || !frames || !payload || typeof payload !== 'object') return
      const { width, height, bgra } = payload as { width?: unknown; height?: unknown; bgra?: unknown }
      if (typeof width !== 'number' || typeof height !== 'number' || !(bgra instanceof Uint8Array)) return
      try {
        if (!frames.permitted()) return
        if (width < 1 || height < 1 || width * height > 3840 * 2160 || bgra.byteLength !== width * height * 4) {
          return unavailableSource()
        }
        const data = Buffer.from(bgra.buffer, bgra.byteOffset, bgra.byteLength)
        frames.accept(electron.nativeImage.createFromBitmap(data, { width, height }))
      } catch { unavailableSource() }
      finally { bgra.fill(0) }
    })
    ipc.on('capture:frame', (event, bytes: unknown) => {
      if (!current(event) || !frames || !(bytes instanceof Uint8Array)) return
      try {
        if (!frames.permitted()) return
        const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        if (data.length < 24 || data.length > 16 * 1024 * 1024 || data.readUInt32BE(0) !== 0x89504e47
          || data.readUInt32BE(16) * data.readUInt32BE(20) > 3840 * 2160) return unavailableSource()
        frames.accept(electron.nativeImage.createFromBuffer(data))
      } catch { unavailableSource() }
      finally { bytes.fill(0) }
    })
    async function launch() {
      await picker.loadFile(join(distDir, 'capture.html'))
      if (closed) return
      const listed = (await windows()).slice(0, 150)
      if (closed) return
      const patterns = target?.windows?.map(p => p.trim().toLowerCase()).filter(Boolean) ?? []
      const pref = preferredWindow?.trim().toLowerCase()
      const rank = (name: string) => {
        const lower = name.trim().toLowerCase()
        if (pref && lower === pref) return 0
        if (patterns.some(p => lower.includes(p))) return 1
        return 2
      }
      choices = listed.slice().sort((a, b) => rank(a.name) - rank(b.name))
      contents.send('capture:list', {
        labels: choices.map(item => item.name.trim().slice(0, 140) || 'Untitled window'),
        targetName: target?.name,
        hint: target?.hint,
      })
      picker.show()
    }
    void launch().catch(unavailableSource)
  })
}
