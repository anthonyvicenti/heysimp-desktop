import type { InstalledModule, ModuleAction, ModuleReview, ModuleSummary } from '../../contracts/index.ts'
import { elements, listed, size, type CatalogView } from './model.ts'

const verbs = { install: 'Install', update: 'Install update', rollback: 'Restore previous edition', remove: 'Confirm removal' }
const inputs = { sample: 'Scripted replay', window: 'Selected window', image: 'Chosen image', connector: 'External connector' }
type Control = (label: string, key: string, action: () => ModuleAction) => HTMLButtonElement

function comparison(doc: Document, current: InstalledModule, proposed: ModuleReview) {
  const el = elements(doc)
  const table = el('table', '', 'edition-compare')
  const head = table.createTHead().insertRow()
  const heading = (row: HTMLTableRowElement, text: string, scope: 'col' | 'row') => {
    const th = el('th', text)
    th.scope = scope
    row.append(th)
  }
  table.createCaption().textContent = 'Compare editions'
  heading(head, 'Details', 'col')
  heading(head, 'Installed · ' + current.edition, 'col')
  heading(head, (proposed.operation === 'rollback' ? 'Restore · ' : 'Update · ') + proposed.edition, 'col')
  const body = table.createTBody()
  function detail(title: string, read: (item: ModuleSummary) => string) {
    const row = body.insertRow()
    heading(row, title, 'row')
    const before = read(current)
    const after = read(proposed)
    row.insertCell().textContent = before || 'None'
    const next = row.insertCell()
    next.textContent = after || 'None'
    if (before !== after) next.className = 'changed'
  }
  detail('File size', item => size(item.size))
  detail('Sources', item => item.access.inputs.map(value => inputs[value]).join(', '))
  detail('Fields', item => item.access.fields.join(', '))
  detail('Rows', item => item.access.rows.join(', '))
  detail('References', item => item.access.references.join(', '))
  return table
}

/** Local imports, signed downloads and shared links all converge on the same
 * host review. The shelf owns focus and dispatch of its opaque review ID. */
