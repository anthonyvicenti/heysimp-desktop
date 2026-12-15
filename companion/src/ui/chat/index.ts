import type { Dispatch, HostView, Intent, TurnEvent } from '../../contracts/index.ts'
import { button, field, preserveFocus } from '../base/index.ts'
import { dictationControls } from './dictation.ts'

const page = 40

function problem(reason?: string) {
  switch (reason) {
    case 'over-budget': return 'Shorten the message or the character notes.'
    case 'local-only': return 'This connection would send text off this PC.'
    case 'unavailable': return 'Check the selected provider in setup.'
    case 'draft-failed': return 'Could not save your line. Keep a copy.'
    case 'timeout': return 'The provider took too long.'
    case 'output-lost': return 'The selected audio output disconnected.'
    case 'output-stop-unconfirmed': return 'The output did not confirm Stop.'
    case 'invalid-audio': return 'The voice returned unusable audio.'
    case 'empty': return 'The writer returned an empty reply.'
    default: return 'Review your connection and permissions in setup.'
  }
}

function liveTurn(view: HostView) {
  const { turn, scene } = view
  if (!turn || !scene || turn.ref.sceneId !== scene.id) return
  if (turn.ref.generation === scene.generation || turn.stage === 'stopped') return turn
}

function progress(turn?: TurnEvent) {
  switch (turn?.stage) {
    case 'draft': return 'Preparing your line…'
    case 'writing': return 'Writing…'
    case 'saved': return 'Saved on this PC'
    case 'synthesizing': return 'Preparing speech…'
    case 'playing': return 'Reading aloud…'
    case 'stopped': return 'Stopped'
    case 'speech-failed': return 'Text saved. Sound unavailable. ' + problem(turn.reason)
    case 'failed': return problem(turn.reason)
    default: return ''
  }
}

interface Pending {
  text: string
  reply?: string
  message?: string
  action?: 'retrySend' | 'retrySave' | 'checkSession'
  turnId: string
}

function pendingLine(view: HostView, turn?: TurnEvent): Pending | undefined {
  const { recovery, scene } = view
  if (!scene) return
  const recovered = recovery && recovery.state !== 'none' && recovery.state !== 'committed'
    && recovery.ref.sceneId === scene.id ? recovery : undefined
  if (turn?.stage === 'writing' || turn?.stage === 'draft') {
    return { text: turn.text, turnId: turn.ref.turnId }
  }
  if (turn?.stage === 'unsaved' || turn?.stage === 'staged' || recovered?.state === 'staged') {
    const staged = recovered?.state === 'staged' ? recovered : turn
    if (!staged) return
    return {
      text: staged.text, turnId: staged.ref.turnId, reply: staged.reply, action: 'retrySave',
      message: turn?.stage === 'unsaved'
        ? 'Unsaved reply. Copy it before closing or it may be lost.'
        : 'Reply held on this PC. Retry saving to add it to the scene.',
    }
  }
  if (turn?.stage === 'uncertain' || recovered?.state === 'uncertain') {
    const uncertain = recovered ?? turn
    if (!uncertain) return
    return { text: uncertain.text, turnId: uncertain.ref.turnId, action: 'checkSession',
      message: 'Delivery is uncertain. Check before sending again.' }
  }
  if (recovered?.state === 'draft') {
    const message = scene.writer?.destination.kind === 'device' && scene.writer.id.startsWith('ollama:')
      ? 'Not sent. Start Ollama with your selected model, then retry.' : 'Not sent.'
    return { text: recovered.text, turnId: recovered.ref.turnId, action: 'retrySend', message }
  }
  if (turn?.stage === 'failed') return { text: turn.text, turnId: turn.ref.turnId }
  if (turn?.reply && turn.stage === 'saved' && !scene.exchanges.some(pair => pair.turnId === turn.ref.turnId)) {
    return { text: turn.text, turnId: turn.ref.turnId, reply: turn.reply }
  }
}

function firstOffer(view: HostView) {
  const { local, scene } = view
  if (view.sample || !scene || scene.exchanges.length || scene.writer || view.writerId || local?.state !== 'ready') return
  const writer = view.writers.find(item => item.id === local.choiceId)
  if (writer?.kind !== 'device' || writer.availability.status !== 'ready' ||
      writer.availability.destination.kind !== 'device') return
  return { writer, local, sceneId: scene.id }
}

