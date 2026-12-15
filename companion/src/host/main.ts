import { registryHTTP } from '../distribution/index.ts'
import { join } from 'node:path'
import { readModuleFile } from './modules.ts'
import * as electron from 'electron'
import { startDesktop } from '../desktop/index.ts'
import { createHost } from './index.ts'
import type { Files } from './files.ts'

const files: Files = {
  async choose(kind) {
    if (kind === 'image' || kind === 'evidence') {
      const opened = await electron.dialog.showOpenDialog({
        title: kind === 'image' ? 'Choose a picture from this PC' : 'Choose a dated reference file',
        properties: ['openFile'], filters: kind === 'image' ? [{name:'PNG or JPEG', extensions:['png','jpg','jpeg']}]
          : [{name:'Reference snapshot', extensions:['json']}],
      })
      return opened.canceled ? undefined : opened.filePaths[0]
    }
    if (kind === 'project') {
      const result = await electron.dialog.showOpenDialog({ title: 'Choose a folder for the new project', properties: ['openDirectory'] })
      if (!result.canceled) return result.filePaths[0]
      return
    }
    if (kind === 'module' || kind === 'skill') {
      const module = kind === 'module'
      const saved = await electron.dialog.showSaveDialog({
        title: module ? 'Export a new module' : 'Export a skill document',
        defaultPath: module ? 'activity.heymod' : 'SKILL.md',
        filters: [{ name: module ? 'HeySimp module' : 'Markdown', extensions: [module ? 'heymod' : 'md'] }],
      })
      if (!saved.canceled) return saved.filePath
      return
    }
    const filters = kind === 'setup' ? [{ name: 'Modules and character setups', extensions: ['heymod', 'json'] }]
      : [{ name: 'JSON documents', extensions: ['json'] }]
    if (kind === 'export' || kind === 'share') {
      const saved = await electron.dialog.showSaveDialog({
        title: kind === 'share' ? 'Save a shareable setup' : 'Save a new private backup',
        defaultPath: kind === 'share' ? 'character.setup.json' : 'companion-backup.json', filters,
      })
      if (!saved.canceled) return saved.filePath
    } else {
      const opened = await electron.dialog.showOpenDialog({
        title: kind === 'setup' ? 'Review a setup or module' : kind === 'assets' ? 'Choose an offline asset manifest' : 'Review a private backup',
        properties: ['openFile'], filters,
      })
      if (!opened.canceled) return opened.filePaths[0]
    }
  },
  async confirmAssets(message) {
    const { response } = await electron.dialog.showMessageBox({
      title: 'Review offline assets', message, buttons: ['Cancel', 'Copy files'], defaultId: 0, cancelId: 0,
    })
    return response === 1
  },
}
// Only the separate local rehearsal builder supplies a simulator origin and public verification key.
declare const __MODULE_REGISTRY__: { origin:string; keys:[string,string][] } | null
const site = __MODULE_REGISTRY__
void startDesktop(electron, { distDir: __dirname, open: createHost({
  registry: site ? { origin:site.origin, keys:new Map(site.keys), port:registryHTTP(site.origin) } : undefined,
  publish: site ? () => electron.shell.openExternal(site.origin + '/publish') : undefined,
  equipment: { electron, distDir: __dirname },
  starters: [{ id: 'example.studio.battlegrounds', title: 'Battlegrounds', edition: '1.3.0',
    read: () => readModuleFile(join(__dirname, 'battlegrounds.heymod')) },
    { id: 'example.kitchen.cooking', title: 'Cooking together', read: () => readModuleFile(join(__dirname, 'cooking.heymod')) }],
  files,
}) })
