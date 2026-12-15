import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import { manualStoryId } from '../../contracts/index.ts'
import type { Character, Choice, HostAction, HostView, Scene, SwitchPreview } from '../../contracts/index.ts'
import { CharacterView, SceneHandoffView, characterPresentation } from './index.ts'

const iris: Character = { id: 'iris', name: 'Iris', opening: 'Hello', role: 'Keeper', portrait: 'harbor' }
const june = { ...iris, id: 'june', name: 'June' }
const destination = { id: 'device', kind: 'device' } as const
const writer: Choice = {
  label: 'My local writer', id: 'local', kind: 'device',
  availability: { destination, status: 'ready', reason: 'Checked' },
}
const scene: Scene = {
  id: 'lamp', character: iris, revision: 6, generation: 1, title: 'Lantern', draft: '', writer: null,
  exchanges: [{ turnId: 'a', sequence: 1, speaker: iris.name, writerId: null, user: 'Paint?', assistant: 'Yes! 🌊' }],
  pins: [{ id: 'note', text: 'PRIVATE', approved: false }, { id: 'fact', text: 'Blue', approved: true }],
}
const first: HostView = {
  screen: 'character', history: 'ready', revision: 1, scene, character: iris, characters: [iris, june],
  writers: [writer], writerId: null, voices: [{ ...writer, id: 'voice', label: 'Pocket' }],
  voice: { mode: 'off' }, localOnly: true, scenes: [
    { id: 'lamp', title: 'Lantern', characterId: 'iris' },
    { id: 'sea', title: 'The sea', characterId: 'iris' },
    { id: 'restored', title: 'Orchard', characterId: 'june' },
  ],
}
const preview: SwitchPreview = {
  revision: scene.revision, sceneId: scene.id, history: scene.exchanges, missed: 0,
  categories: ['text', 'character', 'pins', 'history'],
  binding: { id: writer.id, firstSequence: 2, mode: 'fresh', destination, transfer: { kind: 'range', from: 1, to: 1 } },
}

function mount(t: TestContext, view = first, component = CharacterView) {
  const { window } = new JSDOM()
  const root = window.document.body
  const calls: HostAction[] = []
  const editor = component(root, action => calls.push(action))
  t.after(() => { editor.dispose(); window.close() })
  editor.update(view)
  function click(label: string) {
    const control = [...root.querySelectorAll('button')].find(node => node.textContent === label)
    assert.ok(control, 'Missing ' + label)
    control.click()
  }
  function change(name: string, value: string) {
    const input = root.querySelector<HTMLInputElement>('[name="' + name + '"]')
    assert.ok(input)
    input.value = value
    input.dispatchEvent(new window.Event(input.tagName === 'SELECT' ? 'change' : 'input'))
  }
  return { root, calls, click, change, ...editor }
}

test('one character keeps two stories and a restored scene opens with its own character', t => {
  const { click, calls, update, change } = mount(t)
  assert.deepEqual(characterPresentation(first).scenes.map(item => item.id), ['lamp', 'sea'])
  click('The sea · Iris')
  assert.ok(calls[0].type === 'selectScene' && calls[0].sceneId === 'sea')
  update({ ...first, revision: 2 })
  click('Orchard · June')
  assert.ok(calls[1].type === 'selectScene' && calls[1].sceneId === 'restored')
  update({ ...first, revision: 3 })
  change('owner', 'june')
  change('sceneTitle', 'New orchard')
  click('Start new scene')
  assert.ok(calls[2].type === 'newScene' && calls[2].characterId === 'june' && calls[2].title === 'New orchard')
})

test('failed saves preserve edits and voice changes do not save the character implicitly', t => {
  const { click, calls, update, change, root } = mount(t)
  change('name', 'Iris Vale')
  change('portrait', '')
  change('personality', '*quiet*')
  change('voice', 'voice')
  click('Apply voice')
  assert.ok(calls[0].type === 'selectVoice' && calls[0].voice.mode === 'on')
  update({ ...first, revision: 2 })
  click('Save character')
  click('Save character')
  assert.equal(calls.length, 2)
  assert.ok(calls[1].type === 'saveCharacter')
  assert.equal(calls[1].character.name, 'Iris Vale')
  assert.equal(calls[1].character.portrait, undefined)
  assert.equal(calls[1].character.personality, '*quiet*')
  update({ ...first, revision: 3, notice: 'Write failed' })
  assert.equal(root.querySelector<HTMLInputElement>('[name=name]')?.value, 'Iris Vale')
  click('Save character')
  assert.ok(calls[2].type === 'saveCharacter')
  assert.equal(calls[2].character.id, iris.id)
})

test('failed selection reuses the saved character ID without another save', t => {
  const { click, calls, update, change } = mount(t)
  click('New character')
  change('name', 'Mira')
  click('Save character')
  const save = calls[0]
  assert.ok(save.type === 'saveCharacter' && save.character.id !== iris.id)
  update({ ...first, revision: 2, savedCharacterId: save.character.id, notice: 'Selection failed' })
  click('Retry selection')
  assert.ok(calls[1].type === 'selectCharacter' && calls[1].characterId === save.character.id)
})

