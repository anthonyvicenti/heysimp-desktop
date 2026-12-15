import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow, IpcMainEvent, MenuItemConstructorOptions, Point, Rectangle, Tray } from 'electron'
import type { HostAction, ModuleAction, OverlayView } from '../contracts/index.ts'
import { overlayChannels as channels } from './bridge.ts'
import { inputMask } from './input.ts'
import { drag, hits, hotAreas, position } from './geometry.ts'
import { active, canDispatch, project, shouldStop } from './policy.ts'

type Desktop = Pick<typeof import('electron'), 'BrowserWindow' | 'screen' | 'Menu' | 'Tray' | 'nativeImage' | 'globalShortcut'>
interface Options {
  distDir: string
  profileDir: string
  chat: BrowserWindow
  dispatch(action: HostAction): void | Promise<void>
  quit(): void
}

const shortcut = 'CommandOrControl+Shift+Y'
const keyboard = 'CommandOrControl+Shift+U'

// Local teal speech bubble in BGRA format. No remote or profile-supplied icons.
function icon() {
  const pixels = Buffer.alloc(20 * 20 * 4)
  for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) {
    if ((x - 10) ** 2 + (y - 9) ** 2 < 80 || (x >= 3 && x < 10 && y <= 21 - x && y >= 10)) {
      const dot = (y === 8 || y === 9) && x >= 5 && x <= 14 && x % 4 < 2
      pixels.writeUInt32LE(dot ? 0xff13353b : 0xff9cead6, 4 * (y * 20 + x))
    }
  }
  return pixels
}

