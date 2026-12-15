import { avatarPicker } from '../stage/portrait.ts'
import type { Character, Dispatch, HostView, Intent, Pin } from '../../contracts/index.ts'
import { button, field, preserveFocus } from '../base/index.ts'
import { available, characterPresentation, controls } from './common.ts'
import { SceneHandoffView } from './handoff.ts'

export { characterPresentation, SceneHandoffView }

export function CharacterView(root: HTMLElement, dispatch: Dispatch) {
  const doc = root.ownerDocument
  const { el, input, select } = controls(doc)
  const transfer = el('section', '', 'character-transfer')
  const handoff = SceneHandoffView(transfer, action => {
    if (!busy) send(action)
  })
  let current: HostView | undefined
  let disposed = false
  let busy = false
  let saving: Character | undefined
  let draft: Character | undefined
  let notes: Pin[] | undefined
  let title = ''
  let advanced = false
  let confirm: 'delete' | 'archive' | undefined
  let scenePage = 0
  const notePage = new Map<boolean, number>()

  function send(intent: Intent) {
    if (!current || disposed || busy) return
    busy = true
    root.setAttribute('aria-busy', 'true')
    dispatch({ ...intent, revision: current.revision, id: crypto.randomUUID() })
  }

  function draw(view: HostView) {
    const { character, scene } = view
    const model = characterPresentation(view)
    const person = draft ?? character
    const creating = character.id !== person.id
    const characters = view.characters ?? [character]
    function refresh() { preserveFocus(root, () => draw(view)) }
    function control(label: string, click: () => void, className = '') {
      const item = button(doc, label, () => {
        if (!busy && !disposed && current === view && root.contains(item)) click()
      })
      item.className = className
      item.dataset.focus = label
      return item
    }

    const wrapper = el('div', '', 'characters')
    const left = el('div')
    const right = el('div')
    const editor = el('section', '', 'character-editor')
    const heading = el('h1', creating ? 'New character' : character.name)
    const links = el('div', '', 'character-actions')
    function jump(label: string, region: HTMLElement) {
      links.append(control(label, () => {
        const target = region.querySelector('h2')
        if (!target) return
        target.tabIndex = -1
        target.focus({ preventScroll: true })
        target.scrollIntoView?.({ block: 'start' })
      }))
    }
    editor.append(el('small', 'Your local character'), heading, links, el('p', model.owner),
      el('small', 'Changes apply to every scene with this character. Installed editions stay unchanged.'))
    if (view.savedCharacterId && view.savedCharacterId !== character.id) {
      const characterId = view.savedCharacterId
      editor.append(el('p', 'Saved on this PC. Select the saved character to continue.'),
        control('Retry selection', () => send({ type: 'selectCharacter', characterId })))
    }
    const unsaved = el('small', 'Unsaved character edits. Save before leaving this screen.')
    unsaved.hidden = !draft
    editor.append(unsaved)
    const save = control('Save character', () => {
      saving = draft ?? person
      send({ type: 'saveCharacter', character: saving })
    }, 'primary')
    save.disabled = !person.name.trim()
    function edit(key: keyof Pick<Character, 'name' | 'role' | 'description' | 'opening' | 'personality'>,
      label: string, rows = 0) {
      return field(label, input(key, person[key] ?? '', value => {
        draft = { ...(draft ?? person), [key]: value }
        unsaved.hidden = false
        save.disabled = !draft.name.trim()
      }, rows))
    }
    const art = select('portrait', [['', 'Initials'], ['harbor', 'Harbor portrait']], person.portrait ?? '')
    art.onchange = () => {
      const { portrait: _old, ...rest } = draft ?? person
      unsaved.hidden = false
      draft = art.value ? { ...rest, portrait: art.value } : rest
    }
    editor.append(edit('name', 'Name'), edit('description', 'Description (optional)', 2), field('Portrait', art))
    const details = el('details')
    details.open = advanced
    details.ontoggle = () => { if (root.contains(details)) advanced = details.open }
    details.append(el('summary', 'Personality, opening and voice'),
      edit('role', 'Role'), edit('personality', 'Personality', 2), edit('opening', 'Opening line', 2))
    const selectedVoice = view.voice.mode === 'on' ? view.voice.voiceId : ''
    const voice = select('voice', [['', 'Text only'], ...view.voices.map((choice): [string, string, boolean] =>
      [choice.id, choice.label, !available(choice, view)])], selectedVoice)
    const applyVoice = control('Apply voice', () => send({
      type: 'selectVoice', voice: voice.value ? { mode: 'on', voiceId: voice.value } : { mode: 'off' },
    }))
    const canApply = () => { applyVoice.disabled = !voice.selectedOptions.length || voice.selectedOptions[0].disabled }
    voice.onchange = canApply
    canApply()
    details.append(field('Voice for all scenes', voice), el('small', 'Applying a voice lets it read future replies aloud.'),
      applyVoice)
    const actions = el('div', '', 'character-actions')
    actions.append(save, control('Discard edits', () => { draft = undefined; refresh() }))
    if (!creating) actions.append(control('New character', () => {
      draft = { id: crypto.randomUUID(), name: '', role: '', opening: '' }
      refresh()
      root.querySelector<HTMLInputElement>('[name=name]')?.focus()
    }))
    editor.append(details, actions)
    left.append(editor)

    const stories = el('section')
    jump('Scenes', stories)
    stories.append(el('h2', 'Your scenes'))
    const start = scenePage * 8
    for (const item of view.scenes.slice(start, start + 8)) {
      const owner = characters.find(c => c.id === item.characterId)
      const row = control(item.title + ' · ' + (owner?.name ?? 'Saved character'),
        () => send({ type: 'selectScene', sceneId: item.id }), 'character-scene')
      if (scene?.id === item.id) row.setAttribute('aria-current', 'true')
      stories.append(row)
    }
    if (scenePage) stories.append(control('Earlier scenes', () => { scenePage--; refresh() }))
    if (view.scenes.length > start + 8) stories.append(control('More scenes', () => { scenePage++; refresh() }))
    const owners = characters.filter(c => !c.archived)
    if (owners.length) {
      const owner = select('owner', owners.map(c => [c.id, c.name]),
        owners.find(c => c.id === character.id)?.id ?? owners[0].id)
      stories.append(field('Character for a new scene', owner), field('Scene title', input('sceneTitle', title, value => { title = value })),
        control('Start new scene', () => send({ type: 'newScene', characterId: owner.value, title })))
    }
    right.append(stories)

    if (scene) {
      const pins = el('section')
      jump('Facts and notes', pins)
      jump('Writer', transfer)
      pins.append(el('h2', 'Facts and notes · ' + scene.title), el('p', model.bound
        ? 'Facts and notes stay here while using an existing story.'
        : 'Facts may go to this scene’s writer. Private notes stay out of writer requests.'))
      notes ??= [...scene.pins]
      const notice = el('small', 'Unsaved notes. Use Save facts and notes before leaving.')
      notice.hidden = JSON.stringify(notes.filter(p => p.text.trim())) === JSON.stringify(scene.pins)
      pins.append(notice)
      for (const approved of [true, false]) {
        const label = approved ? 'Fact for writer' : 'Private local note'
        const group = notes.filter(pin => pin.approved === approved)
        if (!group.some(pin => !pin.text)) {
          const blank = { id: crypto.randomUUID(), text: '', approved }
          notes.push(blank)
          group.push(blank)
        }
        const last = Math.floor((group.length - 1) / 5)
        const page = Math.min(notePage.get(approved) ?? 0, last)
        for (const pin of group.slice(page * 5, page * 5 + 5)) {
          const row = el('div', '', 'character-note')
          const area = input(pin.id, pin.text, text => {
            notice.hidden = false
            notes = notes?.map(item => item.id === pin.id ? { ...item, text } : item)
          }, 2)
          area.dataset.kind = approved ? 'fact' : 'private'
          row.append(field(label, area))
          if (pin.text) row.append(control('Remove', () => {
            notes = notes?.filter(item => item.id !== pin.id)
            refresh()
          }))
          pins.append(row)
        }
        const kind = approved ? 'facts' : 'notes'
        if (page > 0) pins.append(control('Previous ' + kind, () => { notePage.set(approved, page - 1); refresh() }))
        if (page < last) pins.append(control('Next ' + kind, () => { notePage.set(approved, page + 1); refresh() }))
      }
      pins.append(control('Save facts and notes', () => send({ type: 'savePins', pins: (notes ?? []).filter(p => p.text.trim()) })))
      right.append(pins, transfer)
      handoff.update(view)
    }

    const manage = el('section')
    manage.append(el('h2', 'Manage local work'),
      el('small', 'Archiving hides a character from new scenes. It keeps their writing. Removing a module is separate.'))
    if (confirm === 'delete' && scene) {
      manage.append(el('p', 'Delete “' + scene.title + '” and its notes from this PC? Other scenes and private backup files stay intact. An external provider may keep its own copy.'),
        control('Confirm deletion', () => send({ type: 'deleteScene', sceneId: scene.id }), 'character-danger'))
    } else if (confirm === 'archive') {
      manage.append(el('p', 'Archive ' + character.name + '?'),
        control('Confirm archive', () => send({ type: 'archiveCharacter', characterId: character.id })))
    }
    if (confirm) manage.append(control('Cancel', () => { confirm = undefined; refresh() }))
    else {
      if (!character.archived) manage.append(control('Archive character', () => { confirm = 'archive'; refresh() }))
      if (scene) manage.append(control('Delete local scene', () => { confirm = 'delete'; refresh() }, 'character-danger'))
    }
    left.append(manage)
    wrapper.append(left, right)
    root.replaceChildren(wrapper)
    avatarPicker(root, view, () => send({ type: 'importPortrait' }), person.portrait)
  }

  return {
    update(view: HostView) {
      if (disposed || (current && view.revision < current.revision)) return
      if (view.character.id !== current?.character.id || (saving && draft === saving && view.savedCharacterId === saving.id)) draft = undefined
      saving = undefined
      if (view.scene?.id !== current?.scene?.id) {
        notes = undefined
        notePage.clear()
        title = ''
        scenePage = Math.max(0, Math.floor(view.scenes.findIndex(s => s.id === view.scene?.id) / 8))
      }
      current = view
      confirm = undefined
      busy = false
      root.removeAttribute('aria-busy')
      preserveFocus(root, () => draw(view))
    },
    dispose() {
      disposed = true
      current = undefined
      handoff.dispose()
      root.removeAttribute('aria-busy')
      root.replaceChildren()
    },
  }
}
