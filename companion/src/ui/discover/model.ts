import type { InstalledModule, RegistryEntry } from '../../contracts/index.ts'
import { compareEditions } from '../../packs/module.ts'

export interface Edition {
  readonly qualifiedId: string
  readonly edition: string
  readonly installationId?: string
}

export type CatalogAction =
  | { type: 'refresh' | 'dismiss' | 'cancel' }
  | ({ type: 'load' } & Edition)

/** Optional host assessments keyed by the digest of the exact file. Unknown
 * requirements are never inferred from a publisher's claims or tags. */
export interface Assessment {
  readonly needs?: readonly string[]
  readonly destinations?: readonly string[]
  readonly cost?: string
  readonly revoked?: string
  readonly withdrawn?: boolean
}

export interface CatalogView {
  readonly entries: readonly RegistryEntry[]
  readonly checkedAt?: number
  readonly expired: boolean
  readonly enabled?: boolean
  readonly offline?: boolean
  readonly pending?: Edition
  readonly working?: string
  readonly error?: string
  readonly retry?: Edition
  readonly assessments?: Readonly<Record<string, Assessment>>
}

export function elements(doc: Document) {
  return function el<K extends keyof HTMLElementTagNameMap>(name: K, text = '', className = '') {
    const node = doc.createElement(name)
    node.textContent = text
    if (className) node.className = className
    return node
  }
}

export function size(bytes: number) {
  return bytes.toLocaleString('en-US') + ' bytes'
}

export function listed(catalog: CatalogView, request: Edition) {
  return catalog.entries.find(item => item.qualifiedId === request.qualifiedId && item.edition === request.edition)
}

export function describe(catalog: CatalogView, item: Edition, installed: readonly InstalledModule[], pinned?: string) {
  const copy = installed.find(entry => entry.origin === 'catalog' && entry.qualifiedId === item.qualifiedId)
  const entry = listed(catalog, item)
  const facts = entry && catalog.assessments?.[entry.digest]
  const revoked = facts?.revoked || (entry && installed.find(saved => saved.digest === entry.digest && saved.revoked)?.revoked)
  const compatible = !entry || entry.hostVersions.includes(2)
  const difference = copy ? compareEditions(item.edition, copy.edition) : undefined
  const update = copy && difference === 1
  const reason = revoked ? 'Revoked · ' + revoked
    : facts?.withdrawn ? 'Withdrawn from the catalog'
    : !compatible ? 'Incompatible with this desktop'
    : item.installationId && item.installationId !== copy?.installationId ? 'This installation changed. Choose the edition again.'
    : difference === 0 ? copy?.installationId === pinned ? 'Current run' : 'Installed · Off'
    : difference === -1 ? 'Newer edition installed'
    : undefined
  const request: CatalogAction = { type: 'load', qualifiedId: item.qualifiedId, edition: item.edition,
    ...(update && { installationId: copy.installationId }) }
  return { request, reason, update, compatible, facts, copy, entry }
}