export function createOverlay(electron: Desktop, { chat, dispatch, distDir, profileDir, quit }: Options) {
  let overlay: BrowserWindow | undefined
  let tray: Tray | undefined
  let state: OverlayView = { revision: -1, name: '', speaking: false }
  let ready = false
  let hidden = false
  let disposed = false
  let registered = false
  let focusShortcut = false
  let timer: ReturnType<typeof setInterval> | undefined
  let motion: { origin: Point; cursor: Point } | undefined
  let regions: Rectangle[] = []
  let mask: ReturnType<typeof inputMask>
  let ignoring = true
  let previous: 'minimized' | 'background' | 'visible' | undefined
  const placement = join(profileDir, 'overlay-position.json')

  function showChat() {
    if (chat.isDestroyed()) return
    if (chat.isMinimized()) chat.restore()
    chat.show()
    chat.focus()
  }
  function returnFocus() {
    if (chat.isDestroyed() || !previous) return
    const focus = previous
    previous = undefined
    if (focus === 'minimized') chat.minimize()
    else if (focus === 'background') chat.blur()
  }
  function action(value: unknown) {
    if (disposed || !canDispatch(state, value)) return
    if (value.action.type === 'askOpen' || value.action.type === 'correctOpen') {
      previous ??= chat.isMinimized() || !chat.isVisible() ? 'minimized' : chat.isFocused() ? 'visible' : 'background'
      showChat()
    }
    try {
      const pending = dispatch(value)
      if (pending) void pending.catch(showChat)
    } catch {
      showChat()
    }
  }
  function invoke(command: ModuleAction, revision = state.revision) {
    action({ id: crypto.randomUUID(), revision, type: 'module', action: command })
  }
  function visibility() {
    const reachable = !chat.isDestroyed() && chat.isVisible() && !chat.isMinimized()
    const floating = !!overlay && !overlay.isDestroyed() && ready && overlay.isVisible() && !overlay.isMinimized()
    if (!disposed && state.run && shouldStop(state.run, reachable, floating)) {
      invoke({ type: 'stop', runId: state.run.runId })
    }
  }
  function toggle() {
    if (!overlay) return
    hidden = !hidden
    if (hidden) overlay.hide()
    else if (ready) overlay.showInactive()
    refreshMenu()
  }
  function focusControls() {
    if (!overlay || !ready) return
    hidden = false
    overlay.show()
    overlay.focus()
    refreshMenu()
  }
  function refreshMenu() {
    const { run, revision } = state
    if (!run || !tray) return
    const { runId } = run
    const item = (label: string, cmd: ModuleAction): MenuItemConstructorOptions =>
      ({ label, click: () => invoke(cmd, revision) })
    const items: MenuItemConstructorOptions[] = [
      { label: 'Open companion', click: showChat },
      { label: hidden ? 'Show overlay' : 'Hide overlay', click: toggle },
      { label: focusShortcut ? 'Keyboard controls (Ctrl+Shift+U)' : 'Keyboard controls', click: focusControls },
      { type: 'separator' },
    ]
    if (active(run)) {
      items.push(
        item(registered ? 'Ask about this (Ctrl+Shift+Y)' : 'Ask about this', { type: 'askOpen', runId }),
        item('Correct', { type: 'correctOpen', runId }),
        ...(run.status==='running' ? [{ label: 'Mode', submenu: (['active', 'company', 'quiet', 'review'] as const).map(mode => ({
          ...item(mode[0].toUpperCase() + mode.slice(1), { type: 'mode', runId, mode }),
          type: 'radio' as const, checked: mode === run.mode,
        })) }] : []),
        ...(run.captionsOnly ? [] : [item(run.muted ? 'Unmute' : 'Mute', { type: 'mute', runId, muted: !run.muted })]),
        item('Stop', { type: 'stop', runId }),
      )
    } else if (run.status === 'unconfirmed' && !run.disconnected) items.push(item('Retry Stop', { type: 'retry', runId }))
    items.push({ type: 'separator' }, { label: 'Quit', click: quit })
    tray.setContextMenu(electron.Menu.buildFromTemplate(items))
  }
  function displays() {
    const primary = electron.screen.getPrimaryDisplay()
    return [primary, ...electron.screen.getAllDisplays().filter(display => display.id !== primary.id)].map(d => d.workArea)
  }
  function restore() {
    if (!overlay || overlay.isDestroyed()) return
    motion = undefined
    overlay.setBounds(position(displays(), overlay.getBounds()))
    mask?.(regions, electron.screen.getDisplayMatching(overlay.getBounds()).scaleFactor)
  }
  function hover() {
    if (mask || !overlay || overlay.isDestroyed() || !overlay.isVisible()) return
    const pass = !motion && !hits(electron.screen.getCursorScreenPoint(), overlay.getBounds(), regions)
    if (pass !== ignoring) {
      overlay.setIgnoreMouseEvents(pass)
      ignoring = pass
    }
  }
  function pausePointer() {
    if (timer) clearInterval(timer)
    timer = undefined
    motion = undefined
  }
  function release() {
    pausePointer()
    if (registered) electron.globalShortcut.unregister(shortcut)
    registered = false
    if (focusShortcut) electron.globalShortcut.unregister(keyboard)
    focusShortcut = false
    tray?.destroy()
    tray = undefined
    const prior = overlay
    overlay = undefined
    ready = false
    regions = []
    mask = undefined
    if (prior && !prior.isDestroyed()) prior.destroy()
  }
  function failed() {
    release()
    visibility()
    if (!disposed) showChat()
  }
  function open() {
    let saved: Point | undefined
    try { saved = JSON.parse(readFileSync(placement, 'utf8')) as Point } catch { /* First use */ }
    const win = new electron.BrowserWindow({
      ...position(displays(), saved), show: false, title: 'Companion controls',
      frame: false, transparent: true, alwaysOnTop: true, resizable: false,
      skipTaskbar: true, hasShadow: false,
      webPreferences: {
        preload: join(distDir, 'overlay-preload.cjs'), partition: 'open-companion-float',
        sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
      },
    })
    overlay = win
    mask = inputMask(win, distDir)
    ignoring = !mask
    if (ignoring) win.setIgnoreMouseEvents(true)
    const contents = win.webContents
    const { ipc, session } = contents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    contents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') win.blur()
    })
    session.setPermissionRequestHandler((_web, _permission, done) => done(false))
    session.setPermissionCheckHandler(() => false)
    session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_request, done) => done({ cancel: true }))
    function listen(channel: string, fn: (value: unknown) => void) {
      ipc.on(channel, (event: IpcMainEvent, value: unknown) => {
        if (win === overlay && event.sender === contents && event.senderFrame === contents.mainFrame) fn(value)
      })
    }
    listen(channels.ready, () => {
      ready = true
      contents.send(channels.view, state)
      if (!hidden) win.showInactive()
    })
    listen(channels.action, action)
    listen(channels.open, showChat)
    listen(channels.hide, toggle)
    listen(channels.areas, value => {
      regions = hotAreas(value)
      if (mask) mask(regions, electron.screen.getDisplayMatching(win.getBounds()).scaleFactor)
      else hover()
    })
    listen(channels.drag, phase => {
      const cursor = electron.screen.getCursorScreenPoint()
      if (phase === 'start' && hits(cursor, win.getBounds(), regions)) motion = { origin: win.getBounds(), cursor }
      else if (phase === 'move' && motion) {
        const { x, y } = drag(motion.origin, motion.cursor, cursor)
        win.setPosition(x, y)
      } else if (phase === 'end' && motion) {
        restore()
        const { x, y } = win.getBounds()
        try { writeFileSync(placement, JSON.stringify({ x, y }), { mode: 0o600 }) } catch { /* Placement is optional. */ }
      }
      hover()
    })
    win.on('show', () => {
      if (mask) return
      timer ??= setInterval(hover, 50)
      hover()
    })
    win.on('hide', () => { pausePointer(); if (overlay === win) visibility() })
    win.on('minimize', visibility)
    function lost() { if (overlay === win) failed() }
    win.on('closed', lost)
    win.on('unresponsive', lost)
    contents.on('render-process-gone', lost)
    contents.on('preload-error', lost)
    void win.loadFile(join(distDir, 'overlay.html')).catch(lost)
    // Some window managers have no notification area or shortcut service.
    try {
      registered = electron.globalShortcut.register(shortcut, () => {
        if (state.run) invoke({ type: 'askOpen', runId: state.run.runId })
      })
      focusShortcut = electron.globalShortcut.register(keyboard, focusControls)
      tray = new electron.Tray(electron.nativeImage.createFromBitmap(icon(), { width: 20, height: 20 }))
      tray.setToolTip('Companion controls')
      tray.on('click', showChat)
    } catch { /* Keep the visible in-window controls. */ }
  }

  chat.on('hide', visibility)
  chat.on('minimize', visibility)
  chat.on('closed', visibility)
  electron.screen.on('display-removed', restore)
  electron.screen.on('display-metrics-changed', restore)
  return {
    update(next: OverlayView) {
      if (disposed || next.revision <= state.revision) return
      const before = state.run
      state = project(next)
      const { run } = state
      if (!active(run) && run?.status !== 'unconfirmed') {
        if (overlay) release()
        previous = undefined
        return
      }
      try {
        if (before?.runId !== run?.runId || !overlay) {
          hidden = false
          if (!overlay) open()
          else if (ready) overlay.showInactive()
        }
        if (ready) overlay?.webContents.send(channels.view, state)
        refreshMenu()
      } catch { failed() }
    },
    returnFocus,
    dispose() {
      if (disposed) return
      disposed = true
      chat.off('hide', visibility)
      chat.off('minimize', visibility)
      chat.off('closed', visibility)
      electron.screen.off('display-removed', restore)
      electron.screen.off('display-metrics-changed', restore)
      release()
    },
  }
}
