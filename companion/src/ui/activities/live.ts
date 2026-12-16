import type { Intent } from '../../contracts/index.ts'
import type { LiveAction, LiveView } from '../../contracts/live.ts'
import { button, field } from '../base/index.ts'
import { connectionStep } from './connection.ts'

export function liveControls(doc: Document) {
  const connection = connectionStep(doc)
  let expanded = false
  let model = ''
  let speech = false
  let persona = false
  let settingsKey = ''
  let settingsValues: Record<string, boolean | number | string> = {}

  function clear() {
    connection.clear()
    resetOptions()
  }
  function resetOptions() {
    expanded = false
    model = ''
    speech = persona = false
    settingsKey = ''
    settingsValues = {}
  }

  function draw(root: HTMLElement, view: LiveView, send: (action: Intent) => void) {
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
      const node = doc.createElement(tag)
      node.textContent = text
      if (className) node.className = className
      return node
    }
    function action(label: string, command: () => LiveAction) {
      const item = button(doc, label, () => {
        if (!item.disabled && item.isConnected) send({ type: 'live', action: command() })
      })
      item.dataset.focus = 'live-' + label
      item.disabled = view.waiting
      return item
    }
    function toggle(label: string, value: boolean, change: (value: boolean) => void) {
      const input = el('input')
      input.type = 'checkbox'
      input.checked = value
      input.onchange = () => change(input.checked)
      return field(label, input)
    }

    const back = action('Back to modules', () => ({ type: 'dismiss' }))
    back.disabled = false
    const header = el('div', '', 'module-head')
    const title = el('h2', view.title)
    title.tabIndex = -1
    title.dataset.focus = 'module-connection'
    header.append(title, back)
    root.append(header)

    const message = el('p', view.waiting ? 'One moment…' : (view.message ?? ''), 'module-notice')
    message.setAttribute('role', 'status')
    root.append(message)

    const { agent, byok } = view
    const ready = view.mode === 'local'
      ? !agent
      : view.mode === 'account'
        ? !agent
      : view.mode === 'byok'
        ? !!byok && !agent
        : view.mode === 'agent' && agent?.peer && agent.request && agent.status === 'pending'

    if (!ready) {
      resetOptions()
      connection.draw(root, view, action)
      return
    }
    connection.clear()

    const declaredSettings = view.connectorSettings ?? []
    const nextSettingsKey = (view.moduleId ?? '') + ':' + declaredSettings.map((s) => s.id).join(',')
    if (nextSettingsKey !== settingsKey) {
      settingsKey = nextSettingsKey
      settingsValues = {}
      for (const spec of declaredSettings) {
        if (spec.type === 'boolean') settingsValues[spec.id] = spec.default ?? false
        else if (spec.type === 'number') settingsValues[spec.id] = spec.default ?? spec.min ?? 0
        else if (spec.type === 'choice') settingsValues[spec.id] = spec.default ?? spec.values[0] ?? ''
        else settingsValues[spec.id] = spec.default ?? ''
      }
    }

    // Active AI connection banner
    const summary = el('div', '', 'module-head module-connection-info')
    const badgeLabel = agent
      ? 'Connected to ' + agent.client
      : view.mode === 'account'
        ? (view.account?.label || 'HeySimp account')
      : byok
        ? 'API · ' + byok.model + ' (' + byok.host + ')'
        : 'Offline · This PC'
    const badge = el('strong', badgeLabel)
    badge.setAttribute('role', 'status')
    summary.append(badge, action(agent ? 'Disconnect' : 'Change AI', () => ({ type: 'disconnect' })))
    root.append(summary)

    // Optional Advanced options (local Ollama override, voice, persona)
    const advanced = el('details', '', 'module-options')
    const expand = el('summary', 'Advanced options')
    expand.dataset.focus = 'live-advanced'
    advanced.append(expand)
    advanced.open = expanded
    advanced.ontoggle = () => {
      if (advanced.isConnected) expanded = advanced.open
    }

    const hasWindow = view.inputs.includes('window')
    const hasImage = view.inputs.includes('image')
    const hasConnector = view.inputs.includes('connector') && Boolean(view.connector?.available)
    const sampleOnly = !hasWindow && !hasImage && !hasConnector && view.inputs.includes('sample')
    const targetName = view.target?.name
    const detected = view.detectedWindows?.[0]
    const updates: (() => void)[] = []

    const modelPicker = el('div', '', 'module-actions')
    if (!view.models.includes(model) && !(hasConnector && model === '')) model = view.models[0] ?? ''
    const models = el('select')
    if (hasConnector) {
      const scripted = el('option', 'Scripted rule lines only')
      scripted.value = ''
      models.append(scripted)
    }
    for (const name of view.models) models.append(el('option', name))
    models.value = model
    models.dataset.focus = 'live-model'
    models.onchange = () => {
      model = models.value
      refresh()
    }
    if (model || (hasConnector && view.models.length)) modelPicker.append(field('Local Ollama model', models))
    modelPicker.append(action('Check local models', () => ({ type: 'check' })))

    if (hasConnector) {
      if (hasWindow || hasImage) {
        advanced.append(
          el('h3', 'Optional local vision model'),
          el('small', 'The live connector streams structured state directly. Add an Ollama vision model only if you want window/screenshot fallback.'),
          modelPicker,
        )
      } else if (view.mode === 'local') {
        advanced.append(
          el('h3', 'Optional local Ollama chat model'),
          el('small', 'Connector-only offline sessions use scripted rule lines by default. Pick a local Ollama model to answer open questions and write custom reactions offline.'),
          modelPicker,
        )
      }
    } else if (hasWindow || hasImage) {
      root.append(
        el('h3', 'Vision reader on this PC'),
        el('p', 'This module uses a local Ollama vision model to read the screen. Screenshots never leave this PC.'),
        modelPicker,
      )
    }

    if (!view.voice) speech = false
    if (view.voice) advanced.append(toggle('Speak replies with ' + view.voice, speech, (v) => (speech = v)))
    else advanced.append(el('small', 'Captions only. Choose a voice in Setup to hear replies.'))

    const character = toggle('Share character persona (name, role, style and your first name)', persona, (v) => (persona = v))
    if (!agent) advanced.append(character)

    const chooseCommand = (
      input: 'image' | 'window' | 'sample' | 'connector',
      preferredWindow?: string,
    ): LiveAction => ({
      type: 'choose',
      input,
      model,
      speech,
      persona: (!!model || !!byok || view.mode === 'account') && persona,
      ...(preferredWindow ? { preferredWindow } : {}),
      ...(input === 'connector' && declaredSettings.length ? { settings: { ...settingsValues } } : {}),
    })

    if (hasConnector) {
      const hero = el('section', '', 'module-run module-target')
      hero.append(el('h3', targetName ? `Connect to ${targetName} (Live Connector)` : 'Use Live Connector'))
      hero.append(el(
        'p',
        `Streams live structured state directly from ${view.connector!.label} — works in fullscreen or windowed with zero screen capture.`,
      ))
      if (declaredSettings.length) {
        const settingsGroup = el('div', '', 'module-settings')
        for (const spec of declaredSettings) {
          if (spec.type === 'boolean') {
            settingsGroup.append(toggle(spec.label, Boolean(settingsValues[spec.id]), (v) => { settingsValues[spec.id] = v }))
          } else if (spec.type === 'number') {
            const input = el('input')
            input.type = 'number'
            if (spec.min !== undefined) input.min = String(spec.min)
            if (spec.max !== undefined) input.max = String(spec.max)
            input.value = String(settingsValues[spec.id] ?? spec.default ?? spec.min ?? 0)
            input.oninput = () => {
              const n = Number(input.value)
              if (Number.isFinite(n)) settingsValues[spec.id] = n
            }
            settingsGroup.append(field(spec.label, input))
          } else if (spec.type === 'choice') {
            const select = el('select')
            for (const opt of spec.values) select.append(el('option', opt))
            select.value = String(settingsValues[spec.id] ?? spec.default ?? spec.values[0] ?? '')
            select.onchange = () => { settingsValues[spec.id] = select.value }
            settingsGroup.append(field(spec.label, select))
          } else {
            const input = el('input')
            input.type = 'text'
            input.maxLength = 260
            if (spec.type === 'path') input.placeholder = 'Optional folder or file path…'
            input.value = String(settingsValues[spec.id] ?? spec.default ?? '')
            input.oninput = () => { settingsValues[spec.id] = input.value }
            settingsGroup.append(field(spec.label, input))
          }
          if (spec.description) settingsGroup.append(el('small', spec.description))
        }
        hero.append(settingsGroup)
      }
      const heroActions = el('div', '', 'module-actions')
      const connBtn = action(targetName ? `Connect to ${targetName}` : 'Start with Connector', () => chooseCommand('connector'))
      updates.push(() => {
        connBtn.disabled = view.waiting
        connBtn.classList.toggle('primary', !connBtn.disabled)
      })
      heroActions.append(connBtn)
      hero.append(heroActions)
      const shaNote = view.connector?.sha256 ? ` · SHA-256 ${view.connector.sha256.slice(0, 12)}…` : ''
      hero.append(el('small', `Runs the installed local connector script${shaNote} with host secrets scrubbed. Only run connectors from sources you trust.`))
      root.append(hero)
    }

    if (hasWindow) {
      const hero = el('section', '', 'module-run module-target')
      hero.append(el('h3', targetName ? 'Watch ' + targetName : 'Watch an open window'))

      if (detected) {
        const found = el('p', 'Found open window: ' + detected, 'module-found')
        found.setAttribute('role', 'status')
        hero.append(found)
      } else {
        hero.append(el(
          'p',
          view.target?.hint ?? 'Open the app in windowed or borderless mode, then select its window below.',
        ))
      }

      const heroActions = el('div', '', 'module-actions')
      const watchLabel = detected
        ? (targetName ? 'Watch ' + targetName : 'Watch ' + detected)
        : (targetName ? 'Select ' + targetName + ' window' : 'Select app window')
      const watchBtn = action(watchLabel, () => chooseCommand('window', detected))
      updates.push(() => {
        watchBtn.disabled = view.waiting || !view.window.available || !model
        watchBtn.classList.toggle('primary', !watchBtn.disabled && !hasConnector)
      })
      heroActions.append(watchBtn)

      if (view.window.available && view.target?.windows?.length) {
        const refreshBtn = action('Refresh windows', () => ({ type: 'refreshWindows' }))
        heroActions.append(refreshBtn)
      }

      hero.append(heroActions)
      if (!view.window.available) {
        hero.append(el('small', view.window.reason))
      } else {
        hero.append(el('small', 'Your PC reads the window locally—screenshots are never uploaded.'))
      }
      root.append(hero)
    }

    // Quiet secondary alternative: Single screenshot
    if (hasImage) {
      const alt = el('div', '', 'module-alt')
      const photoBtn = action('Analyze a screenshot', () => chooseCommand('image'))
      updates.push(() => {
        photoBtn.disabled = view.waiting || !model
        photoBtn.classList.toggle('primary', !photoBtn.disabled && !hasConnector && (!hasWindow || !view.window.available))
      })
      alt.append(
        el('span', hasWindow ? 'Just want advice on a single screenshot?' : 'Choose a screenshot to analyze.'),
        photoBtn,
      )
      root.append(alt)
    }

    // Only show sample observations here for modules that have no window, image, or connector inputs.
    if (sampleOnly) {
      const sampleRow = el('div', '', 'module-actions')
      const sampleBtn = action('Start sample session', () => chooseCommand('sample'))
      updates.push(() => {
        const readySample = !!agent || !!byok || view.mode === 'account' || !!model
        sampleBtn.disabled = view.waiting || !readySample
        sampleBtn.classList.toggle('primary', !sampleBtn.disabled)
      })
      sampleRow.append(sampleBtn)
      root.append(sampleRow)
    }

    root.append(advanced)

    function refresh() {
      for (const update of updates) update()
      character.hidden = !!agent || (!model && !byok && view.mode !== 'account')
    }
    refresh()

    if (!model && !agent && !byok && view.mode !== 'account' && !hasConnector) {
      root.append(el('p', 'No local vision model found yet. Start Ollama with a vision model, or go back and choose Try a replay.'))
    }
  }

  return { draw, clear }
}
