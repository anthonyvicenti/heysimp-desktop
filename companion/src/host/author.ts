import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { applyAgentEdit, exportProject, exportSkill, reviewAgentEdit } from './project.ts'
import type { ModuleDraft } from '../contracts/modules.ts'
import type { StudioAction, StudioView } from '../contracts/studio.ts'
import type { ModuleLibrary } from '../library/index.ts'
import { newDraft, remixDraft, saveCandidate, exportDraft } from '../studio/index.ts'
import type { Files } from './files.ts'
import { readModuleFile } from './modules.ts'

export function author(library: ModuleLibrary, files?: Files, publish?: () => Promise<void>) {
  const { drafts } = library
  let editing = false
  let draft: ModuleDraft | undefined
  let base: ModuleDraft | undefined
  let review: ReturnType<typeof reviewAgentEdit> | undefined
  let panel: StudioView['panel']
  let message: string | undefined
  let error: string | undefined
  let sequence = 0
  function view(): StudioView | undefined {
    if (!editing) return
    return {
      draft,
      panel,
      message,
      error,
      drafts: draft
        ? []
        : drafts.list().map((d) => ({
            id: d.draftId,
            title: d.document.title,
            revision: d.revision,
          })),
      change: review && { changes: review.changes, errors: review.errors, canApply: review.canApply },
    }
  }
  function leave() {
    sequence++
    draft = base = review = panel = message = error = undefined
    editing = false
  }
  async function act(action: StudioAction) {
    const owner = ++sequence
    error = message = undefined
    try {
      if (action.type === 'leave') return leave()
      if (action.type === 'create') {
        editing = true
        return
      }
      if (!editing) return
      if (!draft) {
        if (action.type === 'open') draft = drafts.read(action.draftId)
        if (action.type === 'blank' || action.type === 'window')
          draft = drafts.save(newDraft(action.type, randomUUID()))
        if (action.type === 'remix') {
          const pin = library.pin(action.installationId)
          try {
            draft = drafts.save(remixDraft(pin.plan.document, pin.digest, randomUUID()))
          } finally {
            pin.release()
          }
        }
        return
      }
      if (
        'draftId' in action &&
        (action.type === 'open' || action.draftId !== draft.draftId || action.revision !== draft.revision)
      ) {
        throw Error('The draft changed. Review the latest revision.')
      }
      switch (action.type) {
        case 'close':
          leave()
          editing = true
          return
        case 'save':
          draft = drafts.save(saveCandidate(draft, action.draft))
          review = panel = undefined
          return
        case 'project':
          panel = 'client'
          return
        case 'prepare': {
          if (panel !== 'client') return
          const path = await files?.choose('project')
          if (!path || sequence !== owner) return
          const name = 'heysimp-' + randomUUID().slice(0, 8)
          const handoff = exportProject(join(path, name), draft, action.client)
          base = handoff.base
          message = 'Open ' + name + ' in ' + action.client + '. ' + handoff.prompt
          panel = 'brief'
          return
        }
        case 'return': {
          if (!base) throw Error('Choose Build with AI first so changes can be compared with the right revision.')
          const path = await files?.choose('setup')
          if (!path || sequence !== owner) return
          review = reviewAgentEdit(base, draft, readModuleFile(path))
          panel = 'review'
          return
        }
        case 'apply':
          if (!review || !base) return
          draft = drafts.save(applyAgentEdit(base, draft, review.candidate))
          review = base = panel = undefined
          message = 'Changes saved privately. Review the replay before sharing.'
          return
        case 'reject':
          review = panel = undefined
          return
        case 'publish': {
          if (!publish) {
            message = 'The catalog is offline. Export a file now to share it directly or submit it later.'
            return
          }
          const path = await files?.choose('module')
          if (!path || sequence !== owner) return
          writeFileSync(path, exportDraft(draft.document), { flag: 'wx', mode: 0o600 })
          await publish()
          message =
            'Choose your new export on the publisher page. Nothing is uploaded until you submit it for review.'
          return
        }
        case 'skill':
        case 'export': {
          const path = await files?.choose(action.type === 'export' ? 'module' : 'skill')
          if (!path || sequence !== owner) return
          if (action.type === 'export')
            writeFileSync(path, exportDraft(draft.document), { flag: 'wx', mode: 0o600 })
          else exportSkill(path, draft.document)
          message =
            action.type === 'export'
              ? 'Module exported. Only the public recipe and examples were shared.'
              : 'Skill exported. Nothing was installed.'
          return
        }
      }
    } catch (e) {
      if (sequence === owner)
        error =
          e instanceof Error && !('code' in e) && !e.message.includes('/')
            ? e.message
            : 'Could not save or read this file. Choose a new name or check the folder.'
    }
  }
  return { view, act, leave }
}
