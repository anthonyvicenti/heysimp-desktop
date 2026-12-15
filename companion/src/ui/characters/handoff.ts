import { manualStoryId, type Dispatch, type HostView, type Intent, type Transfer } from '../../contracts/index.ts'
import { button, field, preserveFocus } from '../base/index.ts'
import { available, characterPresentation, controls, manualExplanation } from './common.ts'

export function SceneHandoffView(root: HTMLElement, dispatch: Dispatch) {
  const doc = root.ownerDocument
  const { el, input, select } = controls(doc)
  let current: HostView | undefined
  let disposed = false
  let busy = false
  let writerId = ''
  let transfer: Transfer = { kind: 'none' }
  let page = 0

  function draw(view: HostView) {
    const { scene, preview } = view
    root.replaceChildren(el('h2', 'Change writer'))
    if (!scene) return

    function action(title: string, intent: () => Intent) {
      const control = button(doc, title, () => {
        if (busy || disposed || current !== view || !root.contains(control)) return
        busy = true
        control.disabled = true
        dispatch({ ...intent(), id: crypto.randomUUID(), revision: view.revision })
      })
      return control
    }

    if (preview) {
      const { binding, categories, history } = preview
      const writer = view.writers.find(choice => choice.id === binding.id)
      const confirm = action('Confirm writer', () => ({ type: 'confirmSwitch', writerId: binding.id }))
      const cancel = action('Cancel transfer', () => ({ type: 'cancelSwitch' }))
      const destination = writer?.availability.destination
      if (!writer || !available(writer, view) || destination?.id !== binding.destination.id
        || destination.kind !== binding.destination.kind || preview.sceneId !== scene.id || preview.revision !== scene.revision) {
        root.append(el('p', 'This selection has changed. Cancel and preview it again.'), cancel)
        return
      }
      root.append(el('strong', writer.label + ' · ' + (destination.kind === 'device' ? 'This PC' : destination.id)))
      if (binding.id === manualStoryId) {
        root.append(el('p', manualExplanation))
      } else if (binding.mode === 'bound') {
        root.append(el('p', 'Only your next message. This story missed ' + preview.missed +
          (preview.missed === 1 ? ' exchange.' : ' exchanges.') + ' Send a separate recap yourself if you choose.'))
      } else {
        root.append(el('p', 'Your next message and these saved details may go to the writer. Longer histories may be shortened.'))
        if (categories.includes('character')) {
          const c = scene.character
          for (const value of [c.name, c.role, c.description, c.personality, c.opening]) {
            if (value) root.append(el('blockquote', value))
          }
        }
        if (categories.includes('pins')) {
          for (const pin of characterPresentation(view).facts) root.append(el('blockquote', pin.text))
        }
        if (categories.includes('recap') && binding.transfer.kind === 'recap') {
          root.append(el('h3', 'Your recap'), el('blockquote', binding.transfer.text))
        }
        root.append(el('p', history.length ? history.length + ' selected exchanges' : 'No previous exchanges.'))
        if (categories.includes('history')) {
          for (const pair of history.slice(page * 8, page * 8 + 8)) {
            root.append(el('blockquote', pair.user), el('blockquote', pair.assistant))
          }
          if (page > 0) root.append(button(doc, 'Earlier exchanges', () => { page--; draw(view) }))
          if ((page + 1) * 8 < history.length) root.append(button(doc, 'Later exchanges', () => { page++; draw(view) }))
        }
      }
      root.append(confirm, cancel)
      return
    }

    page = 0
    const choices = view.writers.filter(choice => choice.kind !== 'sample' && choice.id !== view.writerId && available(choice, view))
    if (!choices.length) {
      root.append(el('p', 'Check available writers in Setup. Your current scene stays on this PC.'))
      return
    }
    const recipient = choices.find(choice => choice.id === writerId) ?? choices[0]
    if (writerId !== recipient.id) transfer = { kind: 'none' }
    writerId = recipient.id
    const writer = select('recipient', choices.map(c => [c.id, c.label]), writerId)
    writer.onchange = () => {
      writerId = writer.value
      transfer = { kind: 'none' }
      preserveFocus(root, () => draw(view))
    }
    root.append(field('New writer', writer))
    const show = action('Preview transfer', () => ({ type: 'previewSwitch', writerId, transfer }))
    if (recipient.id === manualStoryId) {
      root.append(el('p', manualExplanation))
    } else if (recipient.kind === 'story') {
      root.append(el('p', 'Only the next line goes to an existing story.'))
    } else {
      const last = scene.exchanges.at(-1)?.sequence ?? 0
      const options = select('transfer', [
        ['none', 'Start fresh'], ['range', 'Selected exchanges', last === 0], ['recap', 'My own recap'],
      ], transfer.kind)
      options.onchange = () => {
        transfer = options.value === 'recap' ? { kind: 'recap', text: '' }
          : options.value === 'range' ? { kind: 'range', from: last, to: last } : { kind: 'none' }
        preserveFocus(root, () => draw(view))
      }
      root.append(field('Earlier writing', options))
      function validate() {
        show.disabled = transfer.kind === 'recap' ? !transfer.text.trim() : transfer.kind === 'range'
          && (!Number.isInteger(transfer.from) || !Number.isInteger(transfer.to)
            || transfer.from < 1 || transfer.to > last || transfer.from > transfer.to)
      }
      if (transfer.kind === 'range') {
        root.append(el('p', 'Choose whole exchanges from 1 to ' + last + '.'))
        for (const key of ['from', 'to'] as const) {
          const control = input(key, String(transfer[key]), value => {
            if (transfer.kind === 'range') transfer = { ...transfer, [key]: Number(value) }
            validate()
          })
          control.setAttribute('type', 'number')
          root.append(field(key === 'from' ? 'First exchange' : 'Last exchange', control))
        }
      }
      if (transfer.kind === 'recap') root.append(field('Recap', input('recap', transfer.text, text => {
        transfer = { kind: 'recap', text }
        validate()
      }, 3)))
      validate()
    }
    root.append(show)
  }

  return {
    update(view: HostView) {
      if (disposed || (current && view.revision < current.revision)) return
      if (view.scene?.id !== current?.scene?.id || view.writerId !== current?.writerId || (current?.preview && !view.preview)) {
        transfer = { kind: 'none' }
      }
      current = view
      busy = false
      preserveFocus(root, () => draw(view))
    },
    dispose() { disposed = true; current = undefined; root.replaceChildren() },
  }
}
