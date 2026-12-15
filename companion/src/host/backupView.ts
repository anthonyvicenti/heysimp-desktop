import type { HostView, Intent } from '../contracts/index.ts'
import { button, field } from '../ui/base/index.ts'

export function backupView(root: HTMLElement, act: (intent: Intent) => void) {
  const doc = root.ownerDocument
  const dialog = doc.createElement('dialog')
  dialog.className = 'backup'
  dialog.setAttribute('aria-labelledby', 'backup-title')
  root.append(dialog)

  function close() {
    if (dialog.open && dialog.close) dialog.close()
    dialog.removeAttribute('open')
    dialog.replaceChildren()
  }

  function present(text: string) {
    const heading = doc.createElement('h2')
    heading.textContent = text
    heading.id = 'backup-title'
    dialog.replaceChildren(heading)
    if (!dialog.open) {
      if (dialog.showModal) dialog.showModal()
      else dialog.setAttribute('open', '')
    }
  }

  function choose(view: HostView) {
    present('Personal backup')
    dialog.oncancel = close
    const list = doc.createElement('select')
    list.multiple = true
    list.size = Math.max(2, Math.min(8, view.scenes.length))
    for (const scene of view.scenes) {
      const row = doc.createElement('option')
      row.value = scene.id
      row.selected = scene.id === view.scene?.id
      row.textContent = scene.title + ' · ' + view.characters?.find(c => c.id === scene.characterId)?.name
      list.append(row)
    }
    const exportButton = button(doc, 'Review export', () => {
      const sceneIds = [...list.selectedOptions].map(o => o.value)
      close()
      act({ type: 'previewExport', sceneIds })
    })
    exportButton.className = 'primary'
    list.onchange = () => { exportButton.disabled = !list.selectedOptions.length }
    dialog.append(field('Choose one or more scenes', list), exportButton, button(doc, 'Restore from file', () => {
      close()
      act({ type: 'previewRestore' })
    }), button(doc, 'Cancel', close))
  }

  function update(view: HostView) {
    const { backup } = view
    if (!backup) {
      if (dialog.dataset.preview) close()
      delete dialog.dataset.preview
      return
    }
    if (dialog.dataset.preview === backup.id) return
    dialog.dataset.preview = backup.id
    present(backup.kind === 'restore' ? 'Restore as new' : 'Review private backup')
    const summary = doc.createElement('p')
    summary.textContent = backup.summary
    const cancel = () => { close(); act({ type: 'cancelBackup' }) }
    dialog.oncancel = cancel
    const confirm = button(doc, backup.kind === 'export' ? 'Save backup' : 'Restore as new', () => {
      close()
      act({ type: 'confirmBackup', previewId: backup.id })
    })
    confirm.className = 'primary'
    dialog.append(summary, confirm, button(doc, 'Cancel', cancel))
  }

  return { choose, update }
}
