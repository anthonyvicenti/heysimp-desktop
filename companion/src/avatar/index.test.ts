import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { avatarLibrary } from './index.ts'
import { isPortrait } from './portrait.ts'
import { stagePose, stageSignal } from './stage.ts'

test('local raster imports are bounded, deduplicated, opaque and resolve after restart', t => {
  const profile = mkdtempSync(join(tmpdir(), 'portrait-test-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFgAI/ScLNHwAAAABJRU5ErkJggg==', 'base64')
  const codec = {
    createFromBuffer() { return {
      isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }),
      resize() { return this }, toPNG() { return data },
    } },
  }
  const images = avatarLibrary(profile, codec)
  const file = join(profile, 'picked.png')
  writeFileSync(file, Buffer.concat([data, Buffer.from('private-marker')]))
  const id = images.add(file)
  assert.equal(images.add(file), id)
  assert.equal(images.choices().length, 1)
  assert.equal(avatarLibrary(profile).resolve(id), 'data:image/png;base64,' + data.toString('base64'))
  assert.ok(isPortrait(images.resolve(id)))
  assert.equal(isPortrait(file), false)
  assert.equal(images.resolve(file), undefined)
  writeFileSync(join(profile, 'portraits', id + '.png'), 'damaged')
  assert.equal(avatarLibrary(profile).resolve(id), undefined)
  writeFileSync(file, '<svg>not a raster image</svg>')
  assert.throws(() => images.add(file), /PNG/)
  const large = Buffer.from(data)
  large.writeUInt32BE(4900, 16)
  writeFileSync(file, large)
  assert.throws(() => images.add(file), /4096/)
})

test('the shared avatar protocol receives only clip identity and stage state', () => {
  const event = stageSignal({ sceneId: 'r', generation: 0, turnId: 'turn', playbackId: 'clip', status: 'stopped' })
  assert.deepEqual(event, { type: 'playback', id: 'clip', status: 'ended' })
  assert.deepEqual(stagePose(false), { type: 'state', state: 'idle' })
})
