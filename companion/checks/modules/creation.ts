import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import type { StudioAction } from '../../src/contracts/studio.ts'
import { rig } from '../voice/rig.ts'
import { press } from './setup.ts'

export async function creation(bundled = false) {
  const profile = rig()
  const folder = profile.profileDir
  const exported = join(folder, 'offline.heymod')
  let incoming = ''
  const app = profile.launch(bundled, {
    files: {
      async choose(kind) {
        return kind === 'project' ? folder : kind === 'module' ? exported : incoming
      },
      async confirmAssets() {
        return false
      },
    },
  })
  const send = (action: StudioAction) => app.act({ type: 'studio', action })
  const draft = () => app.view().studio!.draft!
  const info = () => ({ draftId: draft().draftId, revision: draft().revision })
  try {
    await press(app, 'Conversation')
    app.type('personal conversation marker')
    await press(app, 'Library')
    await send({ type: 'create' })
    await send({ type: 'window' })
    await send({ type: 'project' })
    await send({ type: 'prepare', client: 'Claude Code' })
    const project = join(folder, readdirSync(folder).find((n) => n.startsWith('heysimp-'))!)
    incoming = join(project, 'module.json')
    assert.doesNotMatch(readFileSync(incoming, 'utf8'), /personal conversation marker/)
    await send({ type: 'export', ...info() })
    execFileSync(process.execPath, ['scripts/module.mjs', 'pack', project])
    assert.deepEqual(readFileSync(exported), readFileSync(project + '.heymod'))
    const revised = { ...draft().document, title: 'New idea' }
    writeFileSync(incoming, JSON.stringify(revised))
    await send({ type: 'return', ...info() })
    assert.equal(app.view().studio!.change?.canApply, true)
    await send({ type: 'apply' })
    assert.equal(draft().document.title, revised.title)
    await send({ type: 'project' })
    await send({ type: 'prepare', client: 'Codex' })
    const next = { ...draft(), document: { ...draft().document, title: 'My own idea' } }
    await send({ type: 'save', draft: next })
    await send({ type: 'return', ...info() })
    assert.equal(app.view().studio!.change?.canApply, false)
    await send({ type: 'apply' })
    assert.equal(draft().document.title, 'My own idea')
    await send({ type: 'save', draft: { ...draft(), document: { ...draft().document, title: '' } } })
    assert.ok(app.view().studio?.error)
    assert.equal(app.view().modules!.installed.length, 0)
    assert.equal(app.view().scene?.draft, 'personal conversation marker')
    return { journey: 'T7', bytes: readFileSync(exported).length, cli: 'identical', stale: 'refused', scripts: 0 }
  } finally {
    await app.close()
    profile.clean()
  }
}
