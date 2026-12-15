import { randomUUID } from 'node:crypto'
import type { SceneStore } from '../contracts/index.ts'
import { parsePack } from '../packs/index.ts'
import type { ImportMode, LibraryOperation, LibraryPreview, LibraryState } from '../ui/library/types.ts'
import { openJournal } from './journal.ts'
import { installed, plan, type LibraryOptions, type Source } from './review.ts'
import { setupSnapshot, shareSetup, type ShareSelection } from './share.ts'

export { shareSetup, type ShareSelection } from './share.ts'
export type { LibraryOptions } from './review.ts'

export type Confirmation =
  | { status: 'refreshed'; preview: LibraryPreview }
  | { status: 'applied'; sceneId?: string; file?: string; notice?: string }

export function openLibrary(store: SceneStore, options: LibraryOptions = {}) {
  const journal = openJournal(store)
  const recovered = journal.recover()
  type Request = () => Source
  let pending: { request: Request; preview: LibraryPreview; fingerprint: string } | undefined

  function begin(request: Request) {
    pending = undefined
    journal.recover()
    const { view, fingerprint } = plan(request(), journal, options)
    pending = { request, fingerprint, preview: { id: randomUUID(), ...view } }
    return structuredClone(pending.preview)
  }
  function requirePreview(id: string) {
    if (!pending || pending.preview.id !== id) throw new Error('Review this action again.')
    return pending
  }
  function preview(input: unknown) {
    pending = undefined
    const data = parsePack(input)
    return begin(() => data.format === 'heysimp.setup'
      ? { type: 'setup', setup: data } : { type: 'edition', manifest: data })
  }
  function share(sceneId: string, selection: ShareSelection) {
    const fields = structuredClone(selection)
    return begin(() => ({ type: 'share', setup: shareSetup(store.exportSnapshot([sceneId]), fields) }))
  }
  function review(moduleId: string, operation: LibraryOperation) {
    if (operation === 'restore') throw new Error('Restore requires a separate purchase review.')
    return begin(() => ({ type: 'manage', moduleId, operation }))
  }
  function alternative(id: string, choiceId: string) {
    const { request, preview } = requirePreview(id)
    if (!preview.alternatives?.some(item => item.id === choiceId)) throw new Error('Unknown replacement.')
    const source = request()
    if (source.type === 'manage') return review(choiceId, 'activate')
    if (source.type !== 'setup') throw new Error('No alternative is available.')
    const [kind, pack] = choiceId.split(':')
    const capabilities = source.setup.capabilities.map(choice =>
      'pack' in choice && choice.kind === kind ? { ...choice, pack } : choice)
    return begin(() => ({
      type: 'setup', setup: { ...source.setup, capabilities },
      changes: [...(source.changes ?? []), 'Recommends ' + pack + ' for ' + kind + '.'],
    }))
  }
  function confirm(id: string, mode: ImportMode = 'standard', grants: readonly string[] = []): Confirmation {
    const { request, fingerprint } = requirePreview(id)
    if (grants.length) throw new Error('Access requires separate approval.')
    const source = request()
    const next = plan(source, journal, options)
    if (next.fingerprint !== fingerprint) return { status: 'refreshed', preview: begin(request) }
    const { view } = next
    const offered = mode === 'standard' && view.canConfirm || mode === 'character' && view.characterOnly
      || mode === 'text' && view.textOnly
    if (!offered) throw new Error('This option is unavailable. Review the requirements.')
    pending = undefined
    if (source.type === 'share') return { status: 'applied', file: JSON.stringify(source.setup) }
    if (source.type === 'setup') {
      const [sceneId] = store.importSnapshot(setupSnapshot(source.setup))
      const choices = source.setup.capabilities.filter(choice => mode === 'standard'
        || (mode === 'text' && choice.kind === 'writer'))
      if (choices.length) {
        try {
          journal.remember(store.readScene(sceneId).character.id, choices)
        } catch {
          // The C1 character and scene transaction has already committed. Do not request a second import.
          return { status: 'applied', sceneId, notice: 'Character imported. Optional preferences could not be saved.' }
        }
      }
      return { status: 'applied', sceneId }
    }
    if (source.type === 'edition') {
      const entry = journal.stage(source.manifest)
      options.afterStage?.(structuredClone(entry))
      if (plan(source, journal, options).fingerprint !== fingerprint) {
        return { status: 'refreshed', preview: begin(request) }
      }
      journal.commit(entry.moduleId)
    } else {
      const { moduleId, operation } = source
      if (operation === 'activate' || operation === 'disable') journal.setEnabled(moduleId, operation === 'activate')
      if (operation === 'rollback') journal.rollback(moduleId)
      if (operation === 'remove') journal.remove(moduleId)
    }
    return { status: 'applied' }
  }
  return {
    recovered, choices: journal.choices, preview, share, review, alternative, confirm,
    cancel(id: string) {
      requirePreview(id)
      pending = undefined
    },
    state(): LibraryState {
      return {
        catalog: 'unavailable', installed: installed(journal, options),
        ...(pending && { preview: structuredClone(pending.preview) }),
      }
    },
  }
}

export { openModuleLibrary, hasModuleStorage, type ModuleLibrary } from './modules.ts'
export type { RegistryState } from '../storage/modules.ts'
