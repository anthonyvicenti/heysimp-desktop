import type { HostView } from '../../contracts/index.ts'
import { isPortrait, type AvatarChoice } from '../../avatar/portrait.ts'
import { button } from '../base/index.ts'

export function portraitImage(doc: Document, value: string, name: string) {
  const fallback = doc.createElement('span')
  fallback.className = 'stage-initials'
  fallback.textContent = name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase() || '✦'
  if (!isPortrait(value)) return fallback
  const image = doc.createElement('img')
  image.className = 'local-portrait'
  image.alt = name
  image.draggable = false
  image.onerror = () => image.replaceWith(fallback)
  image.src = value
  return image
}

type View = HostView & { avatarImage?: string; avatarChoices?: readonly AvatarChoice[] }

/** Reuse the existing character editor's selection and explicit Save. */
export function avatarPicker(root: HTMLElement, view: View, pick: () => void, active = view.character.portrait) {
  if (view.screen !== 'character' || !view.avatarChoices) return
  const select = root.querySelector<HTMLSelectElement>('select[name="portrait"]')
  if (!select || root.querySelector('.avatar-picker')) return
  const doc = root.ownerDocument
  const restore = select.selectedIndex === -1
  for (const { id, label } of view.avatarChoices) {
    const option = doc.createElement('option')
    option.value = id
    option.textContent = label
    select.append(option)
  }
  if (restore && active && view.avatarChoices.some(item => item.id === active)) select.value = active
  const row = doc.createElement('div')
  row.className = 'avatar-picker'
  if (view.avatarImage) {
    const preview = portraitImage(doc, view.avatarImage, view.character.name)
    function refresh() { preview.hidden = view.character.portrait !== select!.value }
    refresh()
    select.addEventListener('change', refresh)
    row.append(preview)
  }
  const add = button(doc, 'Import portrait', () => { if (row.isConnected) pick() })
  add.dataset.focus = 'avatar-import'
  const note = doc.createElement('small')
  note.textContent = 'Use a PNG or JPEG from this PC. Portraits stay separate from shared files.'
  row.append(add, note)
  select.closest('label')?.after(row)
}
