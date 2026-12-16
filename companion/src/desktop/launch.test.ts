import assert from 'node:assert/strict'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { launchRequest } from './launch.ts'

test('startup accepts one absolute module path or one exact release and no URL substitutions', () => {
  const uri = 'heysimp://module/example.studio.battlegrounds?version=1.0.0'
  assert.deepEqual(launchRequest(['electron', '--flag', uri]), {
    link: { qualifiedId: 'example.studio.battlegrounds', edition: '1.0.0' },
  })
  const samplePath = process.platform === 'win32' ? 'C:\\a b.heymod' : '/a b.heymod'
  assert.deepEqual(launchRequest([pathToFileURL(samplePath).href]), { file: samplePath })
  for (const arg of [
    uri + '#later',
    uri + '&dest=other',
    'file://other/test.heymod',
    '//other/sample.heymod',
    'relative.heymod',
    '--file=/path.heymod',
  ]) {
    assert.equal(launchRequest([arg]), undefined)
  }
  assert.equal(launchRequest([uri, uri]), undefined)
})
