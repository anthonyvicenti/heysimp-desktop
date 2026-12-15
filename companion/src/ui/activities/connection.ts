import type { Client } from '../../advisers/index.ts'
import { pairingMinutes } from '../../advisers/timing.ts'
import type { LiveAction, LiveView } from '../../contracts/live.ts'
import { BYOK_PRESETS } from '../../host/byok.ts'
import { button, field } from '../base/index.ts'

type Action = (label: string, command: () => LiveAction) => HTMLButtonElement

const CLIENTS: readonly Client[] = ['Codex', 'Claude Code', 'Antigravity']

// Choosing an AI provider prepares the connection; capture never starts until
// the user picks a window/screenshot and explicitly starts watching.
export function connectionStep(doc: Document) {
  let configuringByok = false
  let presetId: (typeof BYOK_PRESETS)[number]['id'] = 'openai'
  let apiUrl = BYOK_PRESETS[0].url
  let apiModel = BYOK_PRESETS[0].model
  let apiKey = ''
  let rememberKey = false

  function clear() {
    configuringByok = false
    apiKey = ''
    rememberKey = false
  }

  function draw(root: HTMLElement, view: LiveView, action: Action) {
    const { agent } = view
    if (agent) clear()
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
      const node = doc.createElement(tag)
      node.textContent = text
      node.className = className
      return node
    }
    const step = el('div', '', 'module-connection')
    root.append(step)

    function toggleByok(open: boolean) {
      if (!step.isConnected || view.waiting) return
      configuringByok = open
      step.replaceChildren()
      render()
      step.querySelector<HTMLElement>('input, select, button')?.focus()
    }

    function render() {
      if (!agent && !configuringByok) {
        const previous = view.reconnect
        if (previous) {
          const fresh = action('Copy fresh ' + previous + ' prompt',
            () => ({ type: 'connect', client: previous, scope: 'activity' }))
          fresh.className = 'primary'
          step.append(fresh)
        }
        const choices = el('div', '', 'module-choices module-choices-three')

        // 0. Optional 1-click signed-in HeySimp account adviser (desktop embedded mode)
        if (view.account?.available) {
          const accountCard = el('section', '', 'module-choice module-choice-account')
          const accountActions = el('div', '', 'module-actions')
          const useAccount = action('Use HeySimp account', () => ({ type: 'account' }))
          useAccount.dataset.focus = 'connect-account'
          if (!previous) useAccount.className = 'primary'
          accountActions.append(useAccount)
          accountCard.append(
            el('h3', '1-click · HeySimp account'),
            el('p', `Use ${view.account.label} right away — no terminal pairing or API key needed.`),
            accountActions,
            el('small', 'Counts toward your normal daily cap. Screenshots always stay on this PC.'),
          )
          choices.append(accountCard)
        }

        // 1. Default: User's own AI subscription (user-initiated chat prompt, TOS-safe)
        const subscription = el('section', '', 'module-choice module-choice-primary')
        const subActions = el('div', '', 'module-actions')
        for (const client of CLIENTS) {
          const connect = action(client, () => ({ type: 'connect', client, scope: 'activity' }))
          connect.dataset.focus = 'connect-' + client
          if (client === 'Codex' && !previous && !view.account?.available) connect.className = 'primary'
          subActions.append(connect)
        }
        subscription.append(
          el('h3', 'Use your AI subscription'),
          el('p', 'Pick your open AI chat. HeySimp copies a one-time prompt that runs our local helper inside your own session.'),
          subActions,
          el('small', 'Your plan limits apply. HeySimp never logs into your account or runs your CLI in the background.'),
        )

        // 2. BYOK API key (plus optional saved keychain shortcut)
        const byok = el('section', '', 'module-choice')
        const byokActions = el('div', '', 'module-actions')
        if (view.savedByok) {
          const useSaved = action(`Use saved · ${view.savedByok.model}`, () => ({ type: 'byokSaved' }))
          useSaved.dataset.focus = 'connect-byok-saved'
          byokActions.append(useSaved)
          byokActions.append(action('Forget saved key', () => ({ type: 'forgetByok' })))
        }
        const openByok = button(doc, view.savedByok ? 'Change API key' : 'Use an API key', () => toggleByok(true))
        openByok.dataset.focus = 'connect-byok'
        openByok.disabled = view.waiting
        byokActions.append(openByok)
        byok.append(
          el('h3', 'Bring your own API key'),
          el('p', view.savedByok
            ? `Saved in OS keychain: ${view.savedByok.model} at ${view.savedByok.host}.`
            : 'Connect directly to OpenAI, Gemini, OpenRouter, or any OpenAI-compatible endpoint for fast replies.'),
          byokActions,
        )

        // 3. Offline / Local PC
        const offline = el('section', '', 'module-choice')
        const local = el('div', '', 'module-actions')
        local.append(action('Use this PC', () => ({ type: 'local' })))
        offline.append(
          el('h3', 'Stay offline'),
          el('p', view.connector?.available
            ? 'Run the local connector with scripted rule lines—or a local Ollama model. No AI account needed.'
            : 'Use a local Ollama model on this PC. For a model-free demo, go back and choose Try a replay.'),
          local,
        )

        choices.append(subscription, byok, offline)
        step.append(
          el('p', 'Choose how you want advice for this session.'),
          choices,
          el('small', 'Screenshots always stay on this PC. None of these options use HeySimp credits.'),
        )
        return
      }

      const card = el('section', '', 'module-run module-adviser')
      const actions = el('div', '', 'module-actions')
      const status = el('p')
      status.setAttribute('role', 'status')

      if (configuringByok && !agent) {
        card.append(el('h3', 'Connect with your own API key'))
        status.textContent = 'Screenshots stay on this PC. Only structured observations and your questions are sent to this API.'
        card.append(status)

        const form = el('form', '', 'module-byok-form')
        const presetSelect = el('select')
        presetSelect.dataset.focus = 'byok-preset'
        for (const preset of BYOK_PRESETS) {
          const opt = el('option', preset.label)
          opt.value = preset.id
          presetSelect.append(opt)
        }
        presetSelect.value = presetId

        const urlInput = el('input')
        urlInput.type = 'url'
        urlInput.placeholder = 'https://api.openai.com/v1'
        urlInput.value = apiUrl
        urlInput.dataset.focus = 'byok-url'
        urlInput.oninput = () => { apiUrl = urlInput.value }

        const modelInput = el('input')
        modelInput.type = 'text'
        modelInput.placeholder = 'gpt-4.1-mini'
        modelInput.value = apiModel
        modelInput.dataset.focus = 'byok-model'
        modelInput.oninput = () => { apiModel = modelInput.value }

        const keyInput = el('input')
        keyInput.type = 'password'
        keyInput.autocomplete = 'off'
        keyInput.placeholder = 'sk-… (optional for localhost)'
        keyInput.value = apiKey
        keyInput.dataset.focus = 'byok-key'
        keyInput.oninput = () => { apiKey = keyInput.value }

        presetSelect.onchange = () => {
          const picked = BYOK_PRESETS.find(p => p.id === presetSelect.value)
          if (!picked) return
          presetId = picked.id
          if (picked.id !== 'custom') {
            apiUrl = urlInput.value = picked.url
            apiModel = modelInput.value = picked.model
          }
        }

        const connectBtn = action('Continue with API key', () => ({
          type: 'byok',
          url: urlInput.value.trim(),
          model: modelInput.value.trim(),
          apiKey: keyInput.value.trim(),
          ...(rememberKey ? { remember: true } : {}),
        }))
        connectBtn.type = 'submit'
        connectBtn.className = 'primary'
        const backBtn = button(doc, 'Back', () => toggleByok(false))
        backBtn.disabled = view.waiting

        form.onsubmit = event => {
          event.preventDefault()
          connectBtn.click()
        }
        actions.append(connectBtn, backBtn)
        form.append(
          field('Provider', presetSelect),
          field('API base URL', urlInput),
          field('Model ID', modelInput),
          field('API key', keyInput),
        )
        if (view.canSaveByok) {
          const rememberInput = el('input')
          rememberInput.type = 'checkbox'
          rememberInput.checked = rememberKey
          rememberInput.dataset.focus = 'byok-remember'
          rememberInput.onchange = () => { rememberKey = rememberInput.checked }
          form.append(field('Remember API key encrypted in OS keychain', rememberInput))
        }
        form.append(
          el('small', view.canSaveByok
            ? 'Unless you check Remember above, your key is kept in memory for this session only and never written to disk.'
            : 'Your key is kept in memory for this session only and is never written to disk or shared.'),
          actions,
        )
        card.append(form)
        step.append(card)
        return
      }

      if (agent) {
        const { client, peer } = agent
        if (agent.prompt) {
          card.append(el('h3', agent.copied ? 'Prompt copied — paste into ' + client : 'Copy your ' + client + ' prompt'))
          status.textContent = '1. Paste the prompt into your open ' + client + ' chat on this PC. ' +
            '2. If ' + client + ' asks in chat to confirm running outside its sandbox, reply "yes" once and approve it, then come back here to confirm the pairing code.'
          const details = el('details')
          details.open = !agent.copied
          const prompt = el('textarea')
          prompt.setAttribute('aria-label', client + ' setup prompt')
          prompt.readOnly = true
          prompt.value = agent.prompt
          prompt.rows = 5
          prompt.onfocus = () => prompt.select()
          details.append(el('summary', 'View private prompt'), prompt)
          actions.append(action('Copy fresh prompt', () => ({ type: 'copyPrompt' })))
          card.append(status, el('small', (agent.version ? 'HeySimp ' + agent.version + ' · ' : '') +
            'This prompt expires in ' + pairingMinutes + ' minutes. A fresh prompt replaces it.'), details)
          const help = el('details')
          help.append(el('summary', 'Troubleshooting'))
          help.append(
            el('p', 'Keep the ' + client + ' chat open while playing—replies pause if the chat turn ends.'),
            el('p', 'If ' + client + ' reports a permission error (EPERM or EACCES), check whether it asked for one-time approval to run the helper outside its sandbox.'),
            el('p', 'No permanent tools or config changes are needed. If the prompt expired, click Copy fresh prompt and paste it in the same chat.'),
          )
          card.append(help)
        } else if (peer) {
          card.append(el('h3', 'Confirm the code in ' + client), el('strong', peer, 'module-code'))
          status.textContent = agent.request
            ? 'Make sure this matches the code shown in your ' + client + ' chat, then click Codes match.'
            : 'Waiting for ' + client + ' to request this module…'
          card.append(status)
          if (agent.request) {
            const confirm = action('Codes match', () => ({ type: 'confirm', peer }))
            confirm.className = 'primary'
            actions.append(confirm)
          }
        } else {
          card.append(el('p', agent.label))
        }
        actions.append(action('Disconnect', () => ({ type: 'disconnect' })))
      }
      card.append(actions)
      step.append(card)
    }
    render()
  }
  return { draw, clear }
}
