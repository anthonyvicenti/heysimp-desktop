import { existsSync, readFileSync } from 'node:fs'
import { registryHTTP } from '../distribution/index.ts'
import { join } from 'node:path'
import { readModuleFile } from './modules.ts'
import { connectorSha256 } from '../connectors/store.ts'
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
type StarterManifestEntry = { id: string; replaces?: string[]; title: string; edition?: string; repo?: string; file?: string; connector?: string }
const startersManifest = join(__dirname, 'starters.json')
const starterList: StarterManifestEntry[] = existsSync(startersManifest)
  ? (JSON.parse(readFileSync(startersManifest, 'utf8')) as StarterManifestEntry[])
  : []
void startDesktop(electron, { distDir: __dirname, open: createHost({
  registry: site ? { origin:site.origin, keys:new Map(site.keys), port:registryHTTP(site.origin) } : undefined,
  publish: site ? () => electron.shell.openExternal(site.origin + '/publish') : undefined,
  equipment: { electron, distDir: __dirname },
  starters: starterList
    .filter((item) => Boolean((item.file && existsSync(join(__dirname, item.file))) || item.repo))
    .map((item) => {
      const localFile = item.file && existsSync(join(__dirname, item.file)) ? join(__dirname, item.file) : undefined
      return {
        id: item.id,
        ...(item.replaces?.length ? { replaces: item.replaces } : {}),
        title: item.title,
        ...(item.edition ? { edition: item.edition } : {}),
        ...(item.repo ? { repo: item.repo } : {}),
        ...(localFile ? { read: () => readModuleFile(localFile) } : {}),
        ...(localFile && item.connector && existsSync(join(__dirname, item.connector))
          ? {
              readConnector: () => {
                const full = join(__dirname, item.connector!)
                const bytes = readFileSync(full)
                return {
                  bytes,
                  name: item.connector!,
                  sha256: connectorSha256(bytes),
                  source: item.repo || item.connector!,
                }
              },
            }
          : {}),
      }
    }),
  files,
}) })
