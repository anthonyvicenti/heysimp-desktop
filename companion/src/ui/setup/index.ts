import { deriveEntry, manualStoryId, type Choice, type Dispatch, type HostView, type Intent } from '../../contracts/index.ts'
import { button, preserveFocus } from '../base/index.ts'
import { portrait } from './portrait.ts'

export { portrait }

const manualHelp = 'You copy your line into your story app and paste the reply here. Open Companion sends no text to your story.'

function choiceInfo(choice: Choice, localOnly: boolean, capability: 'writer' | 'voice') {
  const { availability, decision } = choice
  const { destination } = availability
  let blocked = ''
  let recheck = false
  if (!destination.id.trim() || (destination.kind === 'unknown' && choice.kind !== 'device')) blocked = 'Destination unknown'
  else if (localOnly && destination.kind === 'remote') blocked = 'Blocked by local-only mode'
  else if (decision && (decision.destination.id !== destination.id || decision.destination.kind !== destination.kind)) {
    blocked = 'Destination changed'
  } else if (availability.status !== 'ready') {
    blocked = availability.reason || 'Unavailable'
    recheck = choice.kind === 'device' && destination.kind !== 'remote'
      && (capability === 'voice' || availability.status === 'unknown')
      && (!decision || decision.allowed || decision.reason === 'unknown-destination' || decision.reason === 'unavailable')
  } else if (destination.kind === 'unknown') blocked = 'Destination unknown'
  else if (decision && !decision.allowed && decision.reason !== 'grant-required') {
    blocked = 'Access blocked · ' + decision.reason.replaceAll('-', ' ')
  }
  const location = recheck ? 'Unverified' : destination.kind === 'device' ? 'This PC' : destination.kind === 'remote'
    ? 'Remote · ' + destination.id : 'Unknown'
  return { choice, location, blocked, recheck, needsApproval: decision && !decision.allowed }
}

export function setupChoices(view: HostView) {
  const { voice } = view
  const writers = view.writers.filter(c => c.kind !== 'sample').map(c => choiceInfo(c, view.localOnly, 'writer'))
  const voices = view.voices.filter(c => c.kind === 'device' || c.kind === 'hosted')
    .map(c => choiceInfo(c, view.localOnly, 'voice'))
  const writer = writers.find(c => c.choice.id === view.writerId)
  const speaker = voice.mode === 'on' ? voices.find(c => c.choice.id === voice.voiceId) : undefined
  const writing = !writer ? (view.writerId ? 'Selected writer missing' : 'Choose a writer')
    : writer.choice.label + ' · ' + (writer.recheck
      ? 'The app checks this writer before sending.' : writer.blocked || writer.location)
  let sound = 'Text only'
  if (speaker?.recheck) {
    const failure = speaker.choice.availability.status === 'unknown' ? '' : speaker.blocked + ' · '
    sound = speaker.choice.label + ' · ' + failure + 'Replies may play aloud after a check.'
  } else if (speaker) {
    sound = speaker.blocked ? speaker.blocked + ' · Text only' : speaker.choice.label + ' · ' + speaker.location
  } else if (voice.mode === 'on') sound = 'Voice missing · Text only'
  return { writers, voices, writer, speaker, writing, sound }
}

function size(bytes: number) {
  if (bytes < 1000) return bytes + ' B'
  if (bytes < 1e6) return Math.ceil(bytes / 1e3) + ' KB'
  if (bytes < 1e9) return Math.ceil(bytes / 1e6) + ' MB'
  return +(bytes / 1e9).toFixed(2) + ' GB'
}