export function threadPresentation(view: HostView) {
  const sample = view.sample !== undefined
  const first = firstOffer(view)
  const writer = first?.writer ?? view.writers.find(choice => choice.id === view.writerId)
  const destination = writer?.availability.destination ?? view.scene?.writer?.destination
  const where = destination?.kind === 'device' ? 'On this PC'
    : destination?.kind === 'remote' ? 'Remote · ' + destination.id
    : view.scene?.writer?.destination.kind === 'device' ? 'On this PC · Needs a check' : 'Destination unknown'
  const turn = liveTurn(view)
  const pending = pendingLine(view, turn)
  const busy = view.speech?.state === 'checking' || turn && ['writing', 'draft', 'synthesizing', 'playing'].includes(turn.stage)
  const open = !!view.scene && (view.history === 'ready' || view.history === 'empty')
  const unbound = open && !sample && !first && !view.scene?.writer && !view.writerId
  const empty = open && !view.scene?.exchanges.length && !pending
  const iris = view.character.id === 'iris' && view.character.name === 'Iris' && /\bpaint\b/i.test(view.character.opening)
  const starters = empty && (sample || first || writer?.kind === 'device') && !busy
    ? iris || sample ? ['I brought blue paint', 'I brought red paint'] : ['Tell me about yourself', 'How was your day?']
    : []
  return {
    sample, first, open, unbound, empty, starters, turn, pending, busy: Boolean(busy),
    writer: sample ? 'Scripted preview · Never saved' : unbound ? 'No model selected'
      : (writer?.label ?? 'Choose a writer') + ' · ' + where,
    status: sample ? '' : progress(turn) || (!pending && view.scene?.exchanges.length ? 'Saved on this PC' : ''),
    audio: !sample && view.voice.mode === 'on',
  }
}

const actions = { retrySave: 'Retry saving', checkSession: 'Check session', retrySend: 'Retry sending' }

