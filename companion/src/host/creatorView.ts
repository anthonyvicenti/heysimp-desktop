import type { HostView, Intent } from '../contracts/index.ts'
import type { StudioAction } from '../contracts/studio.ts'
import { button } from '../ui/base/index.ts'
import { Studio } from '../ui/studio/index.ts'

export function creatorView(root: HTMLElement, act: (intent: Intent) => void) {
  const doc = root.ownerDocument
  const tools = doc.createElement('section')
  tools.className = 'library creator-tools'
  const editor = doc.createElement('div')
  root.append(tools, editor)
  let studio: ReturnType<typeof Studio> | undefined
  const send = (action: StudioAction) => act({ type: 'studio', action })
  function update(view: HostView) {
    const s = view.studio
    root.hidden = !s
    if (!s?.draft) {
      studio?.dispose()
      studio = undefined
    }
    if (!s) return
    tools.replaceChildren()
    function line(text: string, tag = 'p') {
      const node = doc.createElement(tag)
      node.textContent = text
      tools.append(node)
      return node
    }
    const task = (title: string, action: StudioAction, primary = false) => {
      const item = button(doc, title, () => {
        if (tools.contains(item)) send(action)
      })
      if (primary) item.className = 'primary'
      tools.append(item)
      return item
    }
    if (s.error) line(s.error).setAttribute('role', 'alert')
    if (s.message) line(s.message).setAttribute('role', 'status')
    if (!s.draft) {
      line('Create a module', 'h1')
      line('Choose a template, start with one rule or remix an activity. Drafts stay on this PC.')
      task('Watch a window', { type: 'window' }, true)
      task('Start blank', { type: 'blank' })
      for (const item of view.modules?.installed ?? []) {
        if (item.remix === 'with-credit' && !item.revoked)
          task('Remix ' + item.title, { type: 'remix', installationId: item.installationId })
      }
      if (s.drafts.length) line('Private drafts', 'h2')
      for (const draft of s.drafts)
        task(draft.title + ' · Revision ' + draft.revision, { type: 'open', draftId: draft.id })
      line('Install a module that allows remixing to start with its rules and examples.', 'small')
      task('Back to modules', { type: 'leave' })
    } else {
      studio ??= Studio(editor, {
        save: (draft) => send({ type: 'save', draft }),
        command: (type, { draftId, revision }) =>
          send(type === 'project' ? { type } : { type, draftId, revision }),
      })
      studio.update(s.draft)
      if (s.error) studio.failed(s.error)
      if (s.panel === 'client') {
        line('Build with AI', 'h2')
        line(
          'Choose a project folder. Only the public draft, guide, schema, synthetic examples and prompt are included. You decide when to open the project in your agent.',
        )
        for (const client of ['Claude Code', 'Codex'] as const) task(client, { type: 'prepare', client })
      }
      if (s.panel === 'review' && s.change) {
        line('Review changes', 'h2')
        for (const item of [...s.change.errors, ...s.change.changes]) line(item)
        if (!s.change.changes.length) line('No changes found.')
        task('Apply to draft', { type: 'apply' }, true).disabled = !s.change.canApply
      }
      if (s.panel) task(s.panel === 'brief' ? 'Done' : 'Cancel', { type: 'reject' })
    }
    tools.hidden = !tools.childElementCount
    if (s.panel || s.error || s.message) tools.scrollIntoView?.({ block: 'nearest' })
  }
  return {
    update,
    dispose() {
      studio?.dispose()
      root.remove()
    },
  }
}
