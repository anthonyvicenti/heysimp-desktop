import type { ModuleDraft } from '../../contracts/index.ts'
import { checkDraft, editCopy, type WorkingCopy } from '../../studio/index.ts'
import { preserveFocus } from '../base/index.ts'
import { formControls } from './form.ts'
import { observations, overview, rules } from './recipe.ts'
import { examples } from './examples.ts'

export type StudioCommand = 'publish' | 'export' | 'project' | 'return' | 'skill' | 'close'
export interface StudioCallbacks {
  save(draft: ModuleDraft): void
  command(kind: StudioCommand, draft: ModuleDraft): void
}
const tabs = ['Overview', 'Observations', 'Rules', 'Examples', 'Replay'] as const
type Tab = typeof tabs[number]

/** Keep the editable text and personal scratch notes in this renderer only.
 * Acknowledging a save never replaces keystrokes entered while it was pending. */
export function Studio(root: HTMLElement, callbacks: StudioCallbacks) {
  const doc = root.ownerDocument
  let current: ModuleDraft | undefined
  let work: WorkingCopy
  let sent: ModuleDraft | undefined
  let queued: StudioCommand | undefined
  let conflict: ModuleDraft | undefined
  let dirty = false
  let disposed = false
  let tab: Tab = 'Overview'
  let selected = 0
  let notes = ''
  let replayMode = 'company'
  let timer: ReturnType<typeof setTimeout> | undefined
  const warn = (message: string) => { status.textContent = message }
  const form = formControls(doc, edit, warn)
  const { el, task, modify } = form
  const status = el('p', '', 'studio-status')
  status.setAttribute('role', 'status')
  const feedback = el('div', '', 'studio-feedback')
  feedback.setAttribute('aria-live', 'polite')
  const content = el('div', '', 'studio-page')
  const header = el('div', '', 'studio-top')
  const banner = el('strong', 'Module Studio')
  const save = task('Save privately', () => flush())
  const close = task('Close', () => flush('close'))
  header.append(banner, save, close)
  const nav = el('nav')
  nav.setAttribute('aria-label', 'Studio sections')
  const footer = el('div', '', 'studio-footer')
  const share = task('Export file', () => flush('export'))
  share.className = 'primary'
  const project = task('Build with AI', () => flush('project'))
  const publish = task('Publish', () => flush('publish'))
  footer.append(share, publish, project, task('Review changes', () => flush('return')),
    task('Export skill', () => flush('skill')))
  const shell = el('section', '', 'studio')
  shell.append(header, status, nav, feedback, content, footer)

  function message() {
    if (!current) return
    warn(conflict ? 'Another revision is available. Your edits are still here.' :
      sent ? 'Saving privately…' : dirty ? 'Unsaved changes' : 'Saved on this PC · Revision ' + current.revision)
  }
  function edit(redraw = false) {
    if (disposed) return
    dirty = true
    message()
    if (redraw) draw()
    clearTimeout(timer)
    timer = setTimeout(() => flush(), 450)
  }
  function open(next: Tab, path?: string) {
    tab = next
    const matched = path?.match(/^examples\[(\d+)\]/)
    if (matched) selected = Number(matched[1])
    draw()
    const control = [...content.querySelectorAll<HTMLElement>('[data-focus]')]
      .find(item => item.dataset.focus === path)
    const title = content.querySelector('h2')!
    title.tabIndex = -1
    const target = control ?? title
    target.focus({ preventScroll: true })
    target.scrollIntoView?.({ block: 'nearest' })
  }
  function diagnose() {
    const result = checkDraft(work)
    feedback.replaceChildren()
    publish.disabled = share.disabled = !result.ready || !!conflict
    project.disabled = !result.plan || !!conflict
    if (result.error) {
      const { path, remedy } = result.error
      const page = path.startsWith('recipe.reader') || path.startsWith('recipe.references') ? 'Observations'
        : path.startsWith('recipe.rules') ? 'Rules' : path.startsWith('examples') ? 'Examples' : 'Overview'
      const fix = task('Fix in ' + page, () => open(page, path))
      feedback.append(el('strong', path + ' · ' + remedy), fix)
      if (dirty) feedback.append(task('Discard unsaved changes', () => { if (current) load(current) }))
    } else if (!result.ready && tab !== 'Replay') {
      feedback.append(el('span', 'Some expected reactions changed. Review them before exporting.'),
        task('Compare outcomes', () => open('Replay')))
    }
    if (conflict) feedback.append(task('Load saved revision', () => { if (conflict) load(conflict) }))
    return result
  }
  function flush(kind?: StudioCommand) {
    clearTimeout(timer)
    if (!current || disposed || conflict) return
    if (sent) {
      queued ??= kind
      return
    }
    const result = diagnose()
    if (!result.plan || ((kind === 'export' || kind === 'publish') && !result.ready)) {
      warn('Check the highlighted change. Your last saved revision is safe.')
      return
    }
    if (dirty) {
      sent = { ...current, document: result.plan.document }
      dirty = false
      queued = kind
      message()
      try { callbacks.save(sent) } catch {
        dirty = true
        sent = undefined
        queued = undefined
        warn('Could not save. Your edits are still open. Try Save privately.')
      }
    } else if (kind) callbacks.command(kind, current)
    else message()
  }
  function replay() {
    const panel = el('section')
    panel.append(el('h2', 'Try a replay'), el('p', 'Synthetic readings · Muted · No provider calls'))
    panel.append(form.select('Mode', 'mode', replayMode,
      { company: 'Company', quiet: 'Quiet', review: 'Review' },
      value => { replayMode = value; draw() }, false))
    const result = checkDraft(work)
    if (!result.plan) return panel
    const changed = result.timeline.filter(step => !step.ok)
    panel.append(el('h3', changed.length ? changed.length + ' steps differ from expectations' :
      'All ' + result.timeline.length + ' steps match'))
    if (changed.length) panel.append(modify('Use observed outcomes', () => {
      for (const item of changed) work.examples[item.example].steps[item.step].expect = [...item.matched]
    }, 'observed'))
    for (const row of result.timeline) {
      const example = work.examples[row.example]
      const step = example.steps[row.step]
      if (!row.step) panel.append(el('h3', example.name))
      const item = el('article', '', row.ok ? 'studio-step' : 'studio-step different')
      const facts = Object.entries(step.facts).map(([k, v]) => k + ' ' + (v ?? 'unknown'))
      item.append(el('strong', 'Step ' + (row.step + 1) + ' · ' + step.atMs / 1000 + ' s'),
        el('p', facts.join(' · ') || 'No visible facts'))
      for (const [name, cards] of Object.entries(step.rows ?? {})) {
        item.append(el('small', name + ' · ' + (cards.map((v, i) => (i + 1) + ' ' + (v ?? 'Unknown')).join(' · ') || 'Empty')))
      }
      if (row.caption && replayMode === 'company') item.append(el('blockquote', row.caption))
      if (row.caption && replayMode !== 'company') item.append(el('p', replayMode === 'quiet'
        ? 'Quiet mode waits for questions.' : 'Saved until review.'))
      item.append(el('p', row.reason))
      if (!row.ok) item.append(el('strong', 'Expected ' + (row.expected.join(', ') || 'silence') +
        ' · Observed ' + (row.matched.join(', ') || 'silence')))
      item.append(task('Edit step', () => open('Examples', 'examples[' + row.example + '].steps[' + row.step + '].atMs')))
      for (const id of row.matched) {
        const i = work.recipe.rules.findIndex(rule => rule.id === id)
        item.append(task('Edit rule · ' + id, () => open('Rules', 'recipe.rules[' + i + '].id')))
      }
      panel.append(item)
    }
    return panel
  }
  function draw() {
    preserveFocus(shell, () => {
      nav.replaceChildren()
      for (const name of tabs) {
        const btn = task(name === 'Replay' ? 'Try a replay' : name, () => open(name))
        if (name === tab) btn.setAttribute('aria-current', 'page')
        nav.append(btn)
      }
      const choose = (index: number) => { selected = index; tab = 'Examples' }
      content.replaceChildren(tab === 'Overview' ? overview(work, form)
        : tab === 'Observations' ? observations(work, form)
        : tab === 'Rules' ? rules(work, form, choose)
        : tab === 'Examples' ? examples(work, form, selected, choose)
        : replay())
      if (tab === 'Observations') {
        const scratch = el('textarea')
        scratch.value = notes
        scratch.maxLength = 2048
        scratch.dataset.focus = 'notes'
        scratch.oninput = () => { notes = scratch.value }
        const label = el('label', 'Private calibration notes · Cleared when you close this draft')
        label.append(scratch)
        content.append(label)
      }
      diagnose()
    })
  }
  function load(draft: ModuleDraft) {
    clearTimeout(timer)
    const fresh = current?.draftId !== draft.draftId
    current = draft
    dirty = false
    sent = queued = conflict = undefined
    selected = 0
    if (fresh) { notes = ''; tab = 'Overview'; replayMode = 'company' }
    work = editCopy(draft.document)
    if (!shell.isConnected) root.replaceChildren(shell)
    draw()
    message()
  }
  return {
    update(draft: ModuleDraft) {
      if (disposed) return
      if (!current || current.draftId !== draft.draftId) return load(draft)
      if (draft.revision <= current.revision) return
      if (sent && draft.revision === sent.revision + 1 && JSON.stringify(draft.document) === JSON.stringify(sent.document)) {
        current = draft
        sent = undefined
        const command = queued
        queued = undefined
        message()
        if (dirty || command) flush(command)
      } else if (dirty || sent) {
        conflict = draft
        message()
        diagnose()
      } else load(draft)
    },
    failed(message: string) {
      if (sent) dirty = true
      sent = queued = undefined
      warn(message)
    },
    dispose() {
      disposed = true
      clearTimeout(timer)
      current = sent = conflict = undefined
      notes = ''
      root.replaceChildren()
    },
  }
}
