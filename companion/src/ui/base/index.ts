/** Build in the supplied document, including in headless renderer tests. */
export function button(doc: Document, text: string, onClick: () => void) {
  const control = doc.createElement('button')
  control.type = 'button'
  control.textContent = text
  control.onclick = onClick
  return control
}

/** Wrap a form control in its visible label without sharing global IDs. */
export function field(
  text: string, control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
) {
  const label = control.ownerDocument.createElement('label')
  label.append(text, control)
  return label
}

/** Preserve the cursor across a redraw using the stable data-focus value. */
export function preserveFocus(root: HTMLElement, draw: () => void) {
  const active = root.ownerDocument.activeElement
  const key = active && root.contains(active) ? active.getAttribute('data-focus') : null
  const input = textControl(active)
  const start = input?.selectionStart
  const end = input?.selectionEnd
  draw()
  if (!key) return
  const target = [...root.querySelectorAll<HTMLElement>('[data-focus]')]
    .find(element => element.dataset.focus === key)
  if (!target) return
  target.focus({ preventScroll: true })
  const next = textControl(target)
  if (next && next.selectionStart !== null && start != null && end != null) {
    next.setSelectionRange(start, end)
  }
}

function textControl(element: Element | null) {
  if (element?.tagName === 'TEXTAREA' || element?.tagName === 'INPUT') {
    return element as HTMLTextAreaElement | HTMLInputElement
  }
  return null
}
