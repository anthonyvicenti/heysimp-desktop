import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import { manualStoryId, type Choice, type HostAction, type HostView } from '../../contracts/index.ts'
import { SetupView, setupChoices } from './index.ts'

const initial: HostView = {
  revision: 1, screen: 'setup', character: {
    id: 'iris', name: 'Iris', role: 'A witty lighthouse keeper who repairs clocks.',
    opening: 'I left the lantern on. Did you bring the paint?',
  },
  scene: null, history: 'empty', scenes: [], writers: [], voices: [], writerId: null,
  voice: { mode: 'off' }, localOnly: true,
}
const local: Choice = {
  id: 'pen', label: 'Harbor', kind: 'device',
  availability: { status: 'ready', destination: { id: 'pc', kind: 'device' }, reason: 'Compatible',
    hardware: 'CPU', storageBytes: 1200000000, downloadBytes: 0, offline: true },
}
const sound: Choice = { ...local, id: 'speaker', label: 'Reader' }
const story: Choice = {
  id: 'story', label: 'Summer', kind: 'story', signIn: 'Example',
  availability: { status: 'ready', destination: { id: 'Harbor studio', kind: 'remote' }, reason: 'Connected' },
}
const hosted: Choice = {
  ...story, kind: 'hosted', label: 'Narrator', offer: {
    seller: 'Example seller', moduleId: 'narrator', edition: '1', capabilities: ['voice'],
    price: '4 fictional credits', billing: 'subscription', allowance: '20 minutes', renewal: 'Monthly',
  },
}
function mount(t: TestContext, partial: Partial<HostView> = {}) {
  const { window } = new JSDOM()
  const root = window.document.body
  const actions: HostAction[] = []
  const ui = SetupView(root, action => actions.push(action))
  const view = { ...initial, ...partial }
  ui.update(view)
  t.after(() => { ui.dispose(); window.close() })
  function find(name: string) {
    const control = [...root.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)
    assert.ok(control, name)
    return control
  }
  return { ui, root, actions, view, find }
}

test('Offline sample works with an empty library', t => {
  const { root, find, actions } = mount(t)
  assert.equal(root.querySelector('h1')?.textContent, 'Meet Iris')
  assert.ok(root.querySelector('svg[role="img"]'))
  assert.deepEqual([...root.querySelectorAll('summary')].map(el => el.textContent),
    ['Run on this PC', 'Use my story', 'Set it up for me'])
  assert.match(root.textContent, /Scripted preview/)
  assert.match(root.textContent, /copy and paste/)
  assert.equal(root.querySelectorAll('img, audio, video, iframe, script').length, 0)
  assert.equal(actions.length, 0)
  find('Try a sample').click()
  find('Try a sample').click()
  assert.deepEqual(actions.map(a => a.type), ['sample'])
  assert.equal(actions[0].revision, 1)
  assert.ok(actions[0].id)
})

test('Existing story with local voice', t => {
  const { root, find, actions, ui, view } = mount(t, {
    localOnly: false, writers: [story], writerId: story.id, voices: [sound],
  })
  assert.match(root.textContent, /sign in with Example/)
  assert.match(root.textContent, /Summer · Remote · Harbor studio/)
  assert.match(root.textContent, /Only your new line/)
  assert.match(root.textContent, /plain-text copy/)
  find('Choose Reader').click()
  ui.update({ ...view, revision: 2, voice: { mode: 'on', voiceId: sound.id } })
  assert.match(root.textContent, /Speech · Reader · This PC/)
  find('Test voice').click()
  ui.update({ ...view, revision: 3, voice: { mode: 'on', voiceId: sound.id }, voices: [] })
  assert.match(root.textContent, /Voice missing · Text only/)
  assert.match(root.textContent, /Summer · Remote/)
  assert.deepEqual(actions.map(a => a.type), ['selectVoice', 'testVoice'])
  assert.equal(actions[1].revision, 2)
  assert.notEqual(actions[0].id, actions[1].id)
})

test('manual exchange explains who copies the text before approval and after selection', t => {
  const destination = { kind: 'device', id: manualStoryId } as const
  const manual: Choice = {
    id: manualStoryId, kind: 'story', label: 'Manual exchange',
    availability: { status: 'ready', destination, reason: 'Ready' },
    decision: { capability: 'writer', destination, categories: ['text'], allowed: false, reason: 'grant-required' },
  }
  const { root, ui, view, actions } = mount(t, { writers: [manual] })
  const option = root.querySelector('.setup-option')!.textContent
  assert.match(option, /Requires your approval/)
  assert.match(option, /copy your line.*paste the reply/)
  ui.update({ ...view, revision: 2, writerId: manual.id, writers: [{ ...manual, decision: undefined }] })
  const summary = root.querySelector('.setup-data')!.textContent
  assert.match(summary, /copy your line.*paste the reply.*sends no text to your story/)
  assert.doesNotMatch(summary, /Only your new line goes/)
  assert.deepEqual(actions, [])
})

test('Hosted speech blocked in local-only mode', t => {
  const { root, find, actions } = mount(t, { voices: [hosted], voice: { mode: 'on', voiceId: hosted.id } })
  assert.match(root.textContent, /Blocked by local-only mode/)
  assert.match(root.textContent, /Example seller · 4 fictional credits · subscription · 20 minutes · Monthly/)
  assert.ok(find('Test voice').disabled)
  find('Test voice').click()
  assert.equal(actions.length, 0)
})

