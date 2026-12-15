import { randomUUID } from 'node:crypto'
import type { HostView, SceneStore } from '../contracts/index.ts'
import { previewExport, previewRestore, restoreBackup, writeBackup, type BackupPreview } from '../backup/index.ts'
import { previewAssets } from '../devices/index.ts'

export interface Files {
  choose(kind: 'export' | 'restore' | 'assets' | 'setup' | 'share' | 'module' | 'skill' | 'project' | 'image' | 'evidence'): Promise<string | undefined>
  confirmAssets(summary: string): Promise<boolean>
}

/** The renderer only sees a summary and a single-use handle to the reviewed bytes. */
export function privateFiles(store: SceneStore, profileDir: string, dialogs?: Files) {
  let pending: { preview: BackupPreview; id: string } | undefined

  function retain(preview: BackupPreview) {
    pending = { preview, id: randomUUID() }
  }

  return {
    view(): HostView['backup'] {
      if (!pending) return
      const { id, preview: { kind, summary } } = pending
      return { id, kind, summary }
    },
    cancel() { pending = undefined },
    export(sceneIds: readonly string[]) { retain(previewExport(store, sceneIds)) },
    async restore(signal: AbortSignal) {
      const path = await dialogs?.choose('restore')
      if (!signal.aborted && path) retain(previewRestore(path))
    },
    async confirm(id: string, signal: AbortSignal) {
      if (!pending || id !== pending.id) throw Error('Preview expired')
      const { preview } = pending
      pending = undefined
      if (preview.kind === 'restore') {
        const restored = restoreBackup(store, preview)
        return 'Restored ' + restored.counts.scenes + ' new scene(s). Open a copy in Characters and choose its writer.'
      }
      const path = await dialogs?.choose('export')
      if (!path || signal.aborted) return 'Export canceled.'
      return 'Saved a private backup (' + writeBackup(path, preview) + ' bytes). Keep this file private.'
    },
    async assets(signal: AbortSignal) {
      const path = await dialogs?.choose('assets')
      if (!path || !dialogs || signal.aborted) return
      const preview = await previewAssets(path, profileDir)
      if (signal.aborted || !await dialogs.confirmAssets(preview.summary)) return
      await preview.install(signal)
      return 'Files copied. Load them in your local services, then choose Check this PC.'
    },
  }
}