function description(choice: Choice) {
  const { availability: info, offer, signIn } = choice
  const rows: string[] = []
  if (choice.kind === 'device') {
    rows.push(info.hardware || 'Hardware requirements unknown')
    rows.push(info.storageBytes === undefined ? 'Storage unknown' : size(info.storageBytes) + ' storage')
    rows.push(info.downloadBytes === undefined ? 'Download size unknown'
      : info.downloadBytes ? size(info.downloadBytes) + ' setup download' : 'No download')
    rows.push(info.status === 'ready' && info.offline ? 'Prepared for offline use' : 'Offline use unverified')
  }
  if (offer) {
    rows.push(offer.seller, offer.price, offer.billing, offer.allowance || 'Allowance unspecified',
      offer.renewal || (offer.billing === 'subscription' ? 'Renewal unspecified' : 'No renewal'))
  }
  if (signIn) rows.push('Before connecting, sign in with ' + signIn)
  return rows.join(' · ')
}

export function SetupView(root: HTMLElement, dispatch: Dispatch) {
  const doc = root.ownerDocument
  let current: HostView | undefined
  let disposed = false
  let busy = false
  const expanded = new Set<string>(['device'])
  const pages = new Map<string, number>()

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
    const element = doc.createElement(tag)
    element.textContent = text
    if (className) element.className = className
    return element
  }

  function draw(view: HostView) {
    const wrapper = el('div', '', 'setup')
    const status = el('p', '', 'setup-status')
    status.setAttribute('role', 'status')
    const choices = setupChoices(view)

    function control(text: string, intent: Intent, disabled = false) {
      const item = button(doc, text, () => {
        if (disposed || current !== view || (busy && intent.type !== 'localOnly') || !root.contains(item)) return
        busy = true
        wrapper.setAttribute('aria-busy', 'true')
        status.textContent = 'Working…'
        try {
          dispatch({ ...intent, revision: view.revision, id: crypto.randomUUID() })
        } catch {
          busy = false
          wrapper.removeAttribute('aria-busy')
          status.textContent = 'Could not reach the app. Try again.'
        }
      })
      item.disabled = disabled
      item.dataset.focus = JSON.stringify(intent)
      return item
    }

    const welcome = view.entry === 'welcome'
    const intro = el('header', '', 'setup-intro')
    const text = el('div')
    const name = view.character.name
    text.append(el('h1', 'Meet ' + name), el('p', view.character.role),
      el('blockquote', '“' + view.character.opening + '”'))
    const resume = view.scene && deriveEntry(view.scene, view.recovery ?? { state: 'none' }) === 'returning'
    const importSetup = control('Import a setup', { type: 'previewSetup' })
    function action(label: string, intent: Intent, note?: string, primary = true) {
      const row = el('div', '', 'welcome-action')
      const item = control(label, intent)
      // "Chat" and "Check again" share an action, but a new result must be announced first.
      item.dataset.focus = (view.local?.state ?? 'idle') + '-' + item.dataset.focus
      if (primary) item.className = 'primary'
      row.append(item)
      if (note) {
        const hint = el('small', note)
        hint.id = 'welcome-about-' + intent.type
        item.setAttribute('aria-describedby', hint.id)
        row.append(hint)
      }
      text.append(row)
    }

    function firstVisit() {
      intro.classList.add('welcome')
      const local = view.local
      if (local && local.state !== 'idle') intro.classList.add('welcome-step')
      const heading = (label: string) => {
        const next = el('h2', label)
        next.tabIndex = -1
        next.dataset.focus = 'step-' + local?.state
        text.append(next)
      }
      const retry = () => action('Check again', { type: 'checkText' })
      switch (local?.state) {
        case 'checking':
          heading('Checking Ollama on this PC…')
          action('Cancel check', { type: 'stop' }, undefined, false)
          break
        case 'choose': {
          const ids = new Set(local.choiceIds)
          const available = choices.writers.filter(({ choice, blocked }) =>
            ids.has(choice.id) && choice.kind === 'device' && choice.availability.offline
            && !blocked && choice.availability.destination.kind === 'device')
          if (!available.length) {
            heading('These models are no longer available.')
            retry()
            break
          }
          heading('Which model should reply?')
          text.append(el('p', 'Ollama on this PC will receive your message, character and approved facts when you send.'))
          const list = el('div', '', 'welcome-choices')
          for (const { choice } of available) {
            list.append(control('Use ' + choice.label, { type: 'selectWriter', choiceId: choice.id }))
          }
          text.append(list)
          break
        }
        case 'missing': case 'failed':
          heading(local.reason)
          text.append(el('p', local.remedy))
          if (local.setup) {
            action('Review setup', { type: 'reviewSetup', offerId: local.setup.offerId }, local.setup.name)
            action('Check again', { type: 'checkText' }, undefined, false)
          } else retry()
          action('Manual setup', { type: 'navigate', screen: 'setup' }, undefined, false)
          break
        case 'consent': {
          const setup = local.setup
          heading('Set up ' + setup.name + '?')
          text.append(el('p', setup.note), el('small', 'From ' + setup.source),
            el('small', 'Download ' + setup.downloadBytes.toLocaleString() + ' bytes'),
            el('small', 'Space needed ' + setup.storageBytes.toLocaleString() + ' bytes'),
            el('small', 'Save in ' + setup.location))
          action('Set up on this PC', { type: 'approveSetup', offerId: setup.offerId })
          for (const other of view.alternatives ?? []) {
            if (other.offerId !== setup.offerId) action('Review ' + other.name, { type: 'reviewSetup', offerId: other.offerId }, undefined, false)
          }
          action('Manual setup', { type: 'navigate', screen: 'setup' }, undefined, false)
          break
        }
        case 'installing':
          heading('Setting up this PC')
          status.textContent = local.progress
          text.append(status)
          action('Cancel setup', { type: 'cancelSetup', operationId: local.operationId }, undefined, false)
          break
        case 'ready': {
          const model = view.writers.find(item => item.id === local.choiceId)
          if (model) {
            heading(model.label)
            text.append(el('p', local.sharing))
            action('Ready to chat', { type: 'navigate', screen: 'chat' })
          } else retry()
          break
        }
        default:
          if (resume) action('Resume', { type: 'navigate', screen: 'chat' })
          else action('Chat on this PC', { type: 'checkText' },
            'Checks Ollama for a model. Use a trusted service with cloud features off.')
      }
      if (resume && local && ['missing', 'failed', 'choose'].includes(local.state)) {
        action('Back to conversation', { type: 'navigate', screen: 'chat' }, undefined, false)
      }
      action('Try a sample', { type: 'sample' }, 'Scripted preview · Never saved', false)
    }

    if (welcome) firstVisit()
    else {
      const sample = control('Try a sample', { type: 'sample' })
      const actions = el('div', '', 'setup-actions')
      sample.className = 'primary'
      actions.append(sample, importSetup)
      if (resume) actions.append(control('Resume', { type: 'navigate', screen: 'chat' }))
      text.append(actions, el('small', 'Scripted preview · No account, payment or saved messages.'))
    }
    intro.append(portrait(doc, name), text)
    wrapper.append(intro)
    if (!status.parentElement) wrapper.append(status)

    function option(item: ReturnType<typeof choiceInfo>, voice: boolean) {
      const { choice, location, blocked, needsApproval } = item
      const selected = (voice ? choices.speaker : choices.writer) === item
      const line = el('div', '', 'setup-option')
      const info = el('div')
      info.append(el('strong', choice.label), el('small', location))
      const detail = description(choice)
      if (detail) info.append(el('small', detail))
      if (blocked) info.append(el('p', blocked, 'setup-warning'))
      else if (needsApproval) {
        if (choice.id === manualStoryId) info.append(el('small', manualHelp))
        info.append(el('small', 'Requires your approval'))
      } else if (choice.availability.reason) info.append(el('small', choice.availability.reason))
      if (blocked && choice.availability.recovery) info.append(el('small', choice.availability.recovery))
      if (!selected && !blocked && choice.kind === 'device') {
        info.append(el('small', voice ? 'Choosing this voice lets it read a plain-text copy of each reply.'
          : 'Choosing this writer shares your next line, character, selected history and previously approved facts with it.'))
      }
      const controls = el('div', '', 'setup-actions')
      const select = control(selected ? 'Selected' : 'Choose', voice
        ? { type: 'selectVoice', voice: { mode: 'on', voiceId: choice.id } }
        : { type: 'selectWriter', choiceId: choice.id }, !!blocked || selected)
      select.setAttribute('aria-label', select.textContent + ' ' + choice.label)
      select.setAttribute('aria-pressed', String(selected))
      controls.append(select)
      if (voice && selected) controls.append(control('Test voice', { type: 'testVoice', voiceId: choice.id },
        !!blocked || needsApproval))
      if (choice.availability.status === 'needs-assets' && choice.availability.recovery
        && choice.availability.destination.kind === 'device') {
        controls.append(control('Retry setup', { type: 'retryInstall', choiceId: choice.id }))
      }
      line.append(info, controls)
      return line
    }

    function options(target: HTMLElement, group: typeof choices.writers, kind: string) {
      const pageSize = 5
      const last = Math.max(0, Math.ceil(group.length / pageSize) - 1)
      const page = Math.min(last, pages.get(kind) ?? 0)
      const start = page * pageSize
      for (const item of group.slice(start, start + pageSize)) target.append(option(item, kind === 'voice'))
      if (!last) return
      const paging = el('div', '', 'setup-actions')
      for (const step of [-1, 1]) {
        const move = button(doc, step === -1 ? 'Previous' : 'Next', () => {
          if (disposed || current !== view || busy || !root.contains(move)) return
          pages.set(kind, page + step)
          expanded.add(kind)
          preserveFocus(root, () => draw(view))
        })
        move.dataset.focus = kind + step
        move.disabled = page + step < 0 || page + step > last
        paging.append(move)
      }
      paging.append(el('small', 'Page ' + (page + 1) + ' of ' + (last + 1)))
      target.append(paging)
    }

    const columns = el('div', '', 'setup-columns')
    const writing = el('section')
    writing.append(el('h2', 'Who writes back?'))
    for (const [kind, title] of [['device', 'Run on this PC'], ['story', 'Use my story'], ['hosted', 'Set it up for me']]) {
      const box = el('details')
      const heading = el('summary', title)
      heading.dataset.focus = kind
      box.open = expanded.has(kind)
      box.ontoggle = () => {
        if (disposed || !root.contains(box)) return
        if (box.open) expanded.add(kind)
        else expanded.delete(kind)
      }
      box.append(heading)
      const group = choices.writers.filter(item => item.choice.kind === kind)
      if (kind === 'device') {
        box.append(el('p', 'Only check or choose local apps you trust. Turn off cloud features in those apps first.'))
        const local = el('div', '', 'setup-actions')
        local.append(control('Check this PC', { type: 'checkDevices' }), control('Import offline assets', { type: 'importAssets' }))
        box.append(local)
        const manual = el('div')
        manual.append(el('strong', 'Set up Ollama manually'),
          el('p', 'Use a trusted Ollama installation with cloud features off. Start the app or run ollama serve on this PC.'),
          el('p', 'Add a local GGUF chat model in Ollama. Check this PC again and choose the model. This build cannot download models for you.'))
        box.append(manual)
        if (view.managed) {
          const removal = el('details')
          removal.append(el('summary', 'Remove ' + view.managed.model),
            el('p', 'Stop the app-managed service and delete its model and runtime files. Your conversations stay on this PC.'),
            control('Remove local setup', { type: 'removeSetup', operationId: view.managed.operationId }))
          box.append(removal)
        }
      }
      options(box, group, kind)
      if (!group.some(item => !item.blocked)) {
        if (kind === 'story') {
          box.append(el('p', 'No available stories. You can copy and paste your next line into your story app yourself.'))
        } else if (!group.length) {
          box.append(el('p', kind === 'device' ? 'No local writer selected.' : 'Hosted setup is unavailable.'))
        }
      }
      writing.append(box)
    }

    const side = el('div', '', 'setup-side')
    const sound = el('section')
    const silent = control('Text only', { type: 'selectVoice', voice: { mode: 'off' } }, view.voice.mode === 'off')
    silent.setAttribute('aria-pressed', String(view.voice.mode === 'off'))
    sound.append(el('h2', 'Sound'), silent, control('Check voice and models', { type: 'checkDevices' }))
    sound.append(el('p', 'Hear reply checks Pocket TTS on this PC. Play once uses your PC speakers. Choosing a voice here plays future replies automatically.'),
      el('small', 'For dictation, use ALSA and a trusted offline whisper.cpp server on port 8178. Enable your microphone in chat. Hold to speak and review the draft before sending.'))
    options(sound, choices.voices, 'voice')
    if (!choices.voices.length) sound.append(el('p', 'Voice is optional. Your writer works without sound.'))
    const data = el('section', '', 'setup-data')
    const mode = control('Local only', { type: 'localOnly', enabled: !view.localOnly })
    mode.setAttribute('aria-pressed', String(view.localOnly))
    data.append(el('h2', 'Your next line'), el('p', choices.writing))
    if (choices.writer?.recheck) {
      data.append(el('small', 'If available, the writer can receive your line, character, selected history and approved facts.'))
    } else if (choices.writer && !choices.writer.blocked) {
      const { choice } = choices.writer
      data.append(el('small', choice.id === manualStoryId ? manualHelp
        : choice.kind === 'story' ? 'Only your new line goes to this story.'
          : 'The writer can receive your line, character, selected history and approved facts.'))
    }
    data.append(el('p', 'Speech · ' + choices.sound))
    if (choices.speaker?.recheck) data.append(el('small', 'If available, the voice receives the reply text.'))
    else if (choices.speaker && !choices.speaker.blocked) data.append(el('small', 'The voice receives the reply text.'))
    data.append(el('small', 'Drafts stay here. This PC stores a copy of the conversation.'),
      el('strong', 'Keep chat and voice on this PC'), mode,
      el('small', view.localOnly ? 'Remote chat and voice providers are blocked.' : 'Each remote provider needs permission.'))
    data.append(el('small', 'You can approve an AI separately for one module session. Phone access is separate.'),
      el('small', 'Stop all ends the current chat turn and any module session, disconnects your phone and blocks remote providers.'),
      control('Stop all', { type: 'localOnly', enabled: true }))
    side.append(sound, data)
    columns.append(writing, side)
    if (welcome) {
      const settings = el('details', '', 'welcome-settings')
      const summary = el('summary', 'Settings')
      summary.dataset.focus = 'settings'
      settings.open = root.querySelector<HTMLDetailsElement>('.welcome-settings')?.open ?? false
      settings.append(summary, importSetup, columns)
      wrapper.append(settings)
    } else wrapper.append(columns)
    root.replaceChildren(wrapper)
  }

  return {
    update(view: HostView) {
      if (disposed || (current && current.revision > view.revision)) return
      if (view.writerId && current?.writerId !== view.writerId) {
        const selected = view.writers.find(item => item.id === view.writerId)
        if (selected) expanded.add(selected.kind)
      }
      const welcome = view.entry === 'welcome'
      const entered = welcome && current?.entry !== 'welcome'
      const moved = current?.local?.state !== view.local?.state && root.contains(doc.activeElement)
      current = view
      busy = false
      preserveFocus(root, () => draw(view))
      if (welcome && (entered || moved) && !root.contains(doc.activeElement)) {
        const target = root.querySelector<HTMLElement>('.welcome h2, .welcome button')
        target?.focus({ preventScroll: entered })
      }
    },
    dispose() {
      disposed = true
      current = undefined
      root.replaceChildren()
    },
  }
}