test('saved devices awaiting a check disclose possible speech without probing or enabling controls', t => {
  const { ui, root, find, actions } = mount(t)
  for (const kind of ['unknown', 'device'] as const) {
    function unchecked(choice: Choice): Choice {
      const destination = { id: choice.id, kind }
      return {
        ...choice, availability: { status: 'unknown', destination, reason: 'Check again.' },
        decision: { capability: choice === local ? 'writer' : 'voice', destination, allowed: false,
          categories: choice === local ? ['text'] : ['speech'], reason: kind === 'unknown' ? 'unknown-destination' : 'unavailable' },
      }
    }
    ui.update({
      ...initial, revision: kind === 'unknown' ? 2 : 3,
      writerId: local.id, writers: [unchecked(local)], voice: { mode: 'on', voiceId: sound.id }, voices: [unchecked(sound)],
    })
    const summary = root.querySelector('.setup-data')!.textContent
    assert.match(summary, /Harbor · The app checks this writer before sending\./)
    assert.match(summary, /If available, the writer can receive your line, character, selected history and approved facts\./)
    assert.match(summary, /Reader · Replies may play aloud after a check\./)
    assert.match(summary, /If available, the voice receives the reply text\./)
    assert.doesNotMatch(summary, /Text only|· This PC/)
    for (const button of ['Selected Harbor', 'Selected Reader', 'Test voice']) {
      assert.ok(find(button).disabled)
      find(button).click()
    }
  }
  assert.equal(actions.length, 0)
  find('Text only').click()
  assert.deepEqual(actions.map(a => a.type), ['selectVoice'])
})

test('failed checks keep the saved voice selected and disclose possible speech after recovery', t => {
  const { root, view, ui, actions, find } = mount(t, { voice: { mode: 'on', voiceId: sound.id } })
  const destination = { id: sound.id, kind: 'unknown' } as const
  let revision = view.revision
  for (const status of ['absent', 'unavailable', 'incompatible', 'needs-assets'] as const) {
    const reason = 'Voice service ' + status + '.'
    ui.update({ ...view, revision: ++revision, voices: [{
      ...sound, availability: { status, destination, reason },
      decision: { capability: 'voice', destination, categories: ['speech'], allowed: false, reason: 'unknown-destination' },
    }] })
    const summary = root.querySelector('.setup-data')!.textContent
    assert.ok(summary.includes(reason))
    assert.ok(root.querySelector('.setup-option')!.textContent.includes(reason))
    assert.match(summary, /Replies may play aloud after a check\./)
    assert.doesNotMatch(summary, /Text only/)
    assert.ok(find('Selected Reader').disabled && find('Test voice').disabled)
  }
  assert.equal(actions.length, 0)
  ui.update({ ...view, revision: ++revision, voice: { mode: 'on', voiceId: hosted.id },
    voices: [{ ...hosted, availability: { ...hosted.availability, status: 'unknown' } }] })
  assert.match(root.querySelector('.setup-data')!.textContent, /Blocked by local-only mode · Text only/)
})

test('Import preview starts nothing', t => {
  const { actions, find } = mount(t, { writers: [local], voices: [hosted] })
  find('Import a setup').click()
  assert.deepEqual(actions.map(a => a.type), ['previewSetup'])
})

test('failed install shows a recovery action without silently running setup', t => {
  const { root, find, actions } = mount(t, {
    writers: [{ ...local, availability: { ...local.availability, status: 'needs-assets',
      reason: 'Missing files', recovery: 'Check the offline folder' } }],
  })
  assert.match(root.textContent, /CPU · 1.2 GB storage · No download/)
  assert.match(root.textContent, /Missing files/)
  assert.match(root.textContent, /Check the offline folder/)
  assert.ok(find('Choose Harbor').disabled)
  assert.equal(actions.length, 0)
  find('Retry setup').click()
  assert.deepEqual(actions.map(a => a.type), ['retryInstall'])
})

test('unknown routes stay unavailable, and selecting a device explains access first', t => {
  const unknown: Choice = { ...story, availability: { ...story.availability, destination: { id: 'story', kind: 'unknown' } } }
  const { root, find, actions, view, ui } = mount(t, { writers: [local, unknown] })
  assert.equal(setupChoices(view).writers[1].blocked, 'Destination unknown')
  assert.ok(find('Choose Summer').disabled)
  assert.match(root.textContent, /previously approved facts/)
  assert.match(root.textContent, /Turn off cloud features/)
  const stale = find('Choose Harbor')
  find('Check this PC').click()
  ui.update({ ...view, revision: 2 })
  stale.click()
  find('Import offline assets').click()
  ui.update({ ...view, revision: 3 })
  find('Choose Harbor').click()
  assert.deepEqual(actions.map(a => a.type), ['checkDevices', 'importAssets', 'selectWriter'])
  ui.dispose()
  stale.click()
  assert.equal(actions.length, 3)
  assert.equal(root.childElementCount, 0)
})

test('long lists page locally without issuing a host action', t => {
  const { find, root, actions } = mount(t, {
    writers: Array.from({ length: 11 }, (_, i) => ({ ...local, id: 'w' + i, label: 'Writer ' + i })),
  })
  assert.equal(root.querySelectorAll('.setup-option').length, 5)
  find('Next').click()
  find('Next').click()
  assert.ok(find('Choose Writer 10'))
  assert.equal(root.querySelectorAll('.setup-option').length, 1)
  assert.equal(actions.length, 0)
})
