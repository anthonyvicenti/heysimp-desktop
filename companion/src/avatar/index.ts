import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AvatarChoice } from './portrait.ts'

const png = Buffer.from('89504e470d0a1a0a', 'hex')
const handle = /^portrait-[a-f0-9]{64}$/
const invalid = 'Choose a PNG or JPEG up to 8 MiB and 4096 pixels per side.'

function read(path: string, max: number) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.size < 24 || info.size > max) throw Error(invalid)
    const bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const size = readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (!size) throw Error(invalid)
      offset += size
    }
    return bytes
  } finally { closeSync(fd) }
}

function dimensions(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(png) && bytes.toString('ascii', 12, 16) === 'IHDR') {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (bytes.readUInt16BE(0) === 0xffd8) {
    let offset = 2
    while (offset + 9 < bytes.length && bytes[offset] === 255) {
      const marker = bytes[offset + 1]
      const size = bytes.readUInt16BE(offset + 2)
      if (size < 2 || offset + size + 2 > bytes.length || marker === 0xda) break
      if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8) {
        return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) }
      }
      offset += size + 2
    }
  }
  throw Error(invalid)
}

interface Image {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  resize(options: { width: number; height: number }): Image
  toPNG(): Buffer
}
interface Codec { createFromBuffer(buffer: Buffer): Image }

function identity(bytes: Buffer) {
  return 'portrait-' + createHash('sha256').update(bytes).digest('hex')
}

/** Decode a user-selected raster locally and store just the resized PNG. The
 * caller persists the handle on the character. Module imports never get this API. */
export function avatarLibrary(profileDir: string, nativeImage?: Codec) {
  const folder = join(profileDir, 'portraits')
  let cached: { id: string; url: string } | undefined
  function choices(): AvatarChoice[] {
    try {
      const names = readdirSync(folder, { withFileTypes: true }).filter(e => e.isFile() && e.name.endsWith('.png'))
        .map(e => e.name.slice(0, -4)).filter(name => handle.test(name)).sort()
      return names.slice(0, 64).map(id => ({ id, label: 'Local portrait · ' + id.slice(9, 15) }))
    } catch { return [] }
  }
  function add(path: string): string {
    if (!nativeImage) throw Error('Image import is unavailable. Choose the built-in portrait or initials.')
    const bytes = read(path, 8 * 1024 * 1024)
    const { width, height } = dimensions(bytes)
    if (!width || !height || Math.max(width, height) > 4096) throw Error(invalid)
    const decoded = nativeImage.createFromBuffer(bytes)
    if (decoded.isEmpty() || decoded.getSize().width !== width || decoded.getSize().height !== height) throw Error(invalid)
    const scale = Math.min(1, 256 / Math.max(width, height))
    const data = decoded.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }).toPNG()
    if (data.length > 300000 || !data.subarray(0, 8).equals(png)) throw Error(invalid)
    const id = identity(data)
    const current = choices()
    if (current.some(item => item.id === id)) return id
    if (current.length >= 64) throw Error('The local portrait library is full.')
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    writeFileSync(join(folder, id + '.png'), data, { flag: 'wx', mode: 0o600 })
    return id
  }
  function resolve(id?: string): string | undefined {
    if (!id || !handle.test(id)) return
    if (cached?.id === id) return cached.url
    try {
      const data = read(join(folder, id + '.png'), 300000)
      if (!data.subarray(0, 8).equals(png) || identity(data) !== id) return
      const { width, height } = dimensions(data)
      if (!width || !height || Math.max(width, height) > 256) return
      cached = { id, url: 'data:image/png;base64,' + data.toString('base64') }
      return cached.url
    } catch { return }
  }
  return { choices, add, resolve }
}
