import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import type { Intent } from '../../contracts/index.ts'
import type { LiveView } from '../../contracts/live.ts'
import { ModuleShelf } from '../library/modules.ts'

const peer = 'aabbee14'
const client = 'Codex'
const pending = { client, status: 'pending', label: '', peer, request: { installationId: 'installed', mode: 'company' } } as const
const arenaTarget = {
  name: 'Arena Match',
  windows: ['arena'],
  hint: 'Open Arena Match in windowed or borderless mode so HeySimp can see the board.',
} as const

function mount(t: TestContext, localOnly = true) {
  const { window } = new JSDOM()
  const root = window.document.body
  const sent: Intent[] = []
  const shelf = ModuleShelf(root, next => sent.push(next))
  t.after(() => { shelf.dispose(); window.close() })
  let revision = 0
  const draw = (view: Partial<LiveView> = {}) => {
    shelf.update({
      revision: ++revision, screen: 'library', history: 'empty', scene: null, scenes: [], writerId: null,
      character: { id: 'iris', name: 'Iris', role: '', opening: '' }, writers: [], voices: [],
      localOnly, voice: { mode: 'off' }, modules: { installed: [] },
      live: {
        title: 'Arena Match', inputs: ['image', 'window', 'sample'], waiting: false,
        target: arenaTarget, detectedWindows: [],
        window: { available: true, reason: '' }, voice: 'Test voice', hasReferences: true, models: ['local-vision'],
        ...view,
      },
    })
  }
  const find = (label: string) => [...root.querySelectorAll('button')].find(b => b.textContent === label)
  const click = (label: string) => {
    const button = find(label)
    assert.ok(button && !button.disabled, label)
    button.click()
  }
  function locked() {
    assert.doesNotMatch(root.textContent!, /Connect to Arena Match|Watch Arena Match|Analyze a screenshot|Advanced options|Check local models|Connected to/)
  }
  return { draw, root, sent, click, find, locked }
}

test('subscription agents (Codex, Claude Code, Antigravity) are the default 1-click flow with no auto-spawning', t => {
  const { draw, sent, click, find, locked, root } = mount(t)
  draw()
  locked()
  assert.ok(find('Codex')?.classList.contains('primary'))
  assert.ok(find('Claude Code'))
  assert.ok(find('Antigravity'))
  assert.ok(find('Use an API key'))
  assert.ok(find('Use this PC'))
  assert.equal(find('Use signed-in Codex'), undefined)

  click('Antigravity')
  assert.deepEqual(sent, [{ type: 'live', action: { type: 'connect', client: 'Antigravity', scope: 'activity' } }])

  draw({ agent: { status: 'connecting', client: 'Antigravity', label: '', copied: false, prompt: 'test prompt' } })
  locked()
  assert.equal(root.querySelector('details')?.open, true)
  assert.equal(root.querySelector('textarea')?.value, 'test prompt')

  click('Disconnect')
  draw()
  assert.ok(find('Codex'))
  assert.equal(root.querySelector('textarea'), null)
})

