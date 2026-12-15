import { button, field } from '../base/index.ts'
import type { Fact, FieldSpec } from '../../contracts/index.ts'
import { fact } from '../../studio/index.ts'

export function formControls(doc: Document, edit: (redraw?: boolean) => void, warn: (text: string) => void) {
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
    const node = doc.createElement(tag)
    if (className) node.className = className
    if (text) node.textContent = text
    return node
  }
  function task(title: string, fn: () => void, key = title) {
    const item = button(doc, title, () => {
      if (!item.isConnected || item.disabled) return
      try { fn() } catch (error) { warn(error instanceof Error ? error.message : 'Check the current field.') }
    })
    item.dataset.focus = key
    return item
  }
  function modify(title: string, fn: () => void, key: string) {
    return task(title, () => { fn(); edit(true) }, key)
  }
  function grid(...items: HTMLElement[]) {
    const row = el('div', '', 'studio-grid')
    row.append(...items)
    return row
  }
  function text(label: string, path: string, value: string, set: (value: string) => void, max = 80, structural = false) {
    const input = max > 150 ? el('textarea') : el('input')
    input.value = value
    input.maxLength = max
    input.dataset.focus = path
    if (structural) {
      input.onchange = () => {
        try { set(input.value); edit(true) } catch (error) {
          input.value = value
          warn(error instanceof Error ? error.message : 'Choose a unique name.')
        }
      }
    } else input.oninput = () => { set(input.value); edit() }
    return field(label, input)
  }
  function number(label: string, path: string, value: number, set: (value: number) => void) {
    const control = text(label, path, String(value), v => set(v === '' ? NaN : Number(v)))
    const input = control.querySelector('input')!
    input.type = 'number'
    input.step = 'any'
    return control
  }
  function select(label: string, path: string, value: string, choices: Record<string, string>,
    set: (value: string) => void, structural = true) {
    const input = el('select')
    input.dataset.focus = path
    for (const [key, name] of Object.entries(choices)) {
      const item = el('option', name)
      item.value = key
      input.append(item)
    }
    input.value = value
    input.onchange = () => { set(input.value); edit(structural) }
    return field(label, input)
  }
  function toggle(label: string, path: string, checked: boolean, set: (value: boolean) => void) {
    const input = el('input')
    input.type = 'checkbox'
    input.checked = checked
    input.dataset.focus = path
    input.onchange = () => { set(input.checked); edit(true) }
    const wrapper = el('label', '', 'studio-toggle')
    wrapper.append(input, label)
    return wrapper
  }
  function scalar(label: string, path: string, value: Fact | null, spec: FieldSpec | undefined,
    set: (value: Fact | null) => void, allowUnknown = true) {
    const initial = value == null ? '' : String(value)
    if (spec?.type === 'boolean' || spec?.type === 'choice') {
      const options: Record<string, string> = spec.type === 'boolean' ? { true: 'Yes', false: 'No' }
        : Object.fromEntries(("values" in spec ? spec.values : []).map(v => [v, v]))
      return select(label, path, initial, allowUnknown ? { '': 'Unknown', ...options } : options,
        value => set(fact(value, spec)), false)
    }
    const numeric = spec?.type === 'integer' || spec?.type === 'number'
    const result = text(label, path, initial, value => set(fact(value, spec)), numeric ? 32 : 512)
    const input = result.querySelector('input,textarea')!
    if (allowUnknown) input.setAttribute('placeholder', 'Unknown')
    if (numeric) input.setAttribute('inputmode', 'decimal')
    return result
  }
  return { el, task, modify, grid, text, number, select, toggle, scalar }
}
export type Form = ReturnType<typeof formControls>
