import type { HostView, Intent } from '../../contracts/index.ts'
import { ActivityDetailsView } from '../activities/index.ts'
import { button } from '../base/index.ts'

/** Only the existing activity controller can grant access. Opening this sheet is local. */
export function assistantSheet(root: HTMLElement, act: (intent: Intent) => void, restoreFocus: () => void) {
  const doc = root.ownerDocument
  const dialog = doc.createElement('dialog')
  dialog.className = 'assistant-sheet'
  dialog.setAttribute('aria-labelledby', 'assistant-heading')
  const title = doc.createElement('h2')
  title.id = 'assistant-heading'
  title.textContent = 'Assistant'
  const about = doc.createElement('p')
  about.textContent = 'Review requests from a local activity here. You choose what it can see and when to stop.'
  const description = doc.createElement('p')
  description.textContent = 'Live Codex and Claude connections are unavailable in this build. Your stories and personal chats stay separate from PC tasks.'
  const state = doc.createElement('section')
  state.className = 'watcher'
  const activity = ActivityDetailsView(state, action => act({ type: 'watch', action }))
  const modules = button(doc, 'Modules', () => {
    if (!dialog.open || modules.hidden) return
    close()
    act({ type: 'navigate', screen: 'library' })
  })
  modules.className = 'primary'
  modules.hidden = true
  const back = button(doc, 'Back to conversation', close)
  dialog.append(title, about, state, description, modules, back)
  root.after(dialog)

  function close() {
    if (!dialog.open) return
    modules.hidden = true
    if (dialog.close) dialog.close()
    else dialog.removeAttribute('open')
    restoreFocus()
  }

  dialog.oncancel = event => {
    event.preventDefault()
    close()
  }

  function update(view: HostView) {
    if (!dialog.open) return
    if (!view.scene || view.sample) return close()
    back.textContent = view.screen === 'chat' ? 'Back to conversation' : 'Back'
    modules.hidden = !view.modules
    description.hidden = !!view.modules
    if (view.modules) {
      const { installed, run } = view.modules
      about.textContent = run && run.status !== 'stopped'
        ? run.source + ' · ' + run.status + '. Open Modules to manage this activity.'
        : (installed.length ? installed.length + ' installed. ' : '') +
          'Add an activity or try a scripted replay. You decide when to share a window.'
    }
    activity.update(view)
    state.hidden = !!view.modules && !view.activities?.some(item => item.status !== 'idle')
  }

  return {
    open(view: HostView) {
      if (dialog.showModal) dialog.showModal()
      else dialog.setAttribute('open', '')
      update(view)
      if (modules.hidden) back.focus()
      else modules.focus()
    },
    update,
    dispose() {
      activity.dispose()
      dialog.remove()
    },
  }
}
