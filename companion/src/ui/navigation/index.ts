import type { HostView, Intent } from '../../contracts/index.ts'
import { button } from '../base/index.ts'
import { assistantSheet } from './assistant.ts'

interface Controls {
  act(intent: Intent): void
  backup(view: HostView): void
  phone?: HTMLButtonElement
}

const sections = {
  Setup: '[data-focus="device"]',
  Privacy: '.setup-data',
  Voice: '.setup-side > section',
  Stories: '[data-focus="story"]',
}

interface Bookmark {
  sceneId: string
  scroll: number
  thread: number
  start: number
  end: number
  focus: 'menu' | 'portrait' | 'draft'
}

/** One stable disclosure across host revisions. The host remains the sole owner of navigation and drafts. */
export function ConversationNavigation(nav: HTMLElement, main: HTMLElement, { act, backup, phone }: Controls) {
  const doc = nav.ownerDocument
  nav.classList.add('conversation-nav')
  nav.setAttribute('aria-label', 'Conversation controls')
  let view: HostView | undefined
  let bookmark: Bookmark | undefined
  let section: keyof typeof sections | undefined
  const menu = doc.createElement('details')
  const trigger = doc.createElement('summary')
  trigger.textContent = 'Menu'
  const panel = doc.createElement('div')
  panel.className = 'conversation-menu'
  const settings = doc.createElement('details')
  const expand = doc.createElement('summary')
  expand.textContent = 'Settings'
  const options = doc.createElement('div')
  options.className = 'conversation-options'
  const assistant = assistantSheet(nav, act, () => trigger.focus({ preventScroll: true }))

  function dismiss() {
    if (menu.open) trigger.focus({ preventScroll: true })
    settings.open = menu.open = false
  }
  function action(label: string, task: (current: HostView) => void) {
    return button(doc, label, () => {
      if (!view?.scene || view.sample) return
      dismiss()
      task(view)
    })
  }
  const conversation = action('Conversation', () => act({ type: 'navigate', screen: 'chat' }))
  const stop = action('Stop', () => act({ type: 'stop' }))
  stop.className = 'active-stop'
  const characters = action('Characters', () => act({ type: 'navigate', screen: 'character' }))
  const library = action('Library', () => act({ type: 'navigate', screen: 'library' }))
  const welcomeModules = doc.createElement('div')
  welcomeModules.className = 'welcome-action welcome-modules'
  const hint = doc.createElement('small')
  hint.textContent = 'Try an activity with your companion, even offline.'
  welcomeModules.append(action('Modules', () => act({ type: 'navigate', screen: 'library' })), hint)
  const personal = action('Personal backup', backup)
  const help = doc.createElement('small')
  const importFile = action('Import setup', () => act({ type: 'previewSetup' }))
  const review = action('Assistant', assistant.open)
  const device = action('Devices', () => phone?.click())

  for (const key of Object.keys(sections) as (keyof typeof sections)[]) {
    const item = action(key, () => {
      section = key
      act({ type: 'navigate', screen: 'setup' })
    })
    options.append(item)
    if (key === 'Setup') {
      const note = doc.createElement('small')
      note.textContent = 'Local AI and advanced options'
      options.append(note)
    }
  }
  if (phone) options.append(device)
  options.append(importFile, library, personal, help)
  settings.append(expand, options)
  panel.append(review, settings, characters)
  menu.append(trigger, panel)
  if (phone) nav.append(phone)
  nav.append(conversation, stop, menu)

  function outside(event: Event) {
    if (menu.open && !menu.contains(event.target as Node)) {
      settings.open = menu.open = false
    }
  }
  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !menu.open) return
    event.preventDefault()
    if (settings.open) {
      settings.open = false
      expand.focus()
    } else dismiss()
  }
  menu.addEventListener('keydown', escape)
  menu.ontoggle = () => { if (!menu.open) settings.open = false }
  doc.addEventListener('pointerdown', outside)
  doc.addEventListener('focusin', outside)

  function beforeUpdate(next: HostView) {
    if (!view?.scene || view.screen !== 'chat' || next.screen === 'chat' || view.sample) return
    const draft = main.querySelector<HTMLTextAreaElement>('.chat-input')
    if (!draft) return
    bookmark = {
      sceneId: view.scene.id, scroll: doc.documentElement.scrollTop,
      thread: main.querySelector('.chat-thread')?.scrollTop ?? 0,
      start: draft.selectionStart, end: draft.selectionEnd,
      focus: doc.activeElement === trigger ? 'menu'
        : doc.activeElement?.classList.contains('chat-portrait') ? 'portrait' : 'draft',
    }
  }

  function restore() {
    const previous = bookmark
    bookmark = undefined
    if (!previous || !view?.scene || previous.sceneId !== view.scene.id || view.sample) return
    const thread = main.querySelector<HTMLElement>('.chat-thread')
    const draft = main.querySelector<HTMLTextAreaElement>('.chat-input')
    if (thread) thread.scrollTop = previous.thread
    doc.documentElement.scrollTop = previous.scroll
    draft?.setSelectionRange(previous.start, previous.end)
    const target = previous.focus === 'menu' ? trigger : previous.focus === 'portrait'
      ? main.querySelector<HTMLElement>('.chat-portrait') : draft
    target?.focus({ preventScroll: true })
  }

  function update(next: HostView) {
    if (view && next.revision < view.revision) return
    if (next.entry === 'advanced' && view?.entry === 'welcome') section ??= 'Setup'
    const changed = next.screen !== view?.screen
    view = next
    const active = !!view.turn && ['draft', 'writing', 'playing', 'synthesizing'].includes(view.turn.stage)
    const inChat = view.screen === 'chat'
    const welcome = main.querySelector<HTMLDetailsElement>('.welcome-settings')
    const unavailable = !!view.sample || !view.scene
    nav.hidden = unavailable || !!welcome
    if (changed || nav.hidden) dismiss()
    assistant.update(view)
    if (unavailable) return
    conversation.hidden = inChat
    stop.hidden = inChat || !active
    if (phone) phone.hidden = !inChat
    const run = view.modules?.run
    personal.disabled = active || (!!run && run.status !== 'stopped') || !!view.activities?.some(item => ['running', 'stopping'].includes(item.status))
    help.textContent = personal.disabled ? 'Finish or stop the current activity first.' : 'Export or restore'
    importFile.hidden = !!welcome
    if (welcome) {
      // The first screen already owns a Settings disclosure and an import button.
      if (view.modules && (!view.local || view.local.state === 'idle')) {
        main.querySelector('.welcome > div')?.append(welcomeModules)
      }
      welcome.querySelector('summary')?.after(options)
      options.append(characters)
    } else if (options.parentElement !== settings) {
      settings.append(options)
      panel.append(characters)
    }
    if (inChat && changed && !view.sample) restore()
    if (view.screen === 'setup' && section && !welcome) {
      const target = main.querySelector<HTMLElement>(sections[section])
      section = undefined
      const group = target?.closest('details')
      if (group) group.open = true
      if (target) {
        if (target.tagName !== 'SUMMARY') target.tabIndex = -1
        target.focus({ preventScroll: true })
        target.scrollIntoView?.({ block: 'start' })
      }
    } else if (changed && !inChat && !welcome && !view.preview) {
      const title = main.querySelector<HTMLElement>('h1')
      if (title) {
        title.tabIndex = -1
        title.focus({ preventScroll: true })
      }
      doc.documentElement.scrollTop = 0
    }
  }

  return {
    beforeUpdate, update,
    focusSetup(area: keyof typeof sections) { section = area },
    dispose() {
      view = undefined
      doc.removeEventListener('pointerdown', outside)
      doc.removeEventListener('focusin', outside)
      assistant.dispose()
      welcomeModules.remove()
      options.remove()
      nav.replaceChildren()
    },
  }
}
