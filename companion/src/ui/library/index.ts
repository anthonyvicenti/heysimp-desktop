import type { HostView, Offer } from '../../contracts/index.ts'
import { button, preserveFocus } from '../base/index.ts'
import type { ImportMode, LibraryIntent, LibraryModule, LibraryOperation, LibraryPreview, LibraryState } from './types.ts'

export type * from './types.ts'

const operations: Record<LibraryOperation, string> = {
  activate: 'Enable', disable: 'Disable', remove: 'Remove', rollback: 'Roll back', restore: 'Restore purchase',
}

const confirmations: Record<LibraryPreview['kind'], string> = {
  install: 'Install', update: 'Install update', share: 'Save setup file',
  activate: 'Enable with selected access', disable: 'Confirm disable', remove: 'Confirm removal',
  rollback: 'Restore previous edition', restore: 'Restore purchased edition',
}

function price(offer: Offer) {
  const { billing, seller, price, allowance, renewal, edition } = offer
  const label = { free: 'Free', permanent: 'One time', subscription: 'Recurring', usage: 'Per use' }[billing]
  const terms = [seller, edition, label, price || 'Price unknown']
  if (allowance) terms.push(allowance)
  else if (billing === 'subscription' || billing === 'usage') terms.push('Usage limit unknown')
  if (billing === 'subscription') terms.push(renewal || 'Renewal unknown')
  return terms.join(' · ')
}

/** Present only the host's reviewed fields, never the underlying profile, grant records or file. */
export function moduleReview(preview: LibraryPreview) {
  const { kind, downloadBytes, offers } = preview
  const installing = kind === 'install' || kind === 'update'
  const removing = kind === 'remove' || kind === 'disable'
  const sections: { title: string; lines: readonly string[] }[] = []
  function section(title: string, lines?: readonly string[], fallback = 'Not specified') {
    sections.push({ title, lines: lines?.length ? lines : [fallback] })
  }
  let note = ''
  if (kind === 'share') {
    section('Included in the setup', preview.fields)
    note = 'Private history, notes, story bindings, grants, receipts and restricted assets stay out of the shared file.'
  } else if (removing) {
    section('Affected scenes', preview.affectedScenes, preview.affectedScenes ? 'No linked scenes' : 'Impact unknown')
    section('Edits you keep', preview.retained)
    note = 'Subscriptions continue until you cancel with the seller.'
  } else {
    section('Compatibility', [preview.compatibility || 'Unknown'])
    section('Dependencies', preview.dependencies, preview.dependencies ? 'None' : 'Unknown')
    section('Download', [downloadBytes === undefined ? 'Size unknown'
      : downloadBytes === 0 ? 'No download' : downloadBytes.toLocaleString('en-US') + ' bytes'])
    section('Where data goes', preview.destinations, preview.destinations ? 'No data transfer' : 'Unknown')
    section('Prices and limits', offers?.map(price), 'Cost unknown')
    if (installing) note = 'Installation leaves new features off. Review access separately before enabling them.'
  }
  if (kind === 'update' || preview.changes?.length) section('What changes', preview.changes)
  return { sections, note, installing, removing, confirm: confirmations[kind] }
}

type View = HostView & { readonly library?: LibraryState }
const pageSize = 8

