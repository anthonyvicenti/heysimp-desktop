import { writeSync, openSync, readSync, fstatSync, closeSync } from 'node:fs'
import { compatibility, packByteLimit, PackError, parsePack } from '../src/packs/index.ts'

function print(...items) { writeSync(1, items.join(' ') + '\n') }

function read(path) {
  const fd = openSync(path, 'r')
  try {
    if (!fstatSync(fd).isFile()) throw Error('Select a regular JSON file.')
    const data = Buffer.alloc(packByteLimit + 1)
    let size = 0
    while (size < data.length) {
      const bytes = readSync(fd, data, size, data.length - size, null)
      if (!bytes) break
      size += bytes
    }
    return data.subarray(0, size)
  } finally {
    closeSync(fd)
  }
}

try {
  if (process.argv.length !== 3) throw Error('Run node creator-kit/validate.mjs FILE.json')
  const data = parsePack(read(process.argv[2]))
  const result = compatibility(data, { providers: [{ kind: 'writer', id: 'example-text' }] })
  print(data.format === 'heysimp.setup' ? data.name : data.moduleId + ' · ' + data.edition)
  print('Example inventory · text writer only')
  for (const item of result.features) print(item.kind, item.status, '·', item.reason)
  if (result.characterOnly) print('Character-only import available. Keep text if voice is missing.')
  if (!result.compatible) process.exitCode = 2
} catch (error) {
  writeSync(2, (error instanceof PackError ? error.message : 'Cannot validate file. ' + error.message) + '\n')
  process.exitCode = 1
}
