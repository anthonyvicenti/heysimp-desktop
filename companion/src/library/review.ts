import type { Edition, ModuleManifest, Offer, SetupDocument } from '../contracts/index.ts'
import { compatibility, moduleIdentity, type PackInventory } from '../packs/index.ts'
import type { LibraryModule, LibraryPreview } from '../ui/library/types.ts'
import type { Journal } from './journal.ts'

export interface LibraryOptions {
  readonly inventory?: () => PackInventory
  readonly rights?: (manifest: ModuleManifest) => 'full' | 'preview' | 'unavailable' | undefined
  readonly offers?: () => readonly Offer[]
  /** An interruption here leaves C1's staged slot intact for the next open. */
  readonly afterStage?: (edition: Edition) => void
}

export type Operation = 'activate' | 'disable' | 'remove' | 'rollback'
export type Source =
  | { type: 'share'; setup: SetupDocument }
  | { type: 'setup'; setup: SetupDocument; changes?: string[] }
  | { type: 'edition'; manifest: ModuleManifest }
  | { type: 'manage'; moduleId: string; operation: Operation }

type Draft = Omit<LibraryPreview, 'id'>

export function installed(journal: Journal, options: LibraryOptions): LibraryModule[] {
  return journal.list().map(({ moduleId, manifest, enabled, previous }) => ({
    id: moduleId, name: moduleId, publisher: manifest.publisherId, edition: manifest.edition,
    capabilities: manifest.capabilities, origin: 'direct', enabled, canRollback: !!previous,
    canActivate: !enabled && !manifest.access.length && options.rights?.(manifest) === 'full',
  }))
}

function shareReview(setup: SetupDocument): Draft {
  return {
    kind: 'share', name: setup.name, canConfirm: true,
    summary: 'Review the public character text and preferences before saving this setup.',
    fields: [
      setup.name + ' by ' + setup.creator,
      ...Object.entries(setup.character).map(([key, value]) => key + ' · ' + (value || '(blank)')),
      ...setup.capabilities.map(choice => {
        if (choice.kind === 'writer') return 'Writer · recipient chooses'
        if (choice.kind === 'voice') return 'Optional voice · ' + choice.language + ' on the recipient’s device'
        return 'Optional ' + choice.kind + ' · ' + choice.pack
      }),
    ],
  }
}

function setupReview(source: Extract<Source, { type: 'setup' }>, inventory: PackInventory, offers: readonly Offer[]): Draft {
  const { setup } = source
  const report = compatibility(setup, inventory)
  const references = setup.capabilities.flatMap(choice => 'pack' in choice ? [choice.pack] : [])
  const alternatives = report.features.flatMap(feature => {
    if (feature.status !== 'missing' || !['portrait', 'activity'].includes(feature.kind)) return []
    return (inventory.installed ?? []).flatMap(item => {
      const name = moduleIdentity(item)
      if (!feature.alternatives.includes(name + '@' + item.edition)) return []
      return [{ id: feature.kind + ':' + name, label: feature.kind + ' from ' + name }]
    })
  })
  return {
    kind: 'install', name: setup.name, summary: setup.character.name + ' by ' + setup.creator,
    canConfirm: report.compatible, characterOnly: true,
    textOnly: report.missing.includes('voice') && report.usable.includes('writer'),
    compatibility: 'Available here · ' + report.usable.join(', '),
    dependencies: report.features.map(item => item.kind + (item.required ? ' required' : ' optional') + ' · ' + item.reason),
    downloadBytes: 0, destinations: [], permissions: [], alternatives,
    offers: offers.filter(offer => references.includes(offer.moduleId)),
    changes: ['Adds a new character and an empty scene. Existing characters stay unchanged.',
      'Preferences stay off until you make local choices.', ...(source.changes ?? [])],
  }
}

type Item = ReturnType<Journal['list']>[number]

