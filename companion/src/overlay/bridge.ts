import type { ContextBridge, IpcRenderer, Rectangle } from 'electron'
import type { HostAction, OverlayView } from '../contracts/index.ts'

export const overlayChannels = {
  ready: 'float:ready', view: 'float:view', action: 'float:action', areas: 'float:areas',
  drag: 'float:drag', hide: 'float:hide', open: 'float:open',
} as const

export interface OverlayBridge {
  subscribe(listener: (view: OverlayView) => void): () => void
  dispatch(action: HostAction): void
  areas(value: Rectangle[]): void
  drag(phase: 'start' | 'move' | 'end'): void
  hide(): void
  open(): void
}

export function installOverlayBridge(
  context: Pick<ContextBridge, 'exposeInMainWorld'>,
  ipc: Pick<IpcRenderer, 'send' | 'on' | 'off'>,
) {
  const c = overlayChannels
  const bridge: OverlayBridge = {
    subscribe(listener) {
      const receive = (_event: unknown, view: OverlayView) => listener(view)
      ipc.on(c.view, receive)
      ipc.send(c.ready)
      return () => { ipc.off(c.view, receive) }
    },
    dispatch(action) { ipc.send(c.action, action) },
    areas(value) { ipc.send(c.areas, value) },
    drag(phase) { ipc.send(c.drag, phase) },
    hide() { ipc.send(c.hide) },
    open() { ipc.send(c.open) },
  }
  context.exposeInMainWorld('floatingCompanion', bridge)
}