test('BYOK form lets users bring their own API key and transitions to target window selection', t => {
  const { draw, sent, click, find, root } = mount(t)
  draw()
  click('Use an API key')
  const key = root.querySelector<HTMLInputElement>('[data-focus="byok-key"]')!
  key.value = 'sk-test-key'
  key.dispatchEvent(new root.ownerDocument.defaultView!.Event('input'))
  click('Continue with API key')
  assert.deepEqual(sent.pop(), {
    type: 'live',
    action: { type: 'byok', url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-test-key' },
  })

  draw({
    mode: 'byok',
    byok: { url: 'https://api.openai.com/v1', host: 'api.openai.com', model: 'gpt-4.1-mini', hasKey: true, local: false },
    detectedWindows: ['Arena Match'],
  })
  assert.match(root.textContent!, /API · gpt-4\.1-mini \(api\.openai\.com\)/)
  const watch = find('Watch Arena Match')
  assert.ok(watch && watch.classList.contains('primary'))
  assert.equal(find('Use sample observations'), undefined)
  const shot = find('Analyze a screenshot')
  assert.ok(shot && !shot.classList.contains('primary'))

  watch.click()
  assert.deepEqual(sent.pop(), {
    type: 'live',
    action: { type: 'choose', input: 'window', model: 'local-vision', speech: false, persona: false, preferredWindow: 'Arena Match' },
  })
})

test('source screen adapts to any game target (e.g. League of Legends) and hides sample clutter', t => {
  const { draw, root, sent, click, find } = mount(t)
  draw({
    title: 'League Coach',
    mode: 'agent',
    agent: pending,
    target: { name: 'League of Legends', windows: ['league of legends'], hint: 'Run League in borderless mode.' },
    detectedWindows: [],
  })
  assert.match(root.textContent!, /Watch League of Legends/)
  assert.match(root.textContent!, /Run League in borderless mode/)
  assert.ok(find('Select League of Legends window')?.classList.contains('primary'))
  assert.equal(find('Use sample observations'), undefined)
  click('Refresh windows')
  assert.deepEqual(sent.pop(), { type: 'live', action: { type: 'refreshWindows' } })
})

test('troubleshooting stays collapsed until opened and disappears when the pairing code arrives', t => {
  const { draw, root, sent, locked } = mount(t)
  const help = () => [...root.querySelectorAll('summary')].find(s => s.textContent === 'Troubleshooting')
  draw()
  assert.equal(help(), undefined)
  for (const c of ['Codex', 'Claude Code', 'Antigravity'] as const) {
    draw({ agent: { status: 'connecting', client: c, label: '', copied: true, prompt: 'test prompt' } })
    const summary = help()
    const details = summary?.closest('details')
    assert.ok(summary && details)
    assert.equal(details.open, false)
    summary.click()
    assert.equal(details.open, true)
    assert.ok(details.textContent?.includes('Keep the ' + c + ' chat open while playing'))
    assert.ok(details.textContent?.includes('If ' + c + ' reports a permission error'))
    locked()
    assert.deepEqual(sent, [])
    draw({ agent: { ...pending, client: c } })
    assert.equal(help(), undefined)
  }
})

test('confirmed chat unlocks game window selection and disconnect invalidates stale buttons', t => {
  const { draw, root, sent, click, find, locked } = mount(t)
  draw()
  click('Codex')
  assert.deepEqual(sent.pop(), { type: 'live', action: { type: 'connect', client: 'Codex', scope: 'activity' } })
  draw({ agent: { status: 'connected', client, label: '', peer } })
  locked()
  assert.equal(find('Codes match'), undefined)
  draw({ agent: pending })
  locked()
  click('Codes match')
  assert.deepEqual(sent.pop(), { type: 'live', action: { type: 'confirm', peer } })
  draw({ agent: pending, mode: 'agent' })
  assert.match(root.textContent!, /Connected to Codex/)
  assert.equal(root.querySelector('.module-options')?.hasAttribute('open'), false)
  const shot = find('Analyze a screenshot')
  assert.ok(shot && !shot.disabled)
  click('Disconnect')
  assert.deepEqual(sent.pop(), { type: 'live', action: { type: 'disconnect' } })
  draw({ message: 'Disconnected' })
  locked()
  shot.click()
  assert.deepEqual(sent, [])
  assert.ok(find('Codex'))
})

test('changing AI clears optional selections before starting a new source', t => {
  const { draw, root, sent, click } = mount(t)
  draw()
  click('Use this PC')
  assert.deepEqual(sent.pop(), { type: 'live', action: { type: 'local' } })
  draw({ mode: 'local', models: ['local-vision', 'second-vision'] })
  const model = root.querySelector('select')!
  model.value = 'second-vision'
  model.dispatchEvent(new root.ownerDocument.defaultView!.Event('change'))
  root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
  click('Change AI')
  draw()
  draw({ mode: 'local', models: ['local-vision', 'second-vision'] })
  click('Analyze a screenshot')
  assert.deepEqual(sent.pop(), { type: 'live', action: { type: 'choose', input: 'image', model: 'local-vision', speech: false, persona: false } })
})

test('pure connector modules hide Ollama vision nags and show accurate SHA-256 connector copy', t => {
  const { draw, root, sent, click, find } = mount(t)
  draw({
    title: 'League Coach',
    inputs: ['sample', 'connector'],
    mode: 'account',
    account: { available: true, label: 'HeySimp · Alya' },
    connector: { available: true, label: 'league-connector.cjs', sha256: 'b'.repeat(64), source: 'acme/heysimp-league@v1.0.0' },
    target: { name: 'League of Legends', windows: ['league of legends'] },
    models: [],
  })
  assert.match(root.textContent!, /HeySimp · Alya/)
  assert.doesNotMatch(root.textContent!, /Vision reader on this PC|No local vision model found/)
  assert.match(root.textContent!, /SHA-256 bbbbbbbbbbbb/)
  const btn = find('Connect to League of Legends')
  assert.ok(btn?.classList.contains('primary'))
  click('Connect to League of Legends')
  assert.deepEqual(sent.pop(), {
    type: 'live',
    action: { type: 'choose', input: 'connector', model: '', speech: false, persona: false },
  })
})

test('1-click HeySimp account and saved OS keychain BYOK options appear when available', t => {
  const { draw, root, sent, click, find } = mount(t)
  draw({
    account: { available: true, label: 'HeySimp · Alya' },
    savedByok: { url: 'https://api.openai.com/v1', host: 'api.openai.com', model: 'gpt-4.1-mini', hasKey: true, local: false },
    canSaveByok: true,
  })
  assert.ok(find('Use HeySimp account')?.classList.contains('primary'))
  assert.ok(find('Use saved · gpt-4.1-mini'))
  assert.ok(find('Forget saved key'))
  click('Use HeySimp account')
  assert.deepEqual(sent.pop(), { type: 'live', action: { type: 'account' } })
  click('Use saved · gpt-4.1-mini')
  assert.deepEqual(sent.pop(), { type: 'live', action: { type: 'byokSaved' } })
  click('Forget saved key')
  assert.deepEqual(sent.pop(), { type: 'live', action: { type: 'forgetByok' } })
  click('Change API key')
  const remember = root.querySelector<HTMLInputElement>('[data-focus="byok-remember"]')!
  assert.ok(remember)
  remember.checked = true
  remember.dispatchEvent(new root.ownerDocument.defaultView!.Event('change'))
  const key = root.querySelector<HTMLInputElement>('[data-focus="byok-key"]')!
  key.value = 'sk-remembered'
  key.dispatchEvent(new root.ownerDocument.defaultView!.Event('input'))
  click('Continue with API key')
  assert.deepEqual(sent.pop(), {
    type: 'live',
    action: { type: 'byok', url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-remembered', remember: true },
  })
})

test('generic connector settings render opt-in toggles, choices, and text fields and pass them on choose', t => {
  const { draw, sent, click, root } = mount(t)
  draw({
    title: 'Telemetry Coach',
    moduleId: 'acme.sim.telemetry',
    mode: 'local',
    inputs: ['sample', 'connector'],
    connector: { available: true, label: 'telemetry-connector.cjs', sha256: 'a'.repeat(64) },
    connectorSettings: [
      { id: 'autoConfigure', type: 'boolean', label: 'Enable game log automatically', description: 'Opt-in only.', default: false },
      { id: 'units', type: 'choice', label: 'Units', values: ['metric', 'imperial'], default: 'metric' },
      { id: 'port', type: 'text', label: 'Local port', default: '20777' },
    ],
    target: { name: 'Sim Racer' },
    models: [],
  })
  assert.match(root.textContent!, /Enable game log automatically/)
  assert.match(root.textContent!, /Opt-in only/)
  const box = root.querySelector<HTMLInputElement>('.module-settings input[type="checkbox"]')!
  assert.equal(box.checked, false)
  box.checked = true
  box.dispatchEvent(new root.ownerDocument.defaultView!.Event('change'))
  const sel = root.querySelector<HTMLSelectElement>('.module-settings select')!
  sel.value = 'imperial'
  sel.dispatchEvent(new root.ownerDocument.defaultView!.Event('change'))
  const txt = root.querySelector<HTMLInputElement>('.module-settings input[type="text"]')!
  txt.value = '20999'
  txt.dispatchEvent(new root.ownerDocument.defaultView!.Event('input'))

  click('Connect to Sim Racer')
  assert.deepEqual(sent.pop(), {
    type: 'live',
    action: {
      type: 'choose',
      input: 'connector',
      model: '',
      speech: false,
      persona: false,
      settings: { autoConfigure: true, units: 'imperial', port: '20999' },
    },
  })
})

test('connector-only offline setup exposes local Ollama chat model picker inside Advanced options', t => {
  const { draw, root, find } = mount(t)
  draw({
    title: 'Green Again',
    mode: 'local',
    inputs: ['sample', 'connector'],
    connector: { available: true, label: 'green-connector.cjs', sha256: 'c'.repeat(64) },
    models: ['llama3.2:latest'],
  })
  assert.match(root.textContent!, /Optional local Ollama chat model/)
  assert.ok(find('Check local models'))
  assert.ok(root.querySelector('[data-focus="live-model"]'))
})
