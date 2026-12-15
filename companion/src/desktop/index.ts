import { argv } from 'node:process'
import { launchRequest, type OpenRequest } from './launch.ts'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Event, IpcMainEvent } from 'electron'
import { createOverlay } from '../overlay/index.ts'
import { isHostAction } from './actions.ts'
import { createLifecycle, type OpenDesktop } from './lifecycle.ts'
import { channels } from './preload.ts'

export { isHostAction }
export { createHeadlessDesktop, type DesktopContext, type DesktopHost, type OpenDesktop } from './lifecycle.ts'
export type { DesktopBridge } from './preload.ts'

export async function startDesktop(
  electron: typeof import('electron'),
  { distDir, open }: { distDir: string; open: OpenDesktop },
) {
  const { app, BrowserWindow } = electron
  const appDir = join(app.getPath('appData'), 'heysimp-open-companion')
  const profileDir = join(appDir, 'profile')
  app.setName('Open Companion')
  app.setAppUserModelId('app.heysimp.opencompanion')
  mkdirSync(appDir, { recursive: true, mode: 0o700 })
  app.setPath('userData', appDir)
  app.setPath('sessionData', appDir)
  app.commandLine.appendSwitch('disable-background-networking')
  if (!app.requestSingleInstanceLock()) return app.quit()
  const libraryLaunch = argv.includes('--heysimp-modules')
  let queued = launchRequest(argv.slice(1))
  let consume: ((item: OpenRequest) => void) | undefined
  function receive(args:string[]) {
    const item = launchRequest(args)
    if (!item) return
    if (consume) consume(item)
    else queued ??= item
  }
  app.on('open-file', (event, path) => { event.preventDefault(); receive([path]) })
  app.on('open-url', (event, url) => { event.preventDefault(); receive([url]) })
  let bringForward: (() => void) | undefined
  app.on('second-instance', (_event, args) => {
    if (args.includes('--heysimp-modules')) bringForward?.()
    else receive(args.slice(1))
  })
  await app.whenReady()

  const window = new BrowserWindow({
    width: 1120, height: 820, minWidth: 360, minHeight: 520, title: 'Open Companion',
    autoHideMenuBar: true, backgroundColor: '#faf8f2', show: false,
    webPreferences: {
      contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false,
      preload: join(distDir, 'preload.cjs'), partition: 'open-companion',
    },
  })
  const contents = window.webContents
  const { ipc, session } = contents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
  session.setPermissionRequestHandler((_contents, _permission, done) => done(false))
  session.setPermissionCheckHandler(() => false)
  session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_request, done) => done({ cancel: true }))

  const shell = createLifecycle({
    profileDir, open(context) {
      mkdirSync(profileDir, { recursive: true, mode: 0o700 })
      return open(context)
    },
  }, window)
  const overlay = electron.screen && createOverlay(electron, {
    chat: window, dispatch: shell.dispatch, distDir, profileDir, quit: () => app.quit(),
  })
  let editing = false
  let listening = false
  const unsubscribe = shell.subscribe(view => {
    const run = view.modules?.run
    overlay?.update({ revision: view.revision, run, name: view.character.name, portrait: view.avatarImage ?? view.character.portrait,
      speaking: run ? view.activityPlayback?.sceneId === run.runId && view.activityPlayback.status === 'started'
        : view.playback?.status === 'started' })
    if (editing && !run?.panel) overlay?.returnFocus()
    editing = !!run?.panel
    if (listening && !contents.isDestroyed()) contents.send(channels.view, view)
  })
  function ready(event: IpcMainEvent) {
    if (event.senderFrame !== contents.mainFrame) return
    listening = true
    contents.send(channels.view, shell.view())
  }
  function action(event: IpcMainEvent, value: unknown) {
    if (event.senderFrame !== contents.mainFrame || !isHostAction(value)) return
    const fail = () => {
      if (!contents.isDestroyed()) contents.send(channels.view, {
        ...shell.view(), notice: 'The action failed. Check your local history before retrying.',
      })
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

  let stopping = false
  async function stop(event?: Event) {
    event?.preventDefault()
    if (stopping) return
    stopping = true
    ipc.off(channels.ready, ready)
    ipc.off(channels.action, action)
    unsubscribe()
    overlay?.dispose()
    const result = await shell.close()
    if (result !== 'closed') console.warn('Local shutdown ended with', result)
    app.off('before-quit', stop)
    if (!window.isDestroyed()) window.destroy()
    app.quit()
  }
  app.on('before-quit', stop)
  window.on('close', stop)
  window.on('closed', () => { void stop() })
  window.on('hide', () => shell.setVisible(false))
  window.on('minimize', () => shell.setVisible(false))
  window.on('restore', () => shell.setVisible(true))
  window.on('show', () => shell.setVisible(true))
  try {
    if (libraryLaunch && !queued) await shell.dispatch({
      type: 'navigate', screen: 'library', revision: shell.view().revision, id: 'launch-library',
    })
    await window.loadFile(join(distDir, 'index.html'))
    if (!stopping) {
      bringForward = () => {
        if (stopping || window.isDestroyed()) return
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
      }
      consume = item => {
        if (stopping || window.isDestroyed()) return
        const current = shell.view().modules?.run
        shell.incoming(item)
        if (!current || current.status === 'stopped') bringForward?.()
      }
      if (queued) consume(queued)
      queued = undefined
      window.show()
    }
  } catch {
    await stop()
    throw Error('Could not load the local Open Companion interface')
  }
}
