import { manualStoryId, type HostView, type Intent } from '../contracts/index.ts'
import { button, field } from '../ui/base/index.ts'

/** A person controls all clipboard operations. Only an explicit save returns pasted text. */
export function storyView(root: HTMLElement, act: (intent: Intent) => void) {
  const doc = root.ownerDocument
  const bar = doc.createElement('aside')
  bar.className = 'story-access'
  root.querySelector('main')!.before(bar)
  const dialog = doc.createElement('dialog')
  dialog.className = 'backup story-dialog'
  dialog.setAttribute('aria-labelledby', 'story-title')
  root.append(dialog)
  let key: string | undefined

  function close() {
    key = undefined
    if (dialog.open && dialog.close) dialog.close()
    dialog.removeAttribute('open')
    dialog.replaceChildren()
  }

  function open(owner: string, title: string, hint: string, cancel: () => void) {
    close()
    key = owner
    const heading = doc.createElement('h2')
    heading.id = 'story-title'
    heading.textContent = title
    const instructions = doc.createElement('p')
    instructions.textContent = hint
    dialog.append(heading, instructions)
    dialog.oncancel = event => {
      event.preventDefault()
      cancel()
    }
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
  }

  function form(label: string, submit: string, save: (text: string) => void, cancel: () => void) {
    const answer = doc.createElement('textarea')
    answer.name = 'story-text'
    answer.rows = 4
    const confirm = button(doc, submit, () => {
      if (!answer.value.trim()) return
      confirm.disabled = true
      save(answer.value)
    })
    confirm.className = 'primary'
    confirm.disabled = true
    answer.oninput = () => { confirm.disabled = !answer.value.trim() }
    dialog.append(field(label, answer), confirm, button(doc, 'Cancel', cancel))
    return answer
  }

  function update(view: HostView, active: boolean) {
    bar.replaceChildren()
    const { scene, turn } = view
    const binding = scene?.writer
    const manual = binding?.id === manualStoryId
    const current = view.screen === 'chat' && binding?.mode === 'bound' && !view.sample
    const pending = current && manual && turn?.reason === 'manual' ? turn : undefined
    const recapKey = current && !manual && !active && scene
      ? JSON.stringify([scene.id, scene.revision, binding.id, binding.destination]) : undefined
    if (key && key !== pending?.ref.operationId && key !== recapKey) close()
    if (pending && !key) {
      const cancel = () => { close(); act({ type: 'stop' }) }
      open(pending.ref.operationId, 'Manual exchange',
        'Copy the line below into your story app. Paste the answer here to save both messages on this PC.', cancel)
      const line = doc.createElement('textarea')
      line.readOnly = true
      line.rows = 3
      line.name = 'manual-line'
      line.value = pending.text
      dialog.append(field('Your line', line), button(doc, 'Select line', () => { line.focus(); line.select() }))
      form('Paste the reply', 'Save exchange', text => {
        act({ type: 'manualReply', turnId: pending.ref.turnId, text })
      }, cancel)
      line.focus()
      line.select()
    }
    if (!current || !scene) return
    const writer = view.writers.find(item => item.id === binding.id)
    const lead = doc.createElement('span')
    bar.append(lead)
    if (manual) {
      lead.textContent = 'Send opens a copy and paste window. This app sends nothing to your story.'
      return
    }
    const destination = writer?.availability.destination
    const known = destination?.id === binding.destination.id && destination?.kind === binding.destination.kind
    const decision = writer?.decision
    const ready = known && writer?.availability.status === 'ready'
    const blocked = view.localOnly && binding.destination.kind === 'remote'
    const grant = view.grants?.some(g => g.capability === 'writer' && g.destination.id === binding.destination.id
      && g.destination.kind === binding.destination.kind && !g.revoked)
    lead.textContent = !ready ? 'Story unavailable. Choose another writer or Manual exchange in Setup.'
      : blocked ? 'Local only blocks this story. You can choose a writer on this PC in Setup.'
      : !decision?.allowed ? 'Story access is off. Review before reconnecting.'
      : 'Only your new message goes to this story.'
    if (grant) bar.append(button(doc, 'Revoke story access', () => act({ type: 'revokeStory', writerId: binding.id })))
    if (ready && !blocked && !decision?.allowed && !active) {
      bar.append(button(doc, 'Review story access', () => act({ type: 'selectWriter', choiceId: binding.id })))
    }
    const prior = scene.exchanges.filter(item => item.sequence < binding.firstSequence)
    const gap = prior.length - 1 - prior.findLastIndex(item => item.writerId === binding.id)
    if (!gap || !recapKey || !ready || !decision?.allowed || view.recovery?.state === 'staged'
      || turn?.stage === 'unsaved') return
    lead.textContent += ' ' + gap + (gap === 1 ? ' exchange was' : ' exchanges were') + ' left out.'
    bar.append(button(doc, 'Write a recap', () => {
      open(recapKey, 'Send a separate recap', 'Only the text you enter here goes to ' + writer.label +
        '. No previous messages will be added.', close)
      const text = form('Your recap', 'Send recap', value => {
        const draft = root.querySelector<HTMLTextAreaElement>('.chat-input')
        if (draft?.value === value) {
          text.setCustomValidity('Your message already contains this recap. Send it from the conversation instead.')
          text.reportValidity()
          return
        }
        close()
        act({ type: 'send', text: value })
      }, close)
      text.addEventListener('input', () => text.setCustomValidity(''))
      text.focus()
    }))
  }
  return { update }
}
