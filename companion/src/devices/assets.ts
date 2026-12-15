import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync, lstatSync, readFileSync, statfsSync } from 'node:fs'
import { mkdir, open, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, basename, join } from 'node:path'
import { localModel, record } from './inventory.ts'
import type { Provider } from './transport.ts'

export interface Asset {
  kind: Provider
  name: string
  bytes: number
  sha256: string
}

const incompatible = 'Expected a complete version 1 offline asset set.'
const index = 'assets-v1.json'
const source = { ollama: 'model.gguf', pocket: 'voice.safetensors' }
function target(asset: Asset) {
  return asset.sha256 + '-' + source[asset.kind]
}

function plainFile(path: string, bytes?: number) {
  const stat = lstatSync(path)
  if (!stat.isFile() || (bytes !== undefined && stat.size !== bytes)) throw Error(incompatible)
  return stat.size
}

function manifest(path: string) {
  if (!/^[^.].*\.json$/i.test(basename(path)) || plainFile(path) > 8192) throw Error(incompatible)
  const data: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!record(data) || data.format !== 'heysimp.assets' || data.version !== 1
    || Object.keys(data).length !== 3 || !Array.isArray(data.assets) || !data.assets.length || data.assets.length > 2) {
    throw Error(incompatible)
  }
  const items: Asset[] = []
  for (const a of data.assets) {
    if (!record(a) || Object.keys(a).length !== 4 || (a.kind !== 'ollama' && a.kind !== 'pocket')
      || !localModel(a.name) || items.some(item => item.kind === a.kind)
      || typeof a.bytes !== 'number' || !Number.isSafeInteger(a.bytes) || a.bytes < 25 || a.bytes > 2 ** 40
      || typeof a.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(a.sha256)) throw Error(incompatible)
    items.push({ kind: a.kind, name: a.name, bytes: a.bytes, sha256: a.sha256 })
  }
  return items
}

// Check container framing only. Backends must load their own compatible weights independently.
function checkHeader(asset: Asset, header: Buffer) {
  if (asset.kind === 'ollama') {
    if (header.toString('ascii', 0, 4) !== 'GGUF' || header.readUInt32LE(4) !== 3 ||
      !header.readBigUInt64LE(8) || header.readBigUInt64LE(8) > BigInt(asset.bytes)) throw Error(incompatible)
    return
  }
  const length = Number(header.readBigUInt64LE(0))
  if (length + 8 > header.length || length + 8 >= asset.bytes || header[8] !== 123) throw Error(incompatible)
  const tensors: unknown = JSON.parse(header.toString('utf8', 8, length + 8))
  if (!record(tensors)) throw Error(incompatible)
  const offsets: [number, number][] = []
  for (const [key, item] of Object.entries(tensors)) {
    if (key === '__metadata__') continue
    if (!record(item) || typeof item.dtype !== 'string' || !Array.isArray(item.shape) ||
      !Array.isArray(item.data_offsets) || item.data_offsets.length !== 2 ||
      !item.data_offsets.every(Number.isSafeInteger)) throw Error(incompatible)
    offsets.push([item.data_offsets[0], item.data_offsets[1]])
  }
  let position = 0
  for (const [start, end] of offsets.sort((a, b) => a[0] - b[0])) {
    if (start !== position || end < start) throw Error(incompatible)
    position = end
  }
  if (position + length + 8 !== asset.bytes) throw Error(incompatible)
}

async function inspect(path: string, asset: Asset, copy?: string, signal?: AbortSignal) {
  plainFile(path, asset.bytes)
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const header = Buffer.alloc(Math.min(1024 * 1024, asset.bytes))
    const part = await file.read(header, 0, header.length, 0)
    checkHeader(asset, header.subarray(0, part.bytesRead))
    if (!copy) return

    const hash = createHash('sha256')
    const output = await open(copy, 'wx', 0o600)
    try {
      let size = 0
      const block = Buffer.alloc(Math.min(asset.bytes, 1024 * 1024))
      while (size < asset.bytes) {
        signal?.throwIfAborted()
        const { bytesRead } = await file.read(block, 0, block.length, size)
        if (!bytesRead || size + bytesRead > asset.bytes) throw Error(incompatible)
        const chunk = block.subarray(0, bytesRead)
        hash.update(chunk)
        await output.writeFile(chunk)
        size += bytesRead
      }
      if (size !== asset.bytes || hash.digest('hex') !== asset.sha256) throw Error('Offline file checksum mismatch.')
      await output.sync()
    } finally {
      await output.close()
    }
  } finally {
    await file.close()
  }
}

function inventory(dir: string) {
  if (!existsSync(dir)) return []
  if (!lstatSync(dir).isDirectory()) throw Error(incompatible)
  const path = join(dir, index)
  return existsSync(path) ? manifest(path) : []
}

export function readAssets(profileDir: string) {
  const dir = join(profileDir, 'assets')
  return inventory(dir).map(asset => {
    plainFile(join(dir, target(asset)), asset.bytes)
    return { kind: asset.kind, name: asset.name, bytes: asset.bytes }
  })
}

function availableSpace(dir: string) {
  const disk = statfsSync(dir)
  return disk.bavail * disk.bsize
}

export function previewAcquisition(storageBytes: number, downloadBytes: number, freeBytes: number) {
  if (![storageBytes, downloadBytes, freeBytes].every(n => Number.isSafeInteger(n) && n >= 0)) throw Error(incompatible)
  return { storageBytes, downloadBytes, enoughSpace: freeBytes >= storageBytes }
}

export async function previewAssets(path: string, profileDir: string, freeBytes = availableSpace) {
  const assets = manifest(path)
  const dir = join(profileDir, 'assets')
  const storageBytes = assets.reduce((sum, item) => sum + item.bytes, 0)
  const sourcePath = (item: Asset) => join(dirname(path), source[item.kind])
  const checkSpace = () => {
    if (!previewAcquisition(storageBytes, 0, freeBytes(profileDir)).enoughSpace) throw Error('Not enough free space.')
  }
  checkSpace()
  for (const item of assets) await inspect(sourcePath(item), item)
  const names = assets.map(item => item.name).join(', ')
  return {
    storageBytes, downloadBytes: 0,
    summary: 'Copy ' + names + ' into this profile’s assets folder. ' + storageBytes +
      ' bytes on disk, no download. Load the files in your local services separately.',
    async install(signal?: AbortSignal) {
      signal?.throwIfAborted()
      checkSpace()
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const previous = inventory(dir).filter(old => !assets.some(item => item.kind === old.kind))
      const temp = join(dir, randomUUID() + '.part')
      try {
        for (const item of assets) {
          await inspect(sourcePath(item), item, temp, signal)
          signal?.throwIfAborted()
          await rename(temp, join(dir, target(item)))
        }
        const document = { format: 'heysimp.assets', version: 1, assets: [...previous, ...assets] }
        await writeFile(temp, JSON.stringify(document), { flag: 'wx', mode: 0o600 })
        signal?.throwIfAborted()
        // The previous inventory remains active until all resources have passed validation.
        await rename(temp, join(dir, index))
      } finally {
        if (existsSync(temp)) await unlink(temp)
      }
    },
  }
}
