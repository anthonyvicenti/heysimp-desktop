import type { ContextBridge } from 'electron'
import type { Dispatch, HostView } from '../contracts/index.ts'

export const channels = {
  view: 'companion:view', action: 'companion:action', ready: 'companion:ready',
}

export interface DesktopBridge {
  subscribe(listener: (view: HostView) => void): () => void
  dispatch: Dispatch
}

declare global {
  interface Window { companion: DesktopBridge }
}

export function installBridge({ contextBridge, ipcRenderer }: {
  contextBridge: Pick<ContextBridge, 'exposeInMainWorld'>
  ipcRenderer: {
    on(channel: string, receive: (event: unknown, view: HostView) => void): void
    off(channel: string, receive: (event: unknown, view: HostView) => void): void
    send(channel: string, action?: Parameters<Dispatch>[0]): void
  }
}) {
  const bridge: DesktopBridge = {
    subscribe(listener) {
      const receive = (_event: unknown, view: HostView) => listener(view)
      ipcRenderer.on(channels.view, receive)
      ipcRenderer.send(channels.ready)
      return () => { ipcRenderer.off(channels.view, receive) }
    },
    dispatch(action) { ipcRenderer.send(channels.action, action) },
  }
  contextBridge.exposeInMainWorld('companion', bridge)
}
