import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, linkSync, openSync, readSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SceneStore } from '../contracts/index.ts'
import { byteLimit, encode, parse, sceneLimit } from './format.ts'

export interface BackupPreview {
  readonly kind: 'export' | 'restore'
  readonly summary: string
  readonly bytes: number
  readonly counts: {
    readonly characters: number
    readonly scenes: number
    readonly exchanges: number
    readonly pins: number
  }
}

// The host retains this object until confirmation. A serialized preview cannot authorize a restore.
const pending = new WeakMap<BackupPreview, Buffer>()

function review(kind: BackupPreview['kind'], bytes: Buffer): BackupPreview {
  const { characters, scenes } = parse(bytes)
  const counts = Object.freeze({
    characters: characters.length, scenes: scenes.length,
    exchanges: scenes.reduce((n, scene) => n + scene.exchanges.length, 0),
    pins: scenes.reduce((n, scene) => n + scene.pins.length, 0),
  })
  const summary = [
    'Scenes ' + counts.scenes + ' · Characters ' + counts.characters
      + ' · Exchanges ' + counts.exchanges + ' · Pins ' + counts.pins + '.',
    'This file contains readable private text, including local notes and approved pins.',
    kind === 'export'
      ? 'Excludes drafts, pending work, playback, provider selections, permissions, credentials, receipts and installed assets.'
      : 'Restores new scenes. Choose a writer separately. Optional portraits and voices are not included. No permissions or purchases are restored.',
  ].join(' ')
  const preview = Object.freeze({ kind, summary, counts, bytes: bytes.length })
  pending.set(preview, bytes)
  return preview
}

function reviewed(preview: BackupPreview, kind: BackupPreview['kind']) {
  const bytes = pending.get(preview)
  if (!bytes || preview.kind !== kind) throw new Error('Review this backup first')
  return bytes
}

function readArchive(path: string): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const file = fstatSync(fd)
    if (!file.isFile() || file.size === 0 || file.size > byteLimit) throw new Error('Invalid private backup size')
    const bytes = Buffer.alloc(file.size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!n) break
      offset += n
    }
    if (offset !== file.size) throw new Error('Private backup changed while reading')
    return bytes.subarray(0, offset)
  } finally {
    closeSync(fd)
  }
}

export function previewExport(store: SceneStore, sceneIds: readonly string[]): BackupPreview {
  if (!sceneIds.length || sceneIds.length > sceneLimit || new Set(sceneIds).size !== sceneIds.length) {
    throw new Error('Select 1 to 2000 distinct scenes')
  }
  return review('export', encode(store.exportSnapshot(sceneIds)))
}

export function writeBackup(path: string, preview: BackupPreview): number {
  const bytes = reviewed(preview, 'export')
  const temp = join(dirname(path), '.' + randomUUID() + '.part')
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    const written = readArchive(temp)
    if (!written.equals(bytes)) throw new Error('Private backup verification failed')
    parse(written)
    // Publish a complete file only if this exact destination does not yet exist.
    linkSync(temp, path)
    pending.delete(preview)
    return bytes.length
  } finally {
    unlinkSync(temp)
  }
}

export function previewRestore(path: string): BackupPreview {
  return review('restore', readArchive(path))
}

export function restoreBackup(store: SceneStore, preview: BackupPreview) {
  const snapshot = parse(reviewed(preview, 'restore'))
  const sceneIds = store.importSnapshot(snapshot)
  pending.delete(preview)
  return { sceneIds, counts: preview.counts }
}
