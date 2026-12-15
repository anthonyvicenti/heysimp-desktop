import type { ModuleAction, OverlayView } from '../contracts/index.ts'
import { portraitImage } from '../ui/stage/portrait.ts'
import { isPortrait } from '../avatar/portrait.ts'
import { portrait } from '../ui/setup/portrait.ts'
import type { OverlayBridge } from './bridge.ts'

const modes = { active: 'company', company: 'quiet', quiet: 'review', review: 'active' } as const

export function mountOverlay(root: HTMLElement, bridge: OverlayBridge) {
  const doc = root.ownerDocument
  const win = doc.defaultView!
  function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
    const node = doc.createElement(tag)
    node.className = className
    if (text) node.textContent = text
    return node
  }

  const panel = element('section', 'panel')
  const header = element('header', 'header')
  const face = element('div', 'face')
  const byline = element('div', 'byline')
  const author = element('strong', 'author')
  const source = element('div', 'source')
  const caption = element('p', 'caption')
  caption.setAttribute('aria-live', 'polite')
  caption.setAttribute('aria-atomic', 'true')
  const toolbar = element('div', 'controls')
  byline.append(author, source)
  header.append(face, byline)
  header.title = 'Drag to move'
  let moving = false
  function endDrag() {
    if (!moving) return
    moving = false
    bridge.drag('end')
  }
  header.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return
    header.setPointerCapture(event.pointerId)
    moving = true
    bridge.drag('start')
  }
  header.onpointermove = () => { if (moving) bridge.drag('move') }
  header.onpointerup = header.onlostpointercapture = header.onpointercancel = endDrag
  win.addEventListener('blur', endDrag)
  const hide = element('button', 'hide', '−')
  hide.title = 'Hide overlay'
  hide.setAttribute('aria-label', 'Hide overlay')
  hide.onclick = () => bridge.hide()
  panel.append(header, hide, caption, toolbar)
  root.replaceChildren(panel)
  function report() {
    bridge.areas([...root.querySelectorAll<HTMLElement>('header, button')].map(el => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return { x, y, width, height }
    }))
  }
  const observer = win.ResizeObserver && new win.ResizeObserver(report)
  observer?.observe(panel)
  win.addEventListener('resize', report)

  let last: OverlayView | undefined
  let disposed = false
  const unsubscribe = bridge.subscribe(view => {
    if (disposed || (last && view.revision <= last.revision)) return
    const { run, revision, name, speaking } = view
    if (!last || last.name !== name || last.portrait !== view.portrait) {
      const initials = name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()
      face.replaceChildren(isPortrait(view.portrait) ? portraitImage(doc, view.portrait, name) : view.portrait === 'harbor' ? portrait(doc, name) : initials || '✦')
      author.textContent = name
    }
    face.dataset.speaking = String(speaking)
    last = view
    const focus = (doc.activeElement as HTMLElement | null)?.dataset.key
    toolbar.replaceChildren()
    const message = run?.status === 'unconfirmed'
      ? run.disconnected ? 'Codex disconnected. Local access ended. Stop unconfirmed.' : 'Stop unconfirmed. Local output is off.'
      : run?.caption ?? ''
    if (caption.textContent !== message) caption.textContent = message
    caption.hidden = !message
    source.textContent = run && run.status !== 'stopped' ? run.source : 'Off'
    source.title = source.textContent
    function button(key: string, label: string, title: string, action?: ModuleAction) {
      const control = element('button', key, label)
      control.dataset.key = key
      control.title = title
      control.onclick = () => {
        if (disposed || !toolbar.contains(control)) return
        if (action) bridge.dispatch({ id: crypto.randomUUID(), type: 'module', revision, action })
        else bridge.open()
      }
      toolbar.append(control)
      if (key === focus) control.focus({ preventScroll: true })
      return control
    }
    if (run && (run.status === 'running' || run.status === 'review')) {
      const { runId, mode, muted } = run
      button('stop', 'Stop', 'Stop activity', { type: 'stop', runId })
      button('ask', 'Ask', 'Ask about this', { type: 'askOpen', runId }).setAttribute('aria-label', 'Ask about this')
      button('correct', 'Correct', 'Correct an observation', { type: 'correctOpen', runId })
      if (run.status==='running') button('mode', mode[0].toUpperCase() + mode.slice(1), 'Change mode to ' + modes[mode],
        { type: 'mode', runId, mode: modes[mode] })
      if (!run.captionsOnly) button('mute', muted ? 'Unmute' : 'Mute', 'Activity voice', { type: 'mute', runId, muted: !muted })
      if (run.total !== undefined && run.step !== undefined && run.status === 'running') {
        button('next', 'Next ›', 'Next replay step', { type: 'next', runId }).disabled = run.step >= run.total
      }
    } else if (run?.status === 'unconfirmed' && !run.disconnected) {
      button('stop', 'Retry Stop', 'Try ending the remote session', { type: 'retry', runId: run.runId })
    }
    button('open', 'Open', 'Open companion')
    report()
  })
  return () => {
    if (disposed) return
    disposed = true
    endDrag()
    unsubscribe()
    observer?.disconnect()
    win.removeEventListener('resize', report)
    win.removeEventListener('blur', endDrag)
    root.replaceChildren()
  }
}
