import type { HostView, RegistryEntry } from '../../contracts/index.ts'
import { button, field, preserveFocus } from '../base/index.ts'
import { describe, elements, size, type CatalogAction, type CatalogView, type Edition } from './model.ts'

export { Review } from './review.ts'
export type { Assessment, CatalogAction, CatalogView, Edition } from './model.ts'

type View = Pick<HostView, 'screen' | 'revision' | 'modules' | 'studio'> & {
  readonly catalog?: CatalogView
  readonly library?: { readonly preview?: unknown }
}

const perPage = 6

/** Rendering, expanding, typing and filtering all operate on the supplied
 * snapshot. The only network-capable intents are Refresh and Load preview. */
export function Discover(root: HTMLElement, send: (action: CatalogAction) => void) {
  const doc = root.ownerDocument
  const el = elements(doc)
  let current: View | undefined
  let disposed = false
  let open = false
  let query = ''
  let page = 0
  let filter = 'all'
  let waiting = false

  function draw(view: View) {
    const { modules } = view
    root.replaceChildren()
    if (!view.catalog || view.screen !== 'library' || view.studio || view.library?.preview || modules?.review) return
    const catalog = view.catalog
    const installed = modules?.installed ?? []
    const run = modules?.run
    const pinned = run?.status !== 'stopped' ? run?.installationId : undefined
    const panel = el('section', '', 'library discover')
    const head = el('div', '', 'module-head')
    const alert = el('p', catalog.error, 'discover-error')
    alert.setAttribute('role', 'alert')
    const working = !!catalog.working
    const enabled = catalog.enabled !== false
    const expanded = open || working || !!catalog.pending || !!catalog.error
    function control(label: string, key: string, fn: () => void) {
      const item = button(doc, label, () => {
        if (!disposed && current === view && root.contains(item) && !item.disabled) fn()
      })
      item.dataset.focus = 'discover-' + key
      return item
    }
    function command(label: string, key: string, action: CatalogAction) {
      const item = control(label, key, () => {
        if (waiting) return
        waiting = true
        try { send(action) }
        catch {
          waiting = false
          alert.textContent = 'Could not reach the app. Try again.'
        }
      })
      item.disabled = action.type !== 'cancel' && (working || (!enabled && action.type !== 'dismiss'))
      return item
    }

    const heading = el('div')
    const title = el('h2', expanded ? 'Discover' : 'Find an activity')
    title.tabIndex = -1
    title.dataset.focus = 'discover-title'
    heading.append(title)
    if (catalog.checkedAt !== undefined) {
      const last = new Date(catalog.checkedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      heading.append(el('small', 'Last checked ' + last + (catalog.expired ? ' · Expired' : '')))
    } else heading.append(el('small', enabled ? 'No catalog check yet.' : 'The catalog is offline. Import a file to get started.'))
    head.append(heading)
    if (!working && !catalog.pending && !catalog.error) {
      const toggle = control(expanded ? 'Close Discover' : 'Discover', 'toggle', () => {
        open = !expanded
        draw(view)
        focus(open ? 'search' : 'toggle')
      })
      toggle.setAttribute('aria-expanded', String(expanded))
      head.append(toggle)
    }
    panel.append(head)
    root.append(panel)
    if (!expanded) return
    if ((!catalog.pending || enabled) && (!enabled || catalog.offline || (catalog.expired && catalog.checkedAt !== undefined))) {
      panel.append(el('p', !enabled || catalog.offline
        ? 'Offline. You can search saved listings, import a file or use installed editions.'
        : 'Refresh to check new releases and revocations. Installed modules remain available offline.', 'discover-note'))
    }
    if (catalog.working) {
      const row = el('div', '', 'module-actions')
      const progress = el('progress')
      progress.setAttribute('aria-label', catalog.working)
      const status = el('span', catalog.working)
      status.setAttribute('role', 'status')
      row.append(progress, status, command('Cancel download', 'cancel', { type: 'cancel' }))
      panel.append(row)
    }

    function handoff(link: Edition, retry: boolean) {
      const { request, reason, entry } = describe(catalog, link, installed, pinned)
      const card = el('div', '', 'discover-request')
      card.append(el('strong', retry ? 'Download interrupted' : 'Shared link'),
        el('p', link.qualifiedId + ' · Edition ' + link.edition))
      if (entry) card.append(el('h3', entry.title), el('small', size(entry.size)))
      if (!enabled) card.append(el('p', 'Dismiss this link, then choose Import a file in Library to review a .heymod copy.'))
      else if (reason) card.append(el('p', reason))
      else if (!retry) card.append(el('p', 'Load this exact release from the catalog for review. Nothing will start.'))
      const actions = el('div', '', 'module-actions')
      if (enabled && !reason) {
        const load = command(retry ? 'Retry' : 'Load preview', 'load', request)
        load.className = 'primary'
        actions.append(load)
      }
      actions.append(command('Dismiss', 'dismiss', { type: 'dismiss' }))
      card.append(actions)
      panel.append(card)
    }
    panel.append(alert)
    if (!working) {
      if (catalog.retry) handoff(catalog.retry, true)
      else if (catalog.pending) handoff(catalog.pending, false)
      else if (catalog.error) {
        const row = el('div', '', 'module-actions')
        row.append(command('Retry', 'retry', { type: 'refresh' }), command('Dismiss', 'dismiss', { type: 'dismiss' }))
        panel.append(row)
      }
    }
    // A link or retry is pinned to one exact edition. Resolve or dismiss it
    // before offering a different preview.
    if (catalog.retry || catalog.pending) return
    if (pinned) panel.append(el('small', 'Updates take effect on the next run. Your current run keeps its edition.'))
    const controls = el('div', '', 'discover-filters')
    const search = el('input')
    search.type = 'search'
    search.value = query
    search.placeholder = 'Title, publisher or tag'
    search.maxLength = 120
    search.dataset.focus = 'discover-search'
    const select = el('select')
    select.dataset.focus = 'discover-filter'
    for (const [key, name] of [['all', 'All releases'], ['compatible', 'Compatible'], ['ready', 'Tools ready'], ['updates', 'Updates']]) {
      const option = el('option', name)
      option.value = key
      select.append(option)
    }
    select.value = filter
    controls.append(field('Search on this PC', search), field('Show', select))
    if (enabled && !catalog.pending && !catalog.retry && !catalog.error) {
      const refresh = command('Refresh', 'refresh', { type: 'refresh' })
      refresh.title = 'Check for updates and revocations'
      controls.append(refresh)
    }
    const results = el('div', '', 'discover-results')
    const counter = el('small')
    counter.setAttribute('role', 'status')
    panel.append(controls, counter, results)
    if (catalog.checkedAt !== undefined && !catalog.expired) {
      for (const copy of installed) {
        if (copy.origin !== 'catalog' || copy.revoked) continue
        const entry = catalog.entries.find(item => item.digest === copy.digest)
        if (!entry || catalog.assessments?.[copy.digest]?.withdrawn) {
          panel.append(el('small', copy.title + ' · ' + copy.edition +
            ' is no longer listed. A withdrawn release can still run unless revoked.', 'discover-note'))
        }
      }
    }
    function result(item: RegistryEntry) {
      const { request, reason, update, facts, copy } = describe(catalog, item, installed, pinned)
      const card = el('article', '', 'discover-entry')
      const body = el('div')
      const name = el('h3', item.title)
      body.append(name, el('small', item.publisherId + ' · Edition ' + item.edition + ' · ' + size(item.size)),
        el('p', item.summary))
      if (item.tags.length) body.append(el('small', item.tags.join(' · '), 'discover-tags'))
      if (facts?.needs?.length) body.append(el('p', 'Needs setup · ' + facts.needs.join(' · ')))
      if (item.changelog) {
        const info = el('details')
        info.append(el('summary', 'Release notes'), el('p', item.changelog))
        body.append(info)
      }
      card.append(body)
      const tools = el('div', '', 'discover-choice')
      if (reason) {
        tools.append(el('span', reason, 'library-state'))
      } else {
        const load = command(update ? 'Review update' : 'Load preview', item.qualifiedId + '@' + item.edition, request)
        load.setAttribute('aria-label', load.textContent + ' · ' + item.title + ' ' + item.edition)
        tools.append(el('small', update ? 'Update from ' + copy?.edition : 'Compatible'), load)
      }
      card.append(tools)
      return card
    }

    function list() {
      const tokens = query.toLowerCase().trim().split(/\s+/)
      const matches = catalog.entries.filter(item => {
        const text = [item.title, item.publisherId, item.qualifiedId, ...item.tags].join(' ').toLowerCase()
        if (!tokens.every(token => text.includes(token))) return false
        const facts = catalog.assessments?.[item.digest]
        if (facts?.withdrawn) return false
        if (filter === 'all') return true
        if (!item.hostVersions.includes(2) || facts?.revoked) return false
        if (filter === 'ready') return facts?.needs?.length === 0
        if (filter === 'updates') return describe(catalog, item, installed).update
        return true
      })
      const last = Math.max(0, Math.ceil(matches.length / perPage) - 1)
      page = Math.min(page, last)
      results.replaceChildren()
      counter.textContent = matches.length ? matches.length + (matches.length === 1 ? ' release' : ' releases') +
        (last ? ' · Page ' + (page + 1) + ' of ' + (last + 1) : '') : ''
      if (!matches.length) {
        results.append(el('p', !catalog.entries.length
          ? enabled ? 'No saved listings. Refresh to check the catalog.' : 'No saved listings on this PC.'
          : filter === 'ready' ? 'No matching releases with confirmed tools. Choose All releases to review requirements.'
          : 'No matching releases. Try another search or filter.', 'discover-note'))
      }
      for (const item of matches.slice(page * perPage, (page + 1) * perPage)) results.append(result(item))
      if (last) {
        const nav = el('div', '', 'module-actions')
        for (const direction of [-1, 1]) {
          const move = control(direction === -1 ? 'Previous' : 'Next', 'page-' + direction, () => {
            page += direction
            list()
            results.querySelector('h3')?.focus()
          })
          move.disabled = page + direction < 0 || page + direction > last
          nav.append(move)
        }
        results.append(nav)
        const first = results.querySelector('h3')
        if (first) first.tabIndex = -1
      }
    }
    search.oninput = () => {
      if (!root.contains(search)) return
      query = search.value
      page = 0
      list()
    }
    select.onchange = () => {
      if (!root.contains(select)) return
      filter = select.value
      page = 0
      list()
    }
    list()
  }

  function focus(key: string) {
    root.querySelector<HTMLElement>('[data-focus="discover-' + key + '"]:not(:disabled)')?.focus()
  }
  return {
    update(view: View) {
      if (disposed || (current && current.revision >= view.revision)) return
      const previous = current?.catalog
      current = view
      waiting = false
      preserveFocus(root, () => draw(view))
      if (view.catalog?.working && !previous?.working) focus('cancel')
      else if ((view.catalog?.pending && !previous?.pending) || (view.catalog?.retry && !previous?.retry)) focus('title')
      else if (previous?.working && !view.catalog?.working) focus(view.catalog?.error ? 'title' : 'search')
      else if ((previous?.error || previous?.pending || previous?.retry) &&
        !(view.catalog?.error || view.catalog?.pending || view.catalog?.retry)) focus(open ? 'search' : 'toggle')
    },
    dispose() {
      disposed = true
      current = undefined
      root.replaceChildren()
    },
  }
}