export function ChatView(root: HTMLElement, dispatch: Dispatch, stage?: HTMLElement) {
  const doc = root.ownerDocument
  function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = '') {
    const item = doc.createElement(tag)
    item.className = cls
    item.textContent = text
    return item
  }
  let current: HostView | undefined
  let disposed = false
  let full = false
  let localEdit = false
  let sending = false
  let stopped: string | undefined
  let start = 0
  let end = 0
  let announced = 0
  let blocked = true
  let dictating = false
  let editedWhileDictating = false
  function send(intent: Intent) {
    if (!disposed && current) dispatch({ ...intent, revision: current.revision, id: crypto.randomUUID() })
  }

  const layout = node('section', 'chat-layout')
  const profile = node('aside', 'chat-profile')
  const portrait = node('button', 'chat-portrait')
  portrait.type = 'button'
  portrait.onclick = () => send({ type: 'navigate', screen: 'character' })
  const name = node('h2', 'chat-name')
  const writer = node('p', 'chat-writer')
  const sceneName = node('p', 'chat-title')
  const edit = button(doc, 'Character', () => send({ type: 'navigate', screen: 'character' }))
  const close = button(doc, 'Close preview', () => send({ type: 'closeSample' }))
  const expand = button(doc, 'Full stage', () => setFull(!full))
  const profileActions = node('div', 'chat-tools')
  profileActions.append(edit, expand, close)
  const heading = node('div', 'chat-heading')
  heading.append(sceneName, name, writer, profileActions)
  if (stage) portrait.append(stage)
  profile.append(portrait, heading)

  const book = node('div', 'chat-book')
  const thread = node('div', 'chat-thread')
  thread.tabIndex = 0
  thread.setAttribute('role', 'region')
  thread.setAttribute('aria-label', 'Conversation')
  const status = node('div', 'chat-status')
  status.setAttribute('role', 'status')
  const live = node('div', 'chat-live')
  live.setAttribute('aria-live', 'polite')
  const mic = dictationControls(doc, send)
  const stop = button(doc, 'Stop', () => {
    if (!current) return
    if (dictating) return mic.cancel()
    stopped = current.turn?.ref.operationId
    stop.disabled = true
    status.textContent = 'Stopping…'
    send({ type: 'stop' })
  })
  stop.className = 'chat-stop'
  const controls = node('div', 'chat-controls')
  controls.append(status, stop)
  const options = node('div', 'chat-options')
  const hint = node('p', 'chat-note')
  const check = button(doc, 'Check again', () => {
    check.disabled = true
    send({ type: 'checkText' })
  })
  options.append(hint, check)
  const draft = node('textarea', 'chat-input')
  draft.rows = 2
  draft.placeholder = 'Write a line…'
  draft.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter')
  const submit = button(doc, 'Send', () => submitLine(draft.value))
  submit.className = 'primary'
  const composer = node('div', 'chat-compose')
  const composeActions = node('div', 'chat-compose-actions')
  composeActions.append(submit)
  composer.append(field('Your message', draft), composeActions)
  const suggestions = node('div', 'chat-suggestions')
  const starterButtons = [0, 1].map(index => {
    const starter = button(doc, '', () => {
      if (!suggestions.hidden && !draft.value) submitLine(starter.textContent ?? '')
    })
    starter.dataset.focus = 'starter-' + index
    return starter
  })
  suggestions.append(node('p', 'chat-note', 'Choose a reply to send'), ...starterButtons)
  book.append(thread, options, controls, composer, mic.tools, live)
  layout.append(profile, book)
  root.replaceChildren(layout)

  function setFull(value: boolean) {
    full = value
    layout.classList.toggle('chat-full', full)
    thread.hidden = full
    if (current) options.hidden = full || (current.sample === undefined && !threadPresentation(current).unbound)
    if (full) mic.cancel()
    mic.tools.hidden = full || !current?.speech?.dictation || !!current.sample
    composer.hidden = full
    expand.textContent = full ? 'Return to thread' : 'Full stage'
    expand.setAttribute('aria-expanded', String(full))
    if (stage && doc.defaultView) {
      stage.dispatchEvent(new doc.defaultView.CustomEvent('stage-mode', { detail: full ? 'large' : 'compact' }))
    }
    if (full) expand.focus()
    else draft.focus()
  }
  layout.onkeydown = event => {
    if (full && event.key === 'Escape') setFull(false)
    if (event.key === 'Escape') mic.cancel()
  }
  function ready() {
    submit.disabled = blocked || sending || !draft.value.trim()
    suggestions.hidden = blocked || sending || !!draft.value || !starterButtons[0].textContent
  }
  draft.oninput = () => {
    if (dictating) {
      editedWhileDictating = true
      mic.cancel()
    }
    localEdit = true
    ready()
    send({ type: 'draft', text: draft.value })
  }
  draft.onkeydown = event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault()
      submitLine(draft.value)
    }
  }
  function submitLine(text: string) {
    if (!current || disposed || blocked || sending || !text.trim()) return
    const first = firstOffer(current)
    sending = true
    localEdit = false
    // The first check holds A in the scene draft until the writer binding can be
    // validated. Later sends already have a durable turn row and can accept B.
    draft.readOnly = !!first
    draft.value = ''
    ready()
    const immediate = line('You', text, true)
    thread.append(immediate)
    thread.scrollTop = thread.scrollHeight
    status.textContent = first ? 'Checking the selected model…' : 'Sending…'
    if (first) {
      controls.hidden = false
      stop.hidden = stop.disabled = false
    }
    draft.focus()
    if (first) send({ type: 'firstSend', sceneId: first.sceneId, choiceId: first.local.choiceId,
      offerId: first.local.offerId, text })
    else send({ type: 'send', text })
  }
  function line(speaker: string, text: string, mine = false) {
    const group = node('section', mine ? 'chat-line chat-mine' : 'chat-line')
    group.append(node('h3', 'chat-speaker', speaker), node('p', 'chat-prose', text))
    return group
  }
  function older() {
    if (!current || disposed) return
    if (start > 0) {
      end = start + 1
      start = Math.max(0, end - page)
      drawThread(current, false)
    } else if (current.hasOlder) send({ type: 'older' })
  }
  function newer() {
    if (!current || disposed) return
    start = Math.max(0, end - 1)
    end = Math.min(start + page, current.scene?.exchanges.length ?? 0)
    drawThread(current, false)
  }

  function addSpeech(reply: HTMLElement, view: HostView, turnId: string, busy: boolean) {
    const { speech } = view
    const offered = speech?.turnId === turnId && speech.state === 'ready' ? speech.voiceId : undefined
    const play = button(doc, !speech ? 'Read aloud' : offered ? 'Play once' : 'Hear reply', () => {
      play.disabled = true
      if (offered) send({ type: 'playOnce', turnId, voiceId: offered })
      else send({ type: speech ? 'hearReply' : 'replay', turnId })
    })
    if (speech && !offered && view.voice.mode === 'on') play.setAttribute('aria-label', 'Read aloud')
    play.dataset.focus = 'read-' + turnId
    play.className = 'chat-read'
    play.disabled = busy || dictating || speech?.state === 'checking' || (!speech && view.voice.mode !== 'on')
    if (!speech && view.voice.mode !== 'on') play.title = 'Choose a voice in setup first.'
    if (speech?.turnId === turnId) {
      const note = speech.state === 'checking' ? 'Checking for a voice on this PC…' : speech.guidance
      if (note) reply.append(node('p', 'chat-note', note))
    }
    reply.append(play)
  }

  function drawThread(view: HostView, follow: boolean) {
    const model = threadPresentation(view)
    const scene = view.scene
    const top = thread.scrollTop
    const edge = thread.getBoundingClientRect().top
    const anchor = [...thread.querySelectorAll<HTMLElement>('[data-turn]')]
      .find(row => row.getBoundingClientRect().bottom > edge)
    const anchorTop = anchor?.getBoundingClientRect().top
    preserveFocus(thread, () => {
      thread.replaceChildren()
      if (view.history === 'loading') {
        thread.append(node('p', 'chat-note', 'Loading conversation…'))
        return
      }
      if (!scene || view.history === 'unavailable') {
        const warning = node('p', 'chat-note', 'Conversation unavailable. Your history could not be loaded.')
        warning.setAttribute('role', 'alert')
        thread.append(warning, button(doc, 'Retry', () => send({ type: 'retryOpen' })))
        return
      }
      if (start || view.hasOlder) thread.append(button(doc, 'Earlier lines', older))
      if (view.history === 'empty' && !scene.exchanges.length) {
        thread.append(line(view.character.name, view.character.opening || 'Ready for your first line.'))
        if (model.first) thread.append(node('p', 'chat-sharing', model.first.local.sharing))
        if (model.starters.length) thread.append(suggestions)
      }
      for (const pair of scene.exchanges.slice(start, end)) {
        const entry = node('article', 'chat-pair')
        entry.dataset.turn = pair.turnId
        const reply = line(pair.speaker, pair.assistant)
        if (!model.sample) addSpeech(reply, view, pair.turnId, model.busy)
        entry.append(line('You', pair.user, true), reply)
        thread.append(entry)
      }
      if (end < scene.exchanges.length) {
        thread.append(button(doc, 'Newer lines', newer))
      } else if (model.pending) {
        const { text, reply, message, action, turnId } = model.pending
        thread.append(line('You', text, true))
        if (reply) {
          const answer = line(view.character.name, reply)
          thread.append(answer)
          if (action === 'retrySave') {
            const copy = button(doc, 'Copy reply', async () => {
              try {
                await doc.defaultView!.navigator.clipboard.writeText(reply)
                copy.textContent = 'Copied'
              } catch {
                const range = doc.createRange()
                range.selectNodeContents(answer.querySelector('p')!)
                const selection = doc.getSelection()
                selection?.removeAllRanges()
                selection?.addRange(range)
                copy.textContent = 'Selected · press Ctrl+C'
              }
            })
            thread.append(copy)
          }
        }
        if (message) thread.append(node('p', 'chat-note', message))
        if (action === 'retrySend' && scene.writer?.id.startsWith('ollama:')) {
          thread.append(button(doc, 'Open setup', () => send({ type: 'navigate', screen: 'setup' })))
        }
        if (action) {
          const retry = button(doc, actions[action], () => {
            retry.disabled = true
            send({ type: action, turnId })
          })
          retry.dataset.focus = action
          if (action === 'checkSession' && view.entry) {
            retry.textContent = 'Check delivery'
            retry.setAttribute('aria-label', 'Check session')
          }
          thread.append(retry)
        }
      }
    })
    if (follow) thread.scrollTop = thread.scrollHeight
    else {
      const retained = anchor && [...thread.querySelectorAll<HTMLElement>('[data-turn]')]
        .find(row => row.dataset.turn === anchor.dataset.turn)
      thread.scrollTop = retained && anchorTop !== undefined
        ? top + retained.getBoundingClientRect().top - anchorTop : top
    }
  }

  function update(next: HostView) {
    if (disposed || (current && current.revision >= next.revision)) return
    const changed = current?.scene?.id !== next.scene?.id || !current || !!current.sample !== !!next.sample
    const transcript = !editedWhileDictating && current?.speech?.dictation === 'transcribing'
      && next.speech?.dictation === 'ready'
    const old = current?.scene?.exchanges ?? []
    const pairs = next.scene?.exchanges ?? []
    const follow = changed || (end >= old.length && thread.scrollHeight - thread.clientHeight - thread.scrollTop < 64)
    const late = stopped && next.turn?.ref.operationId === stopped
      && (next.turn.stage === 'playing' || next.turn.stage === 'synthesizing')
    const view = late ? { ...next, turn: undefined } : next
    current = view
    const model = threadPresentation(view)
    if (changed) {
      stopped = undefined
      localEdit = false
      announced = pairs.at(-1)?.sequence ?? 0
      live.textContent = ''
      if (full) setFull(false)
    }
    sending = false
    if (follow) {
      end = pairs.length
      start = Math.max(0, end - page)
    } else {
      const first = pairs.findIndex(item => item.turnId === old[start]?.turnId)
      start = Math.max(0, first > 0 && start === 0 ? first - page + 1 : first)
      end = Math.min(pairs.length, start + page)
    }
    sceneName.textContent = view.scene?.title ?? 'Conversation'
    name.textContent = view.character.name
    writer.textContent = model.writer
    if (!stage) portrait.textContent = Array.from(view.character.name)[0] ?? '✦'
    portrait.disabled = model.sample
    portrait.setAttribute('aria-label', model.sample ? view.character.name : 'Edit ' + view.character.name)
    edit.hidden = model.sample
    close.hidden = !model.sample
    options.hidden = full || (!model.sample && !model.unbound)
    const checking = view.local?.state === 'checking'
    check.textContent = model.sample ? 'Start a real chat' : 'Check again'
    check.disabled = checking || model.busy
    hint.textContent = checking ? 'Checking this PC…'
      : view.local?.state === 'installing' ? view.local.progress
      : model.sample && view.local?.state === 'ready' ? 'Ready to chat'
      : 'Checks Ollama on this PC. Only continue if you trust it to work offline.'
    layout.classList.toggle('chat-empty', model.empty)
    dictating = mic.update(view, model.busy, model.open && !model.sample && !full)
    if (!dictating) editedWhileDictating = false
    status.textContent = late ? 'Stopped' : dictating ? 'Review before sending.' : model.status
    stop.disabled = !model.busy && !dictating
    stop.hidden = model.sample || stop.disabled
    controls.hidden = !status.textContent && stop.hidden
    blocked = !model.open || model.unbound || model.busy || dictating || model.pending?.action === 'retrySave'
    draft.readOnly = false
    draft.disabled = !model.open
    if (!localEdit || transcript) draft.value = view.scene?.draft ?? ''
    starterButtons.forEach((item, index) => { item.textContent = model.starters[index] ?? '' })
    ready()
    drawThread(view, follow)
    if (changed && model.open && !full && !doc.querySelector('dialog[open]')) {
      const target = suggestions.hidden ? draft : starterButtons[0]
      target.focus({ preventScroll: true })
      if (!suggestions.hidden) thread.scrollTop = 0
    }
    const last = pairs.at(-1)
    if (last && last.sequence > announced) {
      live.textContent = last.speaker + ' — ' + last.assistant
      announced = last.sequence
    }
  }
  return {
    update,
    dispose() {
      mic.dispose()
      disposed = true
      current = undefined
      layout.onkeydown = draft.oninput = draft.onkeydown = null
      layout.remove()
    },
  }
}
