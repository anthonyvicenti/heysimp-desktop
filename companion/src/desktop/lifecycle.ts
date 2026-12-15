import { realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, relative, sep } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { HostAction, HostView } from '../contracts/index.ts'
import type { OpenRequest } from './launch.ts'
import { isHostAction } from './actions.ts'

export interface DesktopContext {
  profileDir: string
  startingRevision: number
  muted: boolean
  window?: BrowserWindow
  publish(view: HostView): void
  now(): number
}

export interface DesktopHost {
  dispatch(action: HostAction): void | Promise<void>
  incoming?(request: OpenRequest): void
  visibility?(visible: boolean): void
  close(): void | Promise<void>
}
export type OpenDesktop = (context: DesktopContext) => DesktopHost

interface Boot {
  profileDir: string
  open: OpenDesktop
  now?: () => number
  schedule?: (callback: () => void, ms: number) => () => void
}

function timer(done: () => void, ms: number) {
  const handle = setTimeout(done, ms)
  return () => clearTimeout(handle)
}

function unavailable(revision: number): HostView {
  return {
    revision, screen: 'chat', history: 'unavailable', scene: null, scenes: [],
    character: { id: 'unavailable', name: 'Companion', role: '', opening: '' },
    writers: [], voices: [], writerId: null, voice: { mode: 'off' }, localOnly: true,
    notice: 'Cannot open local history. Check that the profile is available, unlocked and compatible, then retry.',
  }
}

type CloseResult = 'closed' | 'timeout' | 'failed'

/** Main and headless use the same controller. Keep dispatch concurrent so Stop can preempt a send. */
export function createLifecycle({ profileDir, open, now = Date.now, schedule = timer }: Boot, window?: BrowserWindow) {
  const listeners = new Set<(view: HostView) => void>()
  let current: HostView | undefined
  let host: DesktopHost | undefined
  let visible = true
  let closing: Promise<CloseResult> | undefined
  let generation = 0

  function view() {
    if (!current) throw Error('Desktop host must publish its initial view on open')
    return structuredClone(current)
  }

  function notify() {
    for (const listener of listeners) listener(view())
  }

  function boot() {
    const owner = ++generation
    const startingRevision = (current?.revision ?? -1) + 1
    let initial: HostView | undefined
    let opening = true
    try {
      host = open({
        profileDir, window, muted: !window, now, startingRevision,
        publish(next) {
          if (generation !== owner || closing) return
          if (opening) initial = structuredClone(next)
          else {
            current = structuredClone(next)
            notify()
          }
        },
      })
    } catch {
      generation++
      host = undefined
      initial = unavailable(startingRevision)
    }
    opening = false
    current = initial
    view()
    if (!visible) host?.visibility?.(false)
    notify()
  }
  boot()

  function setVisible(next: boolean) {
    if (closing || next === visible) return
    visible = next
    host?.visibility?.(next)
  }

  async function shutdown(): Promise<CloseResult> {
    generation++
    listeners.clear()
    const active = host
    host = undefined
    let cancel!: () => void
    const timeout = new Promise<CloseResult>(resolve => {
      cancel = schedule(() => resolve('timeout'), 1500)
    })
    try {
      const drain = async (): Promise<CloseResult> => {
        try {
          if (visible) active?.visibility?.(false)
        } finally {
          await active?.close()
        }
        return 'closed'
      }
      return await Promise.race([drain(), timeout])
    } catch {
      return 'failed'
    } finally {
      cancel()
    }
  }

  return {
    view, setVisible,
    incoming(request: OpenRequest) { if (!closing) host?.incoming?.(request) },
    get listenerCount() { return listeners.size },
    subscribe(listener: (state: HostView) => void) {
      if (closing) throw Error('Desktop is closing')
      listeners.add(listener)
      listener(view())
      return () => { listeners.delete(listener) }
    },
    dispatch(action: HostAction) {
      if (closing) return
      if (!isHostAction(action)) throw TypeError('Invalid desktop action')
      if (host) return host.dispatch(structuredClone(action))
      if (action.type === 'retryOpen' && current?.revision === action.revision) boot()
    },
    close() {
      closing ??= shutdown()
      return closing
    },
  }
}

export function createHeadlessDesktop(options: Boot) {
  const profileDir = realpathSync(options.profileDir)
  const child = relative(realpathSync(tmpdir()), profileDir)
  if (!child || isAbsolute(child) || child.split(sep).some(part =>
    /^(\.\.|heysimp|heysimp-open-companion|open companion)$/i.test(part)) || !statSync(profileDir).isDirectory()) {
    throw Error('Headless mode requires a disposable profile under the temporary directory')
  }
  return createLifecycle({ ...options, profileDir })
}
