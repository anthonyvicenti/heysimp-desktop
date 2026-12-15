import { Review } from '../discover/index.ts'
import type { HostView, Intent, ModuleAction, ModuleReview, ModuleSummary } from '../../contracts/index.ts'
import { liveControls } from '../activities/live.ts'
import { playerPanel } from '../activities/player.ts'
import { button, preserveFocus } from '../base/index.ts'
import type { LibraryState } from './types.ts'

type View = HostView & { library?: LibraryState }
const inputs = { sample: 'Scripted replay', window: 'Selected window', image: 'Chosen image', connector: 'External connector' }

export function ModuleShelf(root: HTMLElement, act: (intent: Intent) => void) {
  const doc = root.ownerDocument
  const setup = liveControls(doc)
  const player = playerPanel(doc)
  let current: View | undefined
  let disposed = false
  let page = 0
  const perPage = 8

  function el<K extends keyof HTMLElementTagNameMap>(name: K, text = '', className = '') {
    const node = doc.createElement(name)
    node.textContent = text
    node.className = className
    return node
  }
  function source(item: ModuleSummary & { connector?: unknown; originRepo?: string }) {
    const execution = item.connector ? 'Runs local code' : 'Data only'
    const origin = item.origin === 'catalog'
      ? 'Verified catalog release'
      : item.originRepo
        ? `GitHub · ${item.originRepo}`
        : 'Unverified local copy'
    return origin + ' · ' + execution + ' · ' + item.qualifiedId + ' · Edition ' + item.edition
  }
  function facts(item: ModuleSummary) {
    const details = el('div', '', 'library-details')
    const group = (name: string, text: string) => {
      const block = el('div')
      block.append(el('h3', name), el('p', text))
      details.append(block)
    }
    group('Example', item.example)
    group('Possible inputs', item.access.inputs.map(input => inputs[input]).join(' · '))
    group('What it notices', [...item.access.fields, ...item.access.rows].join(', '))
    group('Requirements', item.needs?.length ? item.needs.join(' · ') : 'Try the replay offline.')
    if (item.access.references.length) group('References', item.access.references.join(', '))
    group('File', item.size.toLocaleString('en-US') + ' bytes · SHA-256 ' + item.digest)
    return details
  }

  function draw(view: View) {
    const modules = view.modules
    const library = view.screen === 'library' && !view.library?.preview
    root.replaceChildren()
    if (!modules || (!library && (!modules.run || modules.run.status === 'stopped'))) {
      if (!modules?.run || modules.run.status === 'stopped') player.clear()
      return
    }
    const { run, installed, notice, review } = modules
    const wrapper = el('section', '', 'library module-shelf')
    const feedback = el('p', notice, 'module-notice')
    feedback.setAttribute('role', 'status')
    function send(intent: Intent) {
      if (disposed || view !== current || !root.contains(wrapper)) return
      try { act(intent) } catch { feedback.textContent = 'The app did not respond. Try again.' }
    }
    if (view.live && library) {
      const update = view.starters?.find(s => s.update && (s.id === view.live?.moduleId || s.replaces?.includes(view.live?.moduleId ?? '')))
      if (update) wrapper.append(el('p', 'An updated reader is available. Choose Back to modules, then Review ' +
        update.title + ' update to see the new options.', 'module-notice'))
      setup.draw(wrapper, view.live, send)
      root.append(wrapper)
      return
    }
    setup.clear()
    function control(label: string, key: string, command: () => ModuleAction) {
      const item = button(doc, label, () => {
        if (!wrapper.contains(item) || item.disabled) return
        if (key !== 'stop' && key !== 'revoke') item.disabled = true
        send({ type: 'module', action: command() })
      })
      item.dataset.focus = 'module-' + key
      return item
    }
    function preview(item: ModuleReview) {
      wrapper.append(Review(doc,item,installed,control,view.catalog,run?.status !== 'stopped' ? run?.installationId : undefined))
    }
    function list() {
      const top = el('div', '', 'module-head')
      const heading = el('h1', 'Modules')
      heading.tabIndex = -1
      heading.dataset.focus = 'module-title'
      const load = button(doc, 'Import a file', () => {
        if (!wrapper.contains(load) || load.disabled) return
        load.disabled = true
        send({ type: 'library', action: { type: 'import' } })
      })
      const starters = view.starters?.filter(s => s.update || !installed.some(i => i.qualifiedId === s.id || s.replaces?.includes(i.qualifiedId)))
      load.className = installed.length || starters?.length ? '' : 'primary'
      load.dataset.focus = 'module-import'
      top.append(heading)
      if (!run || run.status === 'stopped') {
        top.append(button(doc, 'Create', () => send({ type: 'studio', action: { type: 'create' } })))
        top.append(button(doc, 'Load local folder', () => send({ type: 'module', action: { type: 'importFolder' } })))
      }
      top.append(load)
      wrapper.append(top)
      if (!run || run.status === 'stopped') {
        const ghForm = doc.createElement('form')
        ghForm.className = 'module-actions'
        const ghInput = doc.createElement('input')
        ghInput.type = 'text'
        ghInput.placeholder = 'Install from GitHub (owner/repo)'
        ghInput.maxLength = 240
        ghInput.setAttribute('aria-label', 'GitHub module repository')
        const ghBtn = doc.createElement('button')
        ghBtn.type = 'submit'
        ghBtn.textContent = 'Install repo'
        ghForm.addEventListener('submit', (event) => {
          event.preventDefault()
          const repo = ghInput.value.trim()
          if (!repo || ghBtn.disabled) return
          ghBtn.disabled = true
          send({ type: 'module', action: { type: 'installGithub', repo } })
        })
        ghForm.append(ghInput, ghBtn)
        wrapper.append(ghForm)
      }
      if (!installed.length) {
        const empty = el('div', '', 'module-empty')
        empty.append(el('h2', 'Bring ' + view.character.name + ' along'),
          el('p', starters?.length ? 'Explore a module below or import a .heymod file. You can try a scripted replay without sharing your screen.'
            : 'Import a .heymod file to try a scripted replay without sharing your screen.'))
        wrapper.append(empty)
      } else {
        wrapper.append(el('strong', 'Installed · ' + installed.length, 'module-kicker'))
        if (!run || run.status === 'stopped') {
          if (installed.some(i => !i.revoked && i.access.inputs.some(input => input !== 'sample'))) {
            const guide = el('p')
            guide.append(el('strong', 'Start'), ' lets you connect your own AI chat (Codex, Claude Code, or Antigravity), bring an API key, or stay offline on ',
              el('strong', 'this PC'), '.')
            wrapper.append(guide)
          }
          wrapper.append(el('small', 'Replays use scripted examples. No screen access or AI account needed.'))
        }
      }
      if (starters?.length && (!run || run.status === 'stopped')) {
        const examples = el('div', '', 'module-actions')
        for (const starter of starters) {
          const label = starter.update ? 'Review ' + starter.title + ' update' : 'Explore ' + starter.title
          const explore = button(doc, label, () => send({ type: 'starter', starterId: starter.id }))
          if (!installed.length || starter.update) explore.className = 'primary'
          examples.append(explore)
        }
        wrapper.append(examples)
      }
      const last = Math.max(0, Math.ceil(installed.length / perPage) - 1)
      page = Math.min(page, last)
      for (const item of installed.slice(page * perPage, (page + 1) * perPage)) {
        const card = el('article', '', 'module-card')
        const { installationId } = item
        const currentRun = run && run.status !== 'stopped' && run.installationId === installationId
        const state = item.revoked ? 'Revoked' : currentRun ? run.status : 'Installed · Off'
        const header = el('div', '', 'module-head')
        header.append(el('h2', item.title), el('span', state, 'library-state'))
        card.append(header, el('small', source(item)), el('p', item.summary))
        if (item.connector) {
          card.append(el('small', `Connector · ${item.connector.name} · SHA-256 ${item.connector.sha256.slice(0, 12)}…`))
        }
        if (item.needs?.length) card.append(el('p', 'Needs setup · ' + item.needs.join(' · ')))
        if (item.revoked) card.append(el('p', item.revoked))
        const actions = el('div', '', 'module-actions')
        const make = (text: string, type: 'start' | 'replay' | 'update' | 'checkUpdate' | 'rollback' | 'remove' | 'reloadDev') =>
          control(text, type + '-' + installationId, () => ({ type, installationId }))
        if (!item.revoked && (!run || run.status === 'stopped')) {
          const live = item.access.inputs.some(input => input !== 'sample')
          const replay = make('Try a replay', 'replay')
          if (live) {
            const start = make('Start', 'start')
            start.className = 'primary'
            actions.append(start)
          } else replay.className = 'primary'
          actions.append(replay)
        }
        if (item.connector?.devFolder && !currentRun) actions.append(make('Reload connector', 'reloadDev'))
        if (item.originRepo && !currentRun) actions.append(make('Check for updates', 'checkUpdate'))
        if (item.origin === 'local') actions.append(make('Update', 'update'))
        if (item.previousEdition && !currentRun) actions.append(make('Roll back', 'rollback'))
        if (!currentRun) actions.append(make('Remove', 'remove'))
        const info = el('details')
        info.append(el('summary', 'Requirements and example'), facts(item))
        card.append(actions, info)
        wrapper.append(card)
      }
      if (last) {
        const pages = el('div', '', 'module-actions')
        for (const n of [-1, 1]) {
          const move = button(doc, n < 0 ? 'Previous' : 'Next', () => {
            if (!root.contains(move) || current !== view) return
            page += n
            preserveFocus(root, () => draw(view))
          })
          move.dataset.focus = 'module-page-' + n
          move.disabled = page + n < 0 || page + n > last
          pages.append(move)
        }
        wrapper.append(pages)
      }
    }
    wrapper.append(feedback)
    if (run) {
      const selected = installed.find(i => i.installationId === run.installationId)
      if (selected && run.status === 'pending') wrapper.append(el('h2', selected.title), el('small', source(selected)))
      wrapper.append(player.draw(run, control, action => send({ type: 'module', action })))
    } else player.clear()
    if (library) {
      if (review) preview(review)
      else if (run?.status !== 'pending') list()
    }
    root.append(wrapper)
  }

  return {
    update(view: View) {
      if (disposed || (current && current.revision >= view.revision)) return
      const old = current?.modules
      const previousSetup = current?.live
      const library = current?.screen !== 'library' && view.screen === 'library'
      const run = view.modules?.run
      const reviewed = old?.review
      const added = reviewed && !view.modules?.review && reviewed.operation !== 'remove'
        ? view.modules?.installed.find(i => i.digest === reviewed.digest && i.origin === reviewed.origin &&
          !old.installed.some(before => before.installationId === i.installationId && before.digest === i.digest))
        : undefined
      if (added && view.modules) page = Math.floor(view.modules.installed.indexOf(added) / perPage)
      current = view
      preserveFocus(root, () => draw(view))
      function focus(key: string) {
        root.querySelector<HTMLElement>('[data-focus="module-' + key + '"]')?.focus()
      }
      if (view.live && (!previousSetup || view.live.mode !== previousSetup.mode ||
        view.live.agent?.status !== previousSetup.agent?.status)) focus('connection')
      else if (run?.panel !== old?.run?.panel) {
        if (run?.panel) focus(run.panel === 'ask' ? 'question' : 'target')
        else if (old?.run?.panel) focus(old.run.panel)
      } else if (run?.status === 'pending' && old?.run?.runId !== run.runId) focus('approval')
      else if (run?.status === 'running' && old?.run?.status === 'pending') focus(run.input === 'sample' ? 'next' : 'stop')
      else if (added && !added.revoked && (!run || run.status === 'stopped')) {
        focus((added.access.inputs.some(i => i !== 'sample') ? 'start-' : 'replay-') + added.installationId)
      } else if (view.modules?.review?.reviewId !== old?.review?.reviewId) focus(view.modules?.review ? 'review' : 'import')
      else if (library) focus('title')
    },
    dispose() {
      disposed = true
      current = undefined
      player.clear()
      root.replaceChildren()
    },
  }
}
