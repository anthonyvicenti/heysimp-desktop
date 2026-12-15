import type { HostView, Intent } from '../../contracts/index.ts'
import { button } from '../base/index.ts'

type Source = number | string

/** The host owns consent, isolated capture and transcription. No media in the chat page. */
export function dictationControls(doc: Document, send: (intent: Intent) => void) {
  const tools = doc.createElement('div')
  tools.className = 'chat-mic'
  const hint = doc.createElement('small')
  const enable = button(doc, 'Enable microphone', () => {
    enable.disabled = true
    send({ type: 'dictate', phase: 'enable', operationId: crypto.randomUUID() })
  })
  enable.title = 'Uses your default microphone and the local whisper.cpp server on port 8178 only while you hold to speak.'
  const settings = button(doc, 'Voice settings', () => send({ type: 'navigate', screen: 'setup' }))
  const hold = button(doc, 'Hold to dictate', () => {})
  hold.className = 'chat-hold'
  const revoke = button(doc, 'Turn off mic', () => {
    const operationId = active?.operationId ?? crypto.randomUUID()
    active = undefined
    send({ type: 'dictate', phase: 'revoke', operationId })
  })
  tools.append(hint, enable, hold, revoke, settings)
  let active: { source: Source; operationId: string; released: boolean } | undefined
  let sceneId: string | undefined
  let ready = false

  function press(source: Source) {
    if (active || !ready || hold.disabled) return
    const operationId = crypto.randomUUID()
    active = { source, operationId, released: false }
    send({ type: 'dictate', phase: 'press', operationId })
  }
  function release(source: Source) {
    if (!active || active.source !== source || active.released) return
    active.released = true
    send({ type: 'dictate', phase: 'release', operationId: active.operationId })
  }
  function cancel() {
    if (!active) return
    const { operationId } = active
    active = undefined
    send({ type: 'dictate', phase: 'cancel', operationId })
  }
  hold.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || active || !ready) return
    hold.focus({ preventScroll: true })
    hold.setPointerCapture(event.pointerId)
    press(event.pointerId)
  })
  hold.addEventListener('pointerup', event => release(event.pointerId))
  function lost(event: PointerEvent) {
    if (active?.source === event.pointerId && !active.released) cancel()
  }
  hold.addEventListener('lostpointercapture', lost)
  hold.addEventListener('pointercancel', lost)
  hold.onkeydown = event => {
    if (event.key !== ' ' && event.key !== 'Enter') return
    event.preventDefault()
    if (!event.repeat) press(event.key)
  }
  hold.onkeyup = event => release(event.key)
  hold.onblur = () => { if (!active?.released) cancel() }
  const visibility = () => { if (doc.hidden) cancel() }
  doc.addEventListener('visibilitychange', visibility)
  doc.defaultView?.addEventListener('blur', cancel)

  function update(view: HostView, busy: boolean, allowed: boolean) {
    const state = allowed ? view.speech?.dictation : undefined
    const activeInput = state === 'listening' || state === 'transcribing'
    if (sceneId !== view.scene?.id || busy || !state || state === 'unavailable' || state === 'off') cancel()
    sceneId = view.scene?.id
    if (state === 'ready') active = undefined
    ready = state === 'ready' && !busy
    tools.hidden = !state
    enable.hidden = state !== 'off'
    enable.disabled = busy
    hold.hidden = !activeInput && state !== 'ready'
    revoke.hidden = hold.hidden && state !== 'checking'
    hold.disabled = !ready && state !== 'listening'
    hold.setAttribute('aria-pressed', String(state === 'listening'))
    settings.hidden = state !== 'unavailable'
    hint.textContent = state === 'checking' ? 'Checking the local recognizer…' : state === 'off' ? 'Use a trusted offline recognizer on this PC. Review before sending.'
      : state === 'unavailable' ? view.speech?.micGuidance || view.speech?.guidance || 'Dictation needs a local speech recognizer.'
      : state === 'listening' ? 'Listening… Release to review.'
      : state === 'transcribing' ? 'Preparing your draft…' : ''
    hint.hidden = !hint.textContent
    return activeInput
  }
  return {
    tools, update, cancel,
    dispose() {
      cancel()
      doc.removeEventListener('visibilitychange', visibility)
      doc.defaultView?.removeEventListener('blur', cancel)
    },
  }
}
