import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { moduleLink, type Link } from '../distribution/index.ts'

export type OpenRequest = { file: string } | { link: Link }

/** Only the main process can submit a path. A URL can identify a release, never a server. */
export function launchRequest(args: readonly string[]): OpenRequest | undefined {
  const requests: OpenRequest[] = []
  for (const item of args) {
    if (!item || item.startsWith('-') || item.length > 4096 || /[\u0000-\u001f]/.test(item)) continue
    const link = moduleLink(item)
    if (link) requests.push({ link })
    else if (/\.heymod$/i.test(item)) {
      let path = item
      if (/^file:\/\/\//.test(item) && !/[?#]/.test(item)) {
        try {
          path = fileURLToPath(item)
        } catch {
          return
        }
      }
      if (isAbsolute(path) && !/^[\\/]{2}|[\u0000-\u001f]/.test(path) && /\.heymod$/i.test(path))
        requests.push({ file: path })
    }
  }
  return requests.length === 1 ? requests[0] : undefined
}
