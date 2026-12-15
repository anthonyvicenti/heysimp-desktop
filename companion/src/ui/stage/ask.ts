import type { RunView } from '../../contracts/index.ts'
import type { AskAction, AskSpeech } from '../../audio/ask.ts'
import { button } from '../base/index.ts'

/** Mount against the stable shelf container. The question panel may be redrawn
 * during a held key or pointer, so pair releases on its owning window. */
export function askControl(root: HTMLElement, send: (action: AskAction) => void) {
  const doc = root.ownerDocument
  const win = doc.defaultView!
  let runId: string | undefined
  let done = false
  let operation: { id: string; source: string | number; released: boolean; before: string } | undefined
  const question = () => root.querySelector<HTMLInputElement>('[data-focus="module-question"]')
  const tools = doc.createElement('div')
  tools.className = 'ask-dictation'
  const hint = doc.createElement('small')
  hint.setAttribute('role', 'status')
  function emit(phase: AskAction['phase'], operationId: string = crypto.randomUUID()) {
    if (runId && !done) send({ phase, runId, operationId })
  }
  const enable = button(doc, 'Enable Ask microphone', () => emit('enable'))
  const hold = button(doc, 'Hold to ask', () => {})
  const revoke = button(doc, 'Turn off Ask mic', () => { operation = undefined; emit('revoke') })
  tools.append(hint, enable, hold, revoke)
  function start(source: number | string) {
    const input = question()
    if (!input || operation || !runId || hold.disabled || hold.hidden) return
    operation = { id: crypto.randomUUID(), source, released: false, before: input.value }
    emit('press', operation.id)
  }
  function release(source: number | string) {
    if (!operation || operation.source !== source || operation.released) return
    operation.released = true
    emit('release', operation.id)
  }
  function cancel() {
    if (!operation) return
    const id = operation.id
    operation = undefined
    emit('cancel', id)
  }
  hold.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return
    root.setPointerCapture?.(event.pointerId)
    start(event.pointerId)
  }
  hold.onkeydown = event => {
    if (event.key !== ' ' && event.key !== 'Enter') return
    event.preventDefault()
    if (!event.repeat) start(event.key)
  }
  const releaseKey = (event: KeyboardEvent) => release(event.key)
  const releasePointer = (event: PointerEvent) => release(event.pointerId)
  const hidden = () => { if (doc.hidden) cancel() }
  win.addEventListener('keyup', releaseKey)
  win.addEventListener('pointerup', releasePointer)
  win.addEventListener('pointercancel', cancel)
  win.addEventListener('blur', cancel)
  doc.addEventListener('visibilitychange', hidden)

  function update(run?: RunView, speech?: AskSpeech) {
    const input = question()
    if (done) return
    if (!run || run.panel !== 'ask' || run.busy || !speech || speech.runId !== run.runId || !input) {
      runId = operation = undefined
      tools.remove()
      return
    }
    if (runId !== run.runId) operation = undefined
    runId = run.runId
    input.closest('label')?.after(tools)
    const { state } = speech
    enable.hidden = state !== 'off' && state !== 'unavailable'
    hold.hidden = !['ready', 'listening', 'transcribing'].includes(state)
    hold.disabled = state !== 'ready' && state !== 'listening'
    hold.setAttribute('aria-pressed', String(state === 'listening'))
    revoke.hidden = !enable.hidden
    hint.textContent = {
      off: 'Hold to speak using a trusted local recognizer on port 8178. Review before sending.',
      checking: 'Checking your local recognizer…',
      unavailable: speech.guidance || 'Microphone unavailable. Type a question instead.',
      listening: 'Listening… Release to review.',
      transcribing: 'Preparing your question…',
      ready: 'Keep holding while you speak.',
    }[state]
    if (operation && state === 'ready' && operation.released && speech.operationId === operation.id && speech.transcript) {
      if (operation.before === input.value) {
        input.value = [input.value.trim(), speech.transcript].filter(Boolean).join(' ').slice(0, 1000)
        input.dispatchEvent(new win.Event('input', { bubbles: true }))
        input.focus()
        hint.textContent = 'Review your question before sending.'
      } else hint.textContent = 'Your edits were kept. Dictate again or send your typed question.'
    }
    if ((state === 'ready' && operation?.id === speech.operationId) || state === 'off' || state === 'unavailable') {
      operation = undefined
    }
  }
  return {
    update,
    dispose() {
      cancel()
      done = true
      tools.remove()
      win.removeEventListener('keyup', releaseKey)
      win.removeEventListener('pointerup', releasePointer)
      win.removeEventListener('pointercancel', cancel)
      win.removeEventListener('blur', cancel)
      doc.removeEventListener('visibilitychange', hidden)
    },
  }
}