export function Review(doc: Document, item: ModuleReview, installed: readonly InstalledModule[],
  control: Control, catalog?: CatalogView, pinnedId?: string) {
  const { operation, reviewId, access, digest } = item
  const current = installed.find(copy => copy.installationId === item.installationId)
  const catalogCopy = item.origin === 'catalog'
  const downloading = catalogCopy && (operation === 'install' || operation === 'update')
  const entry = catalogCopy && catalog ? listed(catalog, item) : undefined
  const status = catalog?.assessments?.[digest]
  const revoked = status?.revoked || installed.find(copy => copy.digest === digest && copy.revoked)?.revoked
  const blocked = operation === 'remove' ? undefined
    : revoked ? 'Revoked · ' + revoked
    : downloading && status?.withdrawn ? 'Withdrawn from the catalog. This edition is unavailable.'
    : downloading && entry && entry.digest !== digest ? 'The listed release changed. Load a new preview.'
    : downloading && entry && !entry.hostVersions.includes(2) ? 'Incompatible with this desktop.'
    : undefined
  const el = elements(doc)
  const panel = el('section', '', 'edition-review')
  const heading = el('h2', item.title)
  heading.tabIndex = -1
  heading.dataset.focus = 'module-review'
  const identity = el('div', '', 'edition-id')
  const executionBadge = item.connector ? 'Runs local code' : 'Data only'
  identity.append(
    el('strong', (catalogCopy ? 'Verified catalog release' : 'Unverified local copy') + ' · ' + executionBadge),
    el('span', item.qualifiedId + ' · Edition ' + item.edition + ' · ' + size(item.size)),
  )
  panel.append(el('strong', 'Review · ' + operation, 'module-kicker'), heading, identity, el('p', item.summary))
  if (pinnedId && pinnedId === current?.installationId) {
    panel.append(el('p', 'The current run keeps edition ' + current.edition + ' until you stop it.', 'library-note'))
  }
  if (operation === 'remove') {
    panel.append(el('p', 'This removes both editions and their access. Your characters, drafts and conversations stay here.', 'library-note'))
  } else {
    const needs = [...new Set([...(item.needs ?? []), ...(status?.needs ?? [])])]
    const live = access.inputs.some(input => input !== 'sample')
    const details = el('div', '', 'library-details')
    const group = (title: string, text: string) => {
      const block = el('div')
      block.append(el('h3', title), el('p', text))
      details.append(block)
    }
    group('Try offline', item.example + ' · Scripted replay without screen access or an AI account.')
    if (needs.length) group('Needs setup', needs.join(' · '))
    if (live) group('After installation', 'Select Start to connect Codex or Claude Code, or use this PC offline.')
    group('Where data goes', status?.destinations?.join(' · ') ||
      (live ? 'Images stay on this PC. A connected AI gets observations, questions and your goal only after you approve.'
        : 'Replay stays on this PC.'))
    group('Possible costs', status?.cost || (live
      ? 'Offline play is free. AI replies use your own account. Usage limits or charges may apply.'
      : 'The scripted replay is free.'))
    panel.append(details)
    if (current && operation !== 'install') panel.append(comparison(doc, current, item))
    if (entry?.digest === digest && entry.changelog) panel.append(el('h3', 'Release notes'), el('p', entry.changelog))
    if (item.changes?.length) {
      const list = el('ul')
      for (const change of item.changes) list.append(el('li', change))
      panel.append(el('h3', 'What changes'), list)
    }
    const file = el('details')
    file.append(el('summary', 'Inputs and file details'),
      el('h3', 'Possible inputs'), el('p', access.inputs.map(input => inputs[input]).join(' · ')),
      el('h3', 'What it notices'), el('p', [...access.fields, ...access.rows].join(', ') || 'No fields'))
    if (access.references.length) file.append(el('h3', 'References'), el('p', access.references.join(', ')))
    file.append(el('h3', 'File identity'), el('small', 'SHA-256 · ' + digest))
    panel.append(file)
    const note = operation === 'rollback' ? 'Restoring the previous edition replaces the current one. Review access again before starting.'
      : item.connector
        ? 'The .heymod manifest is data-only, but the bundled connector script runs local Node.js code on this PC when you start an activity.'
      : catalogCopy ? 'Install checks catalog availability again. The module stays off until you choose Start and approve a source.'
      : 'Local file. Publisher unverified. Installing it grants no access.'
    panel.append(el('p', note, 'library-note'))
  }
  let connectorTrusted = !item.connector || operation === 'remove'
  if (item.connector && operation !== 'remove') {
    const warn = el('section', '', 'module-connector-warning')
    warn.setAttribute('role', 'alert')
    warn.append(
      el('h3', 'Executable local connector included'),
      el('p', `This module bundles ${item.connector.name} (${size(item.connector.size)}). When started, it runs local Node.js JavaScript with your user account permissions (host secrets in environment variables are scrubbed, but the script can still read local files and localhost APIs). Only install connectors from authors you trust.`),
      el('small', (item.connector.source ? `Source · ${item.connector.source} · ` : '') + `SHA-256 · ${item.connector.sha256}`),
    )
    const label = doc.createElement('label')
    const check = doc.createElement('input')
    check.type = 'checkbox'
    check.dataset.focus = 'module-connector-trust'
    label.append(check, doc.createTextNode(' I trust this source and understand this connector runs local JavaScript on my PC.'))
    warn.append(label)
    panel.append(warn)
    check.onchange = () => {
      connectorTrusted = check.checked
      updateApplyDisabled()
    }
  }
  if (blocked || (downloading && catalog?.error)) {
    const alert = el('p', blocked || catalog?.error)
    alert.setAttribute('role', 'alert')
    panel.append(alert)
  }
  const actions = el('div', '', 'module-actions')
  const apply = control(verbs[operation], 'install', () => ({ type: 'install', reviewId }))
  apply.className = operation === 'remove' ? 'library-destructive' : 'primary'
  const working = downloading && catalog?.working
  function updateApplyDisabled() {
    apply.disabled = !connectorTrusted || !!blocked || !!working || (!!pinnedId && pinnedId === current?.installationId &&
      (operation === 'rollback' || operation === 'remove'))
  }
  updateApplyDisabled()
  actions.append(apply)
  if (operation !== 'remove' && !blocked && !working) {
    actions.append(control('Preview replay', 'preview', () => ({ type: 'preview', reviewId })))
  }
  actions.append(control('Cancel', 'cancel', () => ({ type: 'cancel', reviewId })))
  if (working) {
    const progress = el('p', working)
    progress.setAttribute('role', 'status')
    panel.append(progress)
  }
  panel.append(actions)
  return panel
}
