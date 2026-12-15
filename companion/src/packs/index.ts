import type { ModuleManifest, SetupChoice, SetupDocument } from '../contracts/index.ts'
import { PackError, kinds, moduleIdentity, parseModule, parsePack, type PackKind } from './parse.ts'

export { PackError, moduleIdentity, packByteLimit, parseModule, parsePack, parseSetup, type PackKind } from './parse.ts'

interface Provider {
  readonly id: string
  readonly kind: PackKind
  readonly language?: string
}

export interface PackInventory {
  readonly hostVersion?: number
  readonly supported?: readonly PackKind[]
  readonly installed?: readonly ModuleManifest[]
  readonly providers?: readonly Provider[]
}

export interface Feature {
  readonly kind: PackKind
  readonly required: boolean
  readonly status: 'available' | 'missing' | 'unsupported'
  readonly alternatives: readonly string[]
  readonly reason: string
}

export interface Compatibility {
  readonly compatible: boolean
  readonly characterOnly: boolean
  readonly features: readonly Feature[]
  readonly missing: readonly PackKind[]
  readonly usable: readonly (PackKind | 'character')[]
}

function editions(installed: readonly ModuleManifest[]) {
  const seen = new Set<string>()
  return installed.map((entry, index) => {
    const manifest = parseModule(entry)
    const id = moduleIdentity(manifest)
    const label = id + '@' + manifest.edition
    if (seen.has(label)) {
      throw new PackError(`installed[${index}].edition`, 'Remove the duplicate installed edition.')
    }
    seen.add(label)
    return { id, label, manifest }
  })
}

/** Reports declared possibilities only. The host still checks selections, rights and grants at use. */
export function compatibility(document: SetupDocument | ModuleManifest, inventory: PackInventory = {}): Compatibility {
  const data = parsePack(document)
  const { hostVersion = 1, supported = kinds, providers = [] } = inventory
  const installed = editions(inventory.installed ?? [])
  const options = installed.filter(item => item.manifest.hostVersions.includes(hostVersion))

  function feature(kind: PackKind, choice?: SetupChoice): Feature {
    const required = !choice || choice.kind === 'writer'
    if (!supported.includes(kind)) {
      return { kind, required, status: 'unsupported', alternatives: [], reason: 'This platform lacks ' + kind + ' support.' }
    }
    const modules = options.filter(item => item.manifest.capabilities.includes(kind))
    const local = providers.filter(item => item.kind === kind)
    const alternatives = [...new Set([...modules.map(item => item.label), ...local.map(item => item.id)])]
    if (data.format === 'heysimp.module') {
      if (!data.hostVersions.includes(hostVersion)) {
        return { kind, required, status: 'unsupported', alternatives, reason: 'This edition requires another host version.' }
      }
      return { kind, required, status: 'available', alternatives, reason: 'This host supports the declared capability.' }
    }
    let missing: string | undefined
    if (choice?.kind === 'portrait' || choice?.kind === 'activity') {
      if (!modules.some(item => item.id === choice.pack)) {
        missing = 'No compatible ' + kind + ' edition of ' + choice.pack + ' is installed.'
      }
    } else if (choice?.kind === 'voice') {
      const tag = choice.language.toLowerCase()
      if (!local.some(item => item.language?.toLowerCase() === tag || item.language?.toLowerCase().startsWith(tag + '-'))) {
        missing = 'No voice declares support for ' + choice.language + '. Text remains available.'
      }
    } else if (alternatives.length === 0) {
      missing = 'Add a writer for conversation. You can still import and edit the character.'
    }
    if (missing) return { kind, required, status: 'missing', alternatives, reason: missing }
    const reason = kind === 'activity'
      ? 'The activity is installed. Start its connector separately.'
      : 'A matching option is available for review.'
    return { kind, required, status: 'available', alternatives, reason }
  }

  const features = data.format === 'heysimp.setup'
    ? data.capabilities.map(choice => feature(choice.kind, choice))
    : data.capabilities.map(kind => feature(kind))
  const missing = features.filter(item => item.status !== 'available')
  const usable: (PackKind | 'character')[] = data.format === 'heysimp.setup' ? ['character'] : []
  for (const item of features) if (item.status === 'available') usable.push(item.kind)
  return {
    compatible: !missing.some(item => item.required),
    characterOnly: data.format === 'heysimp.setup',
    features, missing: missing.map(item => item.kind), usable,
  }
}

export { HOST_APP_VERSION, moduleSchema, referenceIdPattern } from './schema.ts'
export {
  compareEditions, compileModule, encodeModule, moduleCompatibility, moduleDiagnostic, parseDocument, validFact,
} from './module.ts'