function editionReview(manifest: ModuleManifest, current: Item | undefined, operation: Operation | undefined,
  inventory: PackInventory, offers: readonly Offer[], allowed: boolean): Draft {
  const moduleId = moduleIdentity(manifest)
  const report = compatibility(manifest, inventory)
  const kind = operation ?? (current ? 'update' : 'install')
  const duplicate = kind === 'update' && current?.edition === manifest.edition
  const changes = [current && kind !== 'activate'
    ? 'Replaces edition ' + current.edition + '. Your character edits and scenes stay unchanged.'
    : kind === 'activate' ? 'Enables this data edition. Any activity still requires a separate start.'
    : 'Adds a local data edition.']
  const previous = current?.manifest.access ?? []
  for (const key of manifest.access) if (!previous.includes(key)) changes.push('New access requested · ' + key)
  for (const key of previous) if (!manifest.access.includes(key)) changes.push('No longer requested · ' + key)
  if (duplicate) changes.push('This edition is already installed. Choose a different edition to update.')
  if (!allowed) changes.push('Public preview only. This edition needs a separate rights decision.')
  return {
    kind, name: moduleId + ' · Edition ' + manifest.edition,
    summary: manifest.capabilities.join(', ') + ' by ' + manifest.publisherId,
    canConfirm: report.compatible && allowed && !duplicate && (kind !== 'activate' || !manifest.access.length),
    compatibility: report.compatible ? 'Compatible with this host.' : 'Incompatible with this host.',
    dependencies: report.features.filter(item => item.status !== 'available').map(item => item.reason),
    destinations: [], downloadBytes: 0, changes,
    permissions: manifest.access.map(key => ({
      id: key, label: key, reason: 'Requested for ' + manifest.capabilities.join(', ') + '.',
    })),
    offers: offers.filter(offer => offer.moduleId === moduleId && offer.edition === manifest.edition),
  }
}

export function plan(source: Source, journal: Journal, options: LibraryOptions) {
  let view: Draft
  let context: unknown
  if (source.type === 'share') {
    context = source.setup
    view = shareReview(source.setup)
  } else {
    const modules = journal.list()
    const offers = options.offers?.() ?? []
    const supplied = options.inventory?.() ?? {}
    const inventory: PackInventory = { ...supplied, installed: [
      ...(supplied.installed ?? []),
      ...modules.filter(item => options.rights?.(item.manifest) === 'full').map(item => item.manifest),
    ] }
    context = { inventory, modules }
    if (source.type === 'setup') {
      view = setupReview(source, inventory, offers)
    } else {
      const moduleId = source.type === 'edition' ? moduleIdentity(source.manifest) : source.moduleId
      const current = modules.find(item => item.moduleId === moduleId)
      const operation = source.type === 'manage' ? source.operation : undefined
      if (operation === 'disable' || operation === 'remove') {
        if (!current) throw new Error('Edition is no longer installed.')
        const scenes = journal.affected(moduleId)
        context = { current, scenes }
        view = {
          kind: operation, name: moduleId + ' · Edition ' + current.edition,
          summary: operation === 'remove' ? 'Remove this local edition and its rollback copy.' : 'Turn this edition off.',
          canConfirm: operation === 'remove' || current.enabled,
          affectedScenes: scenes.map(scene => scene.title),
          retained: ['All characters, edits, drafts, pins and conversation history stay on this computer.'],
          alternatives: modules.filter(item => item.moduleId !== moduleId && !item.enabled && !item.manifest.access.length
            && item.manifest.capabilities.some(kind => current.manifest.capabilities.includes(kind))
            && options.rights?.(item.manifest) === 'full' && compatibility(item.manifest, inventory).compatible)
            .map(item => ({ id: item.moduleId, label: item.moduleId })),
        }
      } else {
        const manifest = source.type === 'edition' ? source.manifest
          : operation === 'rollback' ? current?.previous : current?.manifest
        if (!manifest) throw new Error('Edition is no longer available.')
        view = editionReview(manifest, current, operation, inventory, offers, options.rights?.(manifest) === 'full')
        if (operation === 'activate' && current?.enabled) view = { ...view, canConfirm: false }
      }
    }
  }
  return { view, fingerprint: JSON.stringify({ context, view }) }
}
