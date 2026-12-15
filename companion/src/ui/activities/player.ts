import type { ActivityMode, ActivityRoute, ActivitySnapshot, Fact, ModuleAction, RunView } from '../../contracts/index.ts'
import { field } from '../base/index.ts'

const modes = {
  active: 'Active · Frequent coaching',
  company: 'Company · Occasional reactions',
  quiet: 'Quiet · Only answer questions',
  review: 'Review · Save highlights for the end',
} as const

type Control = (label: string, key: string, action: () => ModuleAction) => HTMLButtonElement

function sharingSummary(routes: readonly ActivityRoute[]) {
  const descriptions = {
    capture: ['the selected source'], images: ['images'], facts: ['observations', 'module context'],
    questions: ['your questions', 'your optional goal'], research: ['reference notes'], persona: ['character details'],
    microphone: ['microphone audio'], voice: ['captions'], playback: ['audio'],
  }
  const shared = new Map<string, string[]>()
  for (const { operation, destination } of routes) {
    if (destination.kind !== 'remote') continue
    const name = destination.id === 'codex'
      ? 'Codex'
      : destination.id === 'claude'
        ? 'Claude Code'
        : destination.id === 'antigravity'
          ? 'Antigravity'
          : destination.id === 'heysimp'
            ? 'Your HeySimp account'
            : destination.id.startsWith('api:')
              ? 'API (' + destination.id.slice(4) + ')'
              : destination.id
    const fields = shared.get(name) ?? []
    fields.push(...descriptions[operation])
    shared.set(name, fields)
  }
  if (!shared.size) return 'Everything stays on this PC.'
  const list = new Intl.ListFormat('en')
  const lines = Array.from(shared, ([name, fields]) => name + ' can receive ' + list.format(fields) + '.')
  if (routes.some(r => r.operation === 'images') && routes.every(r => r.operation !== 'images' || r.destination.kind === 'device'))
    lines.push('Images stay on this PC.')
  return lines.join(' ')
}

function valueOf(text: string, prior: Fact | null, kind?:string) {
  if (!text.trim()) return null
  if (typeof prior === 'number' || kind === 'number' || kind === 'integer') return Number(text)
  if (typeof prior === 'boolean' || kind === 'boolean') return text.toLowerCase() === 'true'
  return text.trim()
}

function correctionFields(snapshot: ActivitySnapshot) {
  type Target = { label: string; value: Fact | null; field: string } |
    { label: string; value: string | null; row: string; slot: number }
  const targets: Target[] = []
  for (const [row, cards] of Object.entries(snapshot.rows)) {
    cards.forEach((value, i) => targets.push({ label: row + ' · Slot ' + (i + 1), value, row, slot: i + 1 }))
  }
  for (const [field, value] of Object.entries(snapshot.facts)) targets.push({ label: field, value, field })
  return targets
}

