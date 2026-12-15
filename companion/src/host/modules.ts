import { constants, openSync, fstatSync, closeSync, readSync, writeFileSync } from 'node:fs'
import type { LibraryAction, SceneStore } from '../contracts/index.ts'
import { openLibrary, type LibraryOptions } from '../library/index.ts'
import { PackError, packByteLimit } from '../packs/index.ts'
import type { Files } from './files.ts'

export function readModuleFile(path: string, limit = packByteLimit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > limit) throw Error('Invalid setup file')
    const bytes = Buffer.alloc(info.size + 1)
    let size = 0
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null)
      if (!n) break
      size += n
    }
    if (info.size !== size) throw Error('File changed')
    return bytes.subarray(0, size)
  } finally { closeSync(fd) }
}

export function modules(store: SceneStore, options: LibraryOptions, dialogs?: Files,
  shared?: ReturnType<typeof openLibrary>, reviewFile?: (bytes: Uint8Array) => boolean) {
  const library = shared ?? openLibrary(store, options)
  function cancel() {
    const preview = library.state().preview
    if (preview) library.cancel(preview.id)
  }

  async function apply(action: LibraryAction, sceneId: string, signal: AbortSignal,
    imported: (id: string) => void) {
    switch (action.type) {
      case 'import': {
        cancel()
        const path = await dialogs?.choose('setup')
        if (!path || signal.aborted) return 'Import canceled.'
        try {
          const bytes = readModuleFile(path)
          if (!reviewFile?.(bytes)) library.preview(bytes)
        } catch (error) {
          if (error instanceof PackError) return 'Cannot import this file. ' + error.message
          throw error
        }
        return
      }
      case 'review': library.review(action.moduleId, action.operation); return
      case 'alternative': library.alternative(action.previewId, action.choiceId); return
      case 'cancel': library.cancel(action.previewId); return
      case 'share': {
        const { character } = store.readScene(sceneId)
        const recommended = library.choices(character.id)
        library.share(sceneId, {
          name: character.name, creator: 'Local author', fields: ['role', 'opening', 'description', 'personality'],
          capabilities: recommended.length ? recommended : [{ kind: 'writer', requiredFor: 'conversation', select: 'ask' }],
        })
        return
      }
      case 'confirm': {
        const result = library.confirm(action.previewId, action.mode, action.grants)
        if (result.status === 'refreshed') return 'The details changed. Review the updated information.'
        if (result.file !== undefined) {
          const path = await dialogs?.choose('share')
          if (!path || signal.aborted) return 'Sharing canceled.'
          writeFileSync(path, result.file, { flag: 'wx', mode: 0o600 })
          return 'Shared setup saved. The recipient chooses their own writer.'
        }
        if (result.sceneId) {
          imported(result.sceneId)
          return result.notice ?? 'Character imported. Choose a writer in Setup to start a conversation.'
        }
        return 'Library updated. Existing conversations are unchanged.'
      }
    }
  }
  return { cancel, apply, state: library.state, recovered: library.recovered }
}
