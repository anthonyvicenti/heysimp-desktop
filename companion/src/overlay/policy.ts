import { isPortrait } from '../avatar/portrait.ts'
import type { HostAction, OverlayView } from '../contracts/index.ts'
import { isHostAction } from '../desktop/actions.ts'

type Run = NonNullable<OverlayView['run']>

// Reconstruct at the main process boundary. Even an accidental full host view
// or unfiltered run must not carry the private scene into the floating window.
export function project(view: OverlayView): OverlayView {
  const { revision, name, portrait, speaking, run } = view
  return {
    revision, name, portrait: portrait === 'harbor' || isPortrait(portrait) ? portrait : undefined, speaking,
    run: run && {
      runId: run.runId, captionsOnly: run.captionsOnly, mode: run.mode, muted: run.muted, status: run.status,
      ...(run.disconnected === true && { disconnected: true }),
      step: run.step, total: run.total, source: run.source.slice(0, 120), caption: run.caption?.slice(0, 360),
    },
  }
}

export function active(run?: Run) {
  return run?.status === 'running' || run?.status === 'review'
}

export function shouldStop(run: Run | undefined, chatVisible: boolean, overlayVisible: boolean) {
  return active(run) && !chatVisible && !overlayVisible
}

export function canDispatch(view: OverlayView, value: unknown): value is HostAction & { type: 'module' } {
  if (!isHostAction(value) || value.type !== 'module' || !view.run) return false
  const { action } = value
  if (!('runId' in action) || action.runId !== view.run.runId || value.revision > view.revision) return false
  if (value.revision !== view.revision && action.type !== 'stop') return false
  if (view.run.status === 'unconfirmed') return !view.run.disconnected && action.type === 'retry'
  return active(view.run) && ['askOpen', 'correctOpen', 'mode', 'mute', 'stop', 'next'].includes(action.type)
}
