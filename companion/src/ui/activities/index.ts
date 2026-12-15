import type { HostView } from '../../contracts/index.ts'
import { button, preserveFocus } from '../base/index.ts'

export type ActivityIntent = { type: 'allow' | 'decline' | 'stop' | 'retry' | 'revoke' | 'mute' | 'unmute'; runId: string }
export interface Watch {
  installed?: string
  fields?: readonly string[]
  muted?: boolean
  observation?: { runId: string; source: string; text: string }
}
type Input = Pick<HostView, 'activities' | 'revision'> & { watch?: Watch }

export function activityPresentation(view: Input) {
  const current = view.activities?.find(item => item.status !== 'idle')
  const { installed, muted, observation, fields } = view.watch ?? {}
  if (!current) return { text: installed ? installed + ' is off. Start it in the external launcher.' : 'No active watchers.' }
  const { source, status, owner, runId, destination } = current
  const stage = {
    pending: 'Wants to watch', running: 'Watching', stopping: 'Stopping',
    unconfirmed: 'Stop unconfirmed. Local updates are off. Check the external launcher.',
  }
  return {
    current, muted, text: stage[status] + ' · ' + source,
    details: owner + ' · ' + (destination.kind === 'device' ? 'This PC' : destination.kind) + ' · '
      + destination.id + ' · Read ' + (fields?.join(', ') || 'selected facts') + ' · ' + current.end,
    caption: status === 'running' && observation?.runId === runId && observation.source === source
      ? owner + ' · ' + observation.text : undefined,
  }
}

function watchView(root: HTMLElement, send: (intent: ActivityIntent) => void, compact: boolean) {
  const doc = root.ownerDocument
  let revision = -1
  let disposed = false
  function update(view: Input) {
    if (disposed || view.revision <= revision) return
    revision = view.revision
    const { current, text, details, caption, muted } = activityPresentation(view)
    preserveFocus(root, () => {
      root.replaceChildren()
      root.hidden = !current && compact
      if (root.hidden) return
      const title = doc.createElement('strong')
      title.setAttribute('role', 'status')
      title.textContent = text
      root.append(title)
      if (!current) return
      if (!compact || current.status === 'pending') {
        const info = doc.createElement('small')
        info.textContent = details ?? ''
        root.append(info)
      }
      function control(label: string, type: ActivityIntent['type'], runId: string) {
        const action = button(doc, label, () => {
          if (disposed || revision !== view.revision || !root.contains(action)) return
          action.disabled = true
          send({ type, runId })
        })
        action.dataset.focus = 'watch-' + type
        root.append(action)
        return action
      }
      const { runId, status } = current
      if (status === 'pending') {
        control('Decline', 'decline', runId)
        control('Allow once', 'allow', runId).disabled = current.destination.kind === 'unknown'
      }
      if (status === 'running') {
        control('Stop watching', 'stop', runId)
        control(muted ? 'Unmute commentary' : 'Mute commentary', muted ? 'unmute' : 'mute', runId)
        control('Revoke access', 'revoke', runId)
        if (caption) {
          const note = doc.createElement('span')
          note.setAttribute('aria-live', muted ? 'off' : 'polite')
          note.textContent = caption
          root.append(note)
        }
      }
      if (status === 'unconfirmed') control('Retry Stop', 'retry', runId)
    })
  }
  return { update, dispose() { disposed = true; root.replaceChildren() } }
}

export const ActivityIndicatorView = (root: HTMLElement, send: (intent: ActivityIntent) => void) => watchView(root, send, true)
export const ActivityDetailsView = (root: HTMLElement, send: (intent: ActivityIntent) => void) => watchView(root, send, false)
