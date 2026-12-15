import { manualStoryId, type Choice, type HostView } from '../../contracts/index.ts'

export const manualExplanation = 'You copy your line into the story app and paste its reply here. Open Companion sends nothing to your story.'

export function characterPresentation(view: HostView) {
  const { scene, character } = view
  const bound = scene?.writer?.mode === 'bound'
  return {
    bound,
    owner: scene?.writer?.id === manualStoryId ? manualExplanation : bound
      ? 'Your story app controls this session. Only the next line goes there. Name and appearance change here only.'
      : 'You control this character. Your writer can receive saved character details and the facts you choose for this scene.',
    scenes: view.scenes.filter(item => item.characterId === character.id),
    facts: scene?.pins.filter(pin => pin.approved) ?? [],
    notes: scene?.pins.filter(pin => !pin.approved) ?? [],
  }
}

export function available(choice: Choice, view: HostView) {
  const { destination, status } = choice.availability
  const decision = choice.decision
  return status === 'ready' && destination.kind !== 'unknown' && !(view.localOnly && destination.kind === 'remote')
    && (!decision || ((decision.allowed || decision.reason === 'grant-required')
      && decision.destination.id === destination.id && decision.destination.kind === destination.kind))
}

export function controls(doc: Document) {
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
    const node = doc.createElement(tag)
    node.textContent = text
    node.className = className
    return node
  }

  function input(key: string, initial: string, change: (value: string) => void, rows = 0) {
    const node = rows ? el('textarea') : el('input')
    if (rows) node.setAttribute('rows', String(rows))
    node.dataset.focus = key
    node.name = key
    node.value = initial
    node.oninput = () => change(node.value)
    return node
  }

  function select(key: string, items: [string, string, boolean?][], initial: string) {
    const node = el('select')
    node.name = key
    node.dataset.focus = key
    for (const [value, label, disabled] of items) {
      const item = el('option', label)
      item.value = value
      item.disabled = !!disabled
      node.append(item)
    }
    node.value = initial
    return node
  }
  return { el, input, select }
}
