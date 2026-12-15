import { randomUUID } from 'node:crypto'
import type { Edition, ModuleManifest, SceneStore, SetupChoice } from '../contracts/index.ts'
import { moduleIdentity, parseModule } from '../packs/index.ts'

// This key is outside M1's public ID grammar. C1 stores the whole JSON edition atomically.
const indexId = '@library'
interface Index extends Edition {
  ids: string[]
  enabled: string[]
  rollback: string[]
  recommendations: Record<string, readonly SetupChoice[]>
}

interface Installed extends Edition {
  instance: string
  manifest: ModuleManifest
  previous?: ModuleManifest
}

function readInstalled(current: Edition | null): Installed | undefined {
  if (!current || current.edition === '') return
  if (!('manifest' in current) || !('instance' in current) || typeof current.instance !== 'string') {
    throw new Error('Missing local edition details.')
  }
  const manifest = parseModule(current.manifest)
  if (moduleIdentity(manifest) !== current.moduleId || manifest.edition !== current.edition) {
    throw new Error('Inconsistent local edition identity.')
  }
  const previous = 'previous' in current && current.previous ? parseModule(current.previous) : undefined
  if (previous && moduleIdentity(previous) !== current.moduleId) throw new Error('Invalid previous edition.')
  return { ...current, instance: current.instance, manifest, previous }
}

export function openJournal(store: SceneStore) {
  function index(): Index {
    const { current } = store.recoverEdition(indexId)
    if (!current) {
      return { moduleId: indexId, edition: '1', assets: [], ids: [], enabled: [], rollback: [], recommendations: {} }
    }
    const data = current as Index
    if (data.edition !== '1' || !Array.isArray(data.ids) || !Array.isArray(data.enabled)
      || !Array.isArray(data.rollback) || !data.recommendations) {
      throw new Error('Cannot read the local library index.')
    }
    return data
  }
  function save(data: Index) {
    store.stageEdition(data)
    store.commitEdition(indexId)
  }
  function read(id: string) {
    return readInstalled(store.recoverEdition(id).current)
  }
  function list() {
    const { ids, enabled, rollback } = index()
    return ids.flatMap(id => {
      const item = read(id)
      return item ? [{
        ...item, enabled: enabled.includes(item.instance),
        previous: rollback.includes(item.instance) ? item.previous : undefined,
      }] : []
    })
  }
  function prune() {
    const data = index()
    const active = list()
    if (active.length === data.ids.length && data.enabled.length === active.filter(item => item.enabled).length
      && data.rollback.length === active.filter(item => item.previous).length) return
    data.ids = active.map(item => item.moduleId)
    data.enabled = active.filter(item => item.enabled).map(item => item.instance)
    data.rollback = active.filter(item => item.previous).map(item => item.instance)
    save(data)
  }
  function recover() {
    const interrupted: string[] = []
    if (store.recoverEdition(indexId).staged) store.rollbackEdition(indexId)
    for (const id of index().ids) {
      if (store.recoverEdition(id).staged) {
        store.rollbackEdition(id)
        interrupted.push(id)
      }
    }
    prune()
    return interrupted
  }
  function stage(manifest: ModuleManifest) {
    const moduleId = moduleIdentity(manifest)
    const directory = index()
    const entry: Installed = {
      moduleId, edition: manifest.edition, assets: manifest.assets, manifest,
      instance: randomUUID(), previous: read(moduleId)?.manifest,
    }
    // Register before staging so even an interrupted first install is discoverable.
    if (!directory.ids.includes(moduleId)) directory.ids.push(moduleId)
    if (entry.previous) directory.rollback.push(entry.instance)
    save(directory)
    store.stageEdition(entry)
    return entry
  }
  function setEnabled(id: string, enabled: boolean) {
    const directory = index()
    const item = read(id)
    if (!item) throw new Error('Edition is no longer installed.')
    directory.enabled = directory.enabled.filter(token => token !== item.instance)
    if (enabled) directory.enabled.push(item.instance)
    save(directory)
  }
  function remove(id: string) {
    // C1 keeps a previous slot. Replace both slots with empty markers so rollback cannot revive a removal.
    for (let i = 0; i < 2; i++) {
      store.stageEdition({ moduleId: id, edition: '', assets: [] })
      store.commitEdition(id)
    }
    prune()
  }
  function remember(characterId: string, choices: readonly SetupChoice[]) {
    const directory = index()
    directory.recommendations[characterId] = choices
    save(directory)
  }
  function affected(id: string) {
    const { recommendations } = index()
    const scenes = store.listScenes()
    const voice = store.readPreferences().voice
    if (voice.mode === 'on' && voice.voiceId === id) return scenes
    const writer = read(id)?.manifest.capabilities.includes('writer')
    const linked = new Set(store.listCharacters().filter(character =>
      character.portrait === id || Object.hasOwn(recommendations, character.id)
        && recommendations[character.id].some(choice => 'pack' in choice && choice.pack === id)
    ).map(character => character.id))
    return scenes.filter(scene => linked.has(scene.characterId) || writer && store.readScene(scene.id).writer?.id === id)
  }
  function choices(characterId: string): readonly SetupChoice[] {
    const { recommendations } = index()
    return Object.hasOwn(recommendations, characterId) ? recommendations[characterId] : []
  }
  return {
    recover, list, stage, setEnabled, remove, remember, affected, choices,
    commit(id: string) {
      store.commitEdition(id)
      prune()
    },
    rollback(id: string) {
      store.rollbackEdition(id)
      prune()
    },
  }
}

export type Journal = ReturnType<typeof openJournal>