test('user facts and private notes remain distinct even after a failed save', t => {
  const { change, click, calls, update, root } = mount(t)
  change('note', 'private marker')
  change('fact', 'Turquoise')
  click('Save facts and notes')
  assert.ok(calls[0].type === 'savePins')
  assert.deepEqual(calls[0].pins.map(p => [p.text, p.approved]), [['private marker', false], ['Turquoise', true]])
  update({ ...first, revision: 2, notice: 'Write failed' })
  assert.equal(root.querySelector<HTMLTextAreaElement>('[name=note]')?.value, 'private marker')
})

test('preview renders only approved context, cancel leaves the binding untouched and stale previews cannot apply', t => {
  const { click, change, calls, update, root } = mount(t, first, SceneHandoffView)
  change('transfer', 'range')
  click('Preview transfer')
  assert.ok(calls[0].type === 'previewSwitch')
  assert.deepEqual(calls[0].transfer, preview.binding.transfer)
  update({ ...first, preview, revision: 2 })
  assert.match(root.textContent, /Blue/)
  assert.match(root.textContent, /Yes! 🌊/)
  assert.doesNotMatch(root.textContent, /PRIVATE/)
  click('Cancel transfer')
  assert.deepEqual(calls.map(a => a.type), ['previewSwitch', 'cancelSwitch'])
  update({ ...first, preview, revision: 3, scene: { ...scene, revision: 7 } })
  assert.doesNotMatch(root.textContent, /Confirm writer/)
})

test('existing story gets no second persona, facts, recap or local history', t => {
  const story = { ...writer, kind: 'story' as const }
  const back: SwitchPreview = { ...preview, categories: ['text'], missed: 2, history: [],
    binding: { ...preview.binding, mode: 'bound', transfer: { kind: 'none' } } }
  const { root, click, calls, update } = mount(t, { ...first, writers: [story] }, SceneHandoffView)
  click('Preview transfer')
  assert.ok(calls[0].type === 'previewSwitch' && calls[0].transfer.kind === 'none')
  update({ ...first, revision: 2, writers: [story], preview: back })
  assert.match(root.textContent, /missed 2 exchanges/)
  assert.doesNotMatch(root.textContent, /PRIVATE|Blue|Iris|Yes!/)
  update({ ...first, revision: 3, writers: [story], preview: { ...back, missed: 1 } })
  assert.match(root.textContent, /Only your next message\. This story missed 1 exchange\./)
  click('Confirm writer')
  assert.ok(calls[1].type === 'confirmSwitch' && calls[1].writerId === story.id)
})

test('manual exchange explains user-controlled copying without claiming a connected story or a known gap', t => {
  const manual: Choice = { ...writer, id: manualStoryId, label: 'Manual exchange', kind: 'story' }
  const state = { ...first, writers: [manual] }
  const binding = { ...preview.binding, id: manual.id, mode: 'bound' as const, transfer: { kind: 'none' as const } }
  const { root, click, calls, update } = mount(t, state)
  const explanation = /You copy your line.*paste its reply here.*sends nothing to your story/
  assert.match(root.textContent, explanation)
  click('Preview transfer')
  assert.ok(calls[0].type === 'previewSwitch' && calls[0].transfer.kind === 'none')
  update({ ...state, revision: 2, preview: { ...preview, binding, missed: 2, categories: ['text'], history: [] } })
  assert.match(root.textContent, explanation)
  assert.doesNotMatch(root.textContent, /missed|Only your next message/)
  click('Confirm writer')
  update({ ...state, revision: 3, writerId: manual.id, scene: { ...scene, writer: binding } })
  assert.match(root.textContent, explanation)
  assert.doesNotMatch(root.textContent, /controls this session|missed/)
  assert.deepEqual(calls.map(action => action.type), ['previewSwitch', 'confirmSwitch'])
})

test('canceling deletion makes no request and confirming deletes only this local scene', t => {
  const { click, root, calls } = mount(t)
  click('Delete local scene')
  assert.match(root.textContent, /external provider may keep/)
  click('Cancel')
  assert.equal(calls.length, 0)
  click('Delete local scene')
  click('Confirm deletion')
  assert.ok(calls[0].type === 'deleteScene' && calls[0].sceneId === scene.id)
})

test('a recap is user-written, previewed verbatim and never dispatched without confirmation', t => {
  const { change, click, calls, update, root } = mount(t, first, SceneHandoffView)
  change('transfer', 'recap')
  click('Preview transfer')
  assert.equal(calls.length, 0)
  change('recap', 'A storm.\n\nA lantern.')
  click('Preview transfer')
  const action = calls[0]
  assert.ok(action.type === 'previewSwitch' && action.transfer.kind === 'recap')
  const recap: SwitchPreview = {
    ...preview, categories: ['text', 'character', 'pins', 'recap'], history: [],
    binding: { ...preview.binding, transfer: action.transfer },
  }
  update({ ...first, revision: 2, preview: recap })
  assert.ok(root.textContent.includes('A storm.\n\nA lantern.'))
  assert.doesNotMatch(root.textContent, /PRIVATE|Paint\?/)
  assert.equal(calls.length, 1)
})