export function playerPanel(doc: Document) {
  let approvalId: string | undefined
  let goalText = ''
  let chosen: ActivityMode = 'company'
  let editing = ''
  let question = ''
  let index = 0
  let corrected = ''
  let cardDetails: HTMLDetailsElement | undefined
  let dataDetails: HTMLDetailsElement | undefined

  function el<K extends keyof HTMLElementTagNameMap>(name: K, text = '', className = '') {
    const node = doc.createElement(name)
    node.textContent = text
    node.className = className
    return node
  }

  function editor(run: RunView, control: Control) {
    const panel = el('form', '', 'module-editor')
    const snap = run.pinned ?? run.snapshot
    const { runId } = run
    if (!snap) {
      panel.append(el('p', 'Wait for a stable observation, then try again.'),
        control('Cancel', 'close', () => ({ type: 'closePanel', runId })))
      return panel
    }
    const ref = { runId, snapshotId: snap.snapshotId, revision: snap.revision }
    const key = JSON.stringify([runId, run.panel, snap.snapshotId, snap.revision])
    if (key !== editing) {
      editing = key
      question = run.question ?? ''
      index = 0
      corrected = ''
    }
    const actions = el('div', '', 'module-actions')
    const close = control('Cancel', 'close', () => ({ type: 'closePanel', runId }))
    panel.onkeydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); close.click() }
    }
    const previous = snap.snapshotId !== run.snapshot?.snapshotId
    panel.append(el('strong', (previous ? 'Previous observation' : 'This observation') + ' · Revision ' + snap.revision))
    function submit(button: HTMLButtonElement) {
      actions.append(button, close)
      panel.onsubmit = event => { event.preventDefault(); button.click() }
    }
    if (run.panel === 'ask') {
      const input = el('input')
      input.type = 'text'
      input.maxLength = 1000
      input.dataset.focus = 'module-question'
      input.value = question
      const send = control('Send question', 'send', () => ({ ...ref, type: 'ask', question: input.value.trim() }))
      send.className = 'primary'
      input.readOnly = !!run.busy
      send.disabled = !!run.busy || !question.trim()
      input.oninput = () => { question = input.value; send.disabled = !question.trim() }
      panel.append(field('Ask about this', input))
      if (run.canChoosePicture && snap.facts.phase === 'recruit') {
        panel.append(el('small', 'If you know the other Tavern tiers, include them in your question. Try “Level? Rival tiers 4,4,4,4,4,3,?”'))
      }
      submit(send)
    } else {
      const targets = correctionFields(snap)
      const picker = el('select')
      picker.dataset.focus = 'module-target'
      for (const target of targets) {
        const option = el('option', target.label + ' · ' + (target.value ?? 'Unknown'))
        option.value = String(picker.length)
        picker.append(option)
      }
      const value = el('input')
      value.dataset.focus = 'module-value'
      value.maxLength = 120
      const save = control('Save correction', 'save', () => {
        const target = targets[index]
        if ('row' in target) {
          return { ...ref, type: 'correct', row: target.row, slot: target.slot, value: corrected.trim() || null }
        }
        return { ...ref, type: 'correctFact', field: target.field, value: valueOf(corrected, target.value, run.fieldTypes?.[target.field]) }
      })
      save.className = 'primary'
      const validate = () => {
        const target = targets[index]
        const kind = target && 'field' in target && run.fieldTypes?.[target.field]
        const valid = !!target && (!corrected.trim()
          || (typeof target.value === 'number' || kind === 'integer' || kind === 'number' ? Number.isFinite(Number(corrected))
            : typeof target.value !== 'boolean' && kind !== 'boolean' || /^(true|false)$/i.test(corrected)))
        save.disabled = !valid
        value.setAttribute('aria-invalid', String(!valid))
      }
      value.oninput = () => { corrected = value.value; validate() }
      picker.onchange = () => { index = picker.selectedIndex; corrected = value.value = ''; validate() }
      picker.selectedIndex = index
      value.value = corrected
      validate()
      panel.append(field('What changed?', picker), field('Corrected value', value),
        el('small', 'Leave empty to mark unknown. Use true or false for a yes or no value.'))
      submit(save)
    }
    panel.append(actions)
    return panel
  }

  function clear() {
    approvalId = undefined
    cardDetails = undefined
    dataDetails = undefined
    goalText = question = corrected = editing = ''
    index = 0
  }

  function draw(run: RunView, control: Control, send: (action: ModuleAction) => void) {
    const { runId, status } = run
    if (approvalId !== runId) {
      clear()
      approvalId = runId
      goalText = run.goal ?? ''
      chosen = run.mode
    }
    if (!run.panel) editing = question = corrected = ''
    const panel = el('section', '', 'module-run')
    const head = el('div', '', 'module-head')
    const label = {
      pending: 'Review access', running: run.input === 'image' ? 'Picture review' : run.input === 'sample' ? (run.routes?.length ? 'Sample observations' : 'Scripted replay') : 'Watching',
      review: 'Review · Source off', stopped: 'Stopped', unconfirmed: 'Stop unconfirmed',
    }[status]
    const tag = el('strong', label, 'module-kicker')
    tag.setAttribute('role', 'status')
    if (status === 'pending') {
      tag.tabIndex = -1
      tag.dataset.focus = 'module-approval'
    }
    head.append(tag, el('span', run.source))
    panel.append(head)
    if (status === 'stopped') {
      if (run.reason) panel.append(el('p', run.reason))
      clear()
      return panel
    }
    if (status === 'unconfirmed') {
      if (run.disconnected) {
        panel.append(el('p', 'Your AI agent disconnected. Local access ended. Start a new activity to reconnect.'))
      } else {
        panel.append(el('p', 'Local access ended. The other service has not confirmed that it stopped.'),
          control('Retry Stop', 'retry', () => ({ type: 'retry', runId })))
      }
      panel.append(control('Dismiss warning', 'dismiss', () => ({ type: 'dismissStop', runId })))
      clear()
      return panel
    }
    const mode = el('select')
    mode.dataset.focus = 'module-mode'
    for (const [key, label] of Object.entries(modes)) {
      const option = el('option', label)
      option.value = key
      mode.append(option)
    }
    mode.value = status === 'pending' ? chosen : run.mode
    const actions = el('div', '', 'module-actions')
    const routes = el('div', '', 'module-routes')
    for (const route of run.routes ?? []) {
      routes.append(el('p', route.operation + ' → ' + route.destination.id + ' (' + route.destination.kind + ')' +
        (route.fields.length ? ' · ' + route.fields.join(', ') : '')))
    }
    if (status === 'pending') {
      const goal = el('input')
      goal.maxLength = 300
      goal.value = goalText
      goal.dataset.focus = 'module-goal'
      goal.oninput = () => { goalText = goal.value }
      mode.onchange = () => { chosen = mode.value as ActivityMode }
      const startLabel = run.input === 'connector'
        ? 'Start connector'
        : run.input === 'window'
          ? 'Start watching'
          : run.input === 'image'
            ? 'Analyze screenshot'
            : 'Start replay'
      const allow = control(startLabel, 'allow', () => ({ type: 'allow', runId, goal: goal.value, mode: chosen }))
      allow.className = 'primary'
      allow.disabled = run.routes?.some(r => r.destination.kind === 'unknown') ||
        (run.input !== 'sample' && !run.routes?.length)
      if (allow.disabled) panel.append(el('p', 'This source or provider is unavailable. Decline and try a replay.'))
      else if (run.routes?.length) panel.append(el('p', sharingSummary(run.routes)))
      else panel.append(el('p', 'This scripted replay uses no screen or microphone.'))
      if (run.limits) panel.append(el('small', run.limits))
      if (run.routes?.length) {
        const details = el('details')
        details.open = dataDetails?.open ?? false
        dataDetails = details
        const summary = el('summary', 'Data details')
        summary.dataset.focus = 'module-data'
        details.append(summary, routes)
        panel.append(details)
      }
      actions.append(allow, control('Decline', 'decline', () => ({ type: 'decline', runId })))
      panel.append(field('Your goal (optional)', goal), field('Commentary', mode), actions)
      return panel
    }
    dataDetails = undefined
    if (run.limits) routes.append(el('p', run.limits))
    const stop = control('Stop', 'stop', () => ({ type: 'stop', runId }))
    stop.className = 'library-destructive'
    head.append(stop)
    mode.onchange = () => {
      if (panel.isConnected) send({ type: 'mode', runId, mode: mode.value as ActivityMode })
    }
    if (run.adviserLabel || typeof run.framesRead === 'number') {
      const bits = [
        run.adviserLabel ? 'Adviser · ' + run.adviserLabel : '',
        typeof run.framesRead === 'number' && run.framesRead > 0 ? run.framesRead + (run.framesRead === 1 ? ' frame read' : ' frames read') : '',
        run.busy ? 'Thinking…' : '',
      ].filter(Boolean)
      if (bits.length) panel.append(el('small', bits.join(' · '), 'module-telemetry'))
    }
    if (run.goal) panel.append(el('small', 'Your goal · ' + run.goal))
    const snapshot = run.snapshot
    if (run.caption) {
      const reply = el('blockquote', run.caption, 'module-caption')
      reply.setAttribute('aria-live', 'polite')
      panel.append(reply)
    }
    if (snapshot) {
      const board = el('div', '', 'module-board')
      for (const [field, value] of Object.entries(snapshot.facts)) {
        if (run.notes && value == null) continue
        const cell = el('span', field + ' ')
        cell.append(el('strong', String(value ?? 'Unknown')))
        board.append(cell)
      }
      panel.append(board)
      for (const [name, row] of Object.entries(snapshot.rows)) {
        const strip = el('div', '', 'module-row')
        strip.append(el('strong', name))
        if (!row.length) strip.append(el('span', 'Empty'))
        row.forEach((card, i) => strip.append(el('span', (i + 1) + ' · ' + (card ?? 'Unknown'), card ? '' : 'unknown')))
        panel.append(strip)
      }
    }
    if (snapshot && run.lastSeen && Object.keys(run.lastSeen).length) {
      const prior = el('details')
      prior.append(el('summary', 'Last seen · No longer visible'))
      for (const [name, slots] of Object.entries(run.lastSeen)) {
        prior.append(el('p', name + ' · ' + (slots.map((slot, i) => (i + 1) + ' ' + (slot ?? 'Unknown')).join(' · ') || 'Empty')))
      }
      panel.append(prior)
    }
    if (!snapshot) cardDetails = undefined
    if (snapshot && run.notes?.length) {
      const details = el('details')
      details.open = cardDetails?.open ?? false
      cardDetails = details
      details.append(el('summary', 'Reference notes'))
      for (const note of run.notes) details.append(el('p', note))
      panel.append(details)
    }
    if (run.reason || run.busy) panel.append(el('p', run.busy ? 'Waiting for a reply…' : run.reason))
    if (status === 'review') {
      panel.append(el('small','Review questions use only the readings here. Models, recording and speech are off.'))
      if (!run.highlights?.length) panel.append(el('p', 'No highlights to review.'))
      for (const note of run.references ?? []) panel.append(el('p', note))
      for (const line of run.highlights ?? []) panel.append(el('blockquote', line, 'module-caption'))
    }
    if (status === 'running' && run.canChoosePicture && !run.panel) {
      const next = control('Choose next picture', 'next', () => ({ type: 'next', runId }))
      next.className = 'primary'
      actions.append(next)
    }
    if (status === 'running' && run.input === 'sample') {
      const next = control('Next step', 'next', () => ({ type: 'next', runId }))
      next.className = 'primary'
      if (run.total !== undefined) {
        next.disabled = (run.step ?? 0) >= run.total
        actions.append(el('small', (run.step ?? 0) + ' of ' + run.total))
      }
      actions.append(next)
    }
    if (!run.panel) {
      const ask = control('Ask about this', 'ask', () => ({ type: 'askOpen', runId }))
      const correct = control('Correct', 'correct', () => ({ type: 'correctOpen', runId }))
      ask.disabled = correct.disabled = !snapshot
      actions.append(ask, correct)
    }
    if (run.captionsOnly) actions.append(el('small', 'Captions only'))
    else actions.append(control(run.muted ? 'Unmute' : 'Mute', 'mute', () => ({ type: 'mute', runId, muted: !run.muted })))
    if (status === 'running') {
      mode.setAttribute('aria-label', 'Commentary')
      actions.append(mode, control('Finish', 'finish', () => ({ type: 'finish', runId })))
    }
    panel.append(actions)
    if (run.panel) panel.append(editor(run, control))
    if (status === 'running') {
      const access = el('details')
      access.append(el('summary', 'Access and limits'), routes,
        control('Revoke access', 'revoke', () => ({ type: 'revoke', runId })))
      panel.append(access)
    }
    return panel
  }
  return { draw, clear }
}