export function LibraryView(root: HTMLElement, dispatch: (intent: LibraryIntent) => void) {
  const doc = root.ownerDocument
  let current: View | undefined
  let disposed = false
  let busy = false
  let page = 0

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
    const node = doc.createElement(tag)
    node.textContent = text
    if (className) node.className = className
    return node
  }

  function draw(view: View) {
    const state = view.library
    const wrapper = el('section', '', 'library')
    const status = el('p', '', 'library-status')
    status.setAttribute('role', 'status')
    wrapper.append(status)

    function action(label: string, intent: () => LibraryIntent, focus: string = label) {
      const control = button(doc, label, () => {
        if (busy || disposed || current !== view || !root.contains(control)) return
        busy = true
        wrapper.setAttribute('aria-busy', 'true')
        status.textContent = 'Working…'
        try {
          dispatch(intent())
        } catch {
          busy = false
          wrapper.removeAttribute('aria-busy')
          status.textContent = 'Could not reach the app. Try again.'
        }
      })
      control.dataset.focus = focus
      return control
    }

    function installed(item: LibraryModule) {
      const row = el('article', '', 'library-module')
      const details = el('div')
      const state = el('span', item.enabled ? 'Enabled' : 'Off', 'library-state')
      const origin = item.origin === 'direct' ? 'Direct from creator' : item.origin === 'catalog' ? 'Catalog' : 'Local'
      details.append(el('h3', item.name), el('p', item.publisher + ' · Edition ' + item.edition + ' · ' + origin),
        el('small', item.capabilities.join(' · ')), state)
      const actions = el('div', '', 'library-actions')
      function review(operation: LibraryOperation) {
        const control = action(operations[operation], () => ({ type: 'review', operation, moduleId: item.id }),
          operation + '-' + item.id)
        control.setAttribute('aria-label', operations[operation] + ' ' + item.name)
        actions.append(control)
      }
      if (item.enabled) review('disable')
      else if (item.canActivate) review('activate')
      if (item.canRestore) review('restore')
      if (item.canRollback) review('rollback')
      review('remove')
      row.append(details, actions)
      return row
    }

    function review(preview: LibraryPreview) {
      const { id, kind, permissions = [] } = preview
      const model = moduleReview(preview)
      const title = el('h2', preview.name)
      title.tabIndex = -1
      wrapper.append(el('small', kind === 'share' ? 'Review your shared setup' : 'Review · ' + kind),
        title, el('p', preview.summary, 'library-summary'))
      const details = el('div', '', 'library-details')
      for (const section of model.sections) {
        const block = el('div')
        block.append(el('h3', section.title))
        for (const line of section.lines) block.append(el('p', line))
        details.append(block)
      }
      wrapper.append(details)

      const access = new Map<string, HTMLInputElement>()
      const confirm = (mode: ImportMode): LibraryIntent => ({
        type: 'confirm', previewId: id, mode,
        grants: [...access].filter(([, input]) => input.checked && !input.disabled).map(([key]) => key),
      })
      const apply = action(model.confirm, () => confirm('standard'))
      apply.className = model.removing ? 'library-destructive' : 'primary'
      function validate() {
        apply.disabled = !preview.canConfirm || (kind === 'activate' &&
          permissions.some(p => !p.optional && (p.denied || !access.get(p.id)?.checked)))
      }
      if (!model.removing && kind !== 'share') {
        const rights = el('section', '', 'library-permissions')
        rights.append(el('h3', 'Requested access'))
        if (!permissions.length) rights.append(el('p', preview.permissions ? 'None' : 'Not specified'))
        for (const permission of permissions) {
          const title = permission.label + (permission.optional ? ' · Optional' : ' · Required')
          const row = el('label')
          if (kind === 'activate') {
            const box = el('input')
            box.type = 'checkbox'
            box.dataset.focus = 'access-' + permission.id
            box.disabled = !!permission.denied
            box.onchange = validate
            access.set(permission.id, box)
            row.append(box)
          }
          const body = el('span')
          body.append(el('strong', title), el('small', permission.reason))
          if (permission.denied) body.append(el('small', 'Denied · stays off'))
          else if (kind !== 'activate') body.append(el('small', 'Pending separate approval'))
          row.append(body)
          rights.append(row)
        }
        wrapper.append(rights)
      }
      validate()

      if (kind !== 'share' && (preview.alternatives?.length || model.removing)) {
        const alternatives = el('div', '', 'library-actions')
        wrapper.append(el('h3', model.removing ? 'Available replacements' : 'Compatible alternatives'))
        for (const option of preview.alternatives ?? []) {
          alternatives.append(action('Review ' + option.label, () => ({
            type: 'alternative', previewId: id, choiceId: option.id,
          }), 'alternative-' + option.id))
        }
        if (!alternatives.childElementCount) alternatives.append(el('p', 'No replacements available'))
        wrapper.append(alternatives)
      }
      if (model.note) wrapper.append(el('p', model.note, 'library-note'))
      const actions = el('div', '', 'library-actions')
      actions.append(apply)
      if (model.installing && preview.characterOnly) {
        actions.append(action('Import character only', () => confirm('character')))
      }
      if (model.installing && preview.textOnly) {
        actions.append(action('Keep text only', () => confirm('text')))
      }
      actions.append(action('Cancel', () => ({ type: 'cancel', previewId: id })))
      wrapper.append(actions)
    }

    if (state?.preview) review(state.preview)
    else {
      wrapper.append(el('h2', view.modules ? 'Setups and backups' : 'Your library'))
      if (!view.modules && state?.catalog !== 'available') wrapper.append(el('p', 'Catalog unavailable. You can still import a file.'))
      const actions = el('div', '', 'library-actions')
      const load = action('Import a file', () => ({ type: 'import' }))
      load.className = 'primary'
      if (!view.modules) actions.append(load)
      const backup = action('Personal backup', () => ({ type: 'backup' }))
      backup.disabled = !!view.modules?.run && view.modules.run.status !== 'stopped'
      actions.append(action('Share a setup', () => ({ type: 'share' })), backup)
      wrapper.append(actions)
      if (!view.modules || state?.installed.length) {
        wrapper.append(el('h3', view.modules ? 'Other installed packs' : 'Installed modules'))
      }
      if (!state) wrapper.append(el('p', 'Installation details are unavailable.'))
      else if (!state.installed.length) {
        if (!view.modules) wrapper.append(el('p', 'No modules installed yet.'))
      }
      else {
        const last = Math.ceil(state.installed.length / pageSize) - 1
        page = Math.min(page, last)
        for (const item of state.installed.slice(page * pageSize, (page + 1) * pageSize)) wrapper.append(installed(item))
        if (last) {
          const pages = el('div', '', 'library-actions')
          for (const direction of [-1, 1]) {
            const move = button(doc, direction === -1 ? 'Previous page' : 'Next page', () => {
              if (busy || disposed || current !== view || !root.contains(move)) return
              page += direction
              preserveFocus(root, () => draw(view))
            })
            move.dataset.focus = 'library-page-' + direction
            move.disabled = page + direction < 0 || page + direction > last
            pages.append(move)
          }
          pages.append(el('small', 'Page ' + (page + 1) + ' of ' + (last + 1)))
          wrapper.append(pages)
        }
      }
    }
    wrapper.hidden = !!view.modules?.review && !state?.preview
    root.replaceChildren(wrapper)
  }

  return {
    update(view: View) {
      if (disposed || (current && view.revision < current.revision)) return
      const changed = current?.library?.preview?.id !== view.library?.preview?.id
      current = view
      busy = false
      preserveFocus(root, () => draw(view))
      if (changed) root.querySelector('h2')?.focus()
    },
    dispose() {
      disposed = true
      current = undefined
      root.replaceChildren()
    },
  }
}
