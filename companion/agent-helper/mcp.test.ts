import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { lines, lineLimit, socketPath } from '../src/advisers/pipe.ts'
import { openPipe, tools } from './mcp.ts'

test('only the five bounded activity tools are advertised', () => {
  assert.deepEqual(tools.map(tool => tool.name), ['activity_list', 'activity_request', 'activity_next', 'activity_reply', 'activity_stop'])
  for (const tool of tools) {
    assert.equal(tool.inputSchema.additionalProperties, false)
    assert.doesNotMatch(JSON.stringify(tool.inputSchema), /image|path|shell|chat|url|credentials|command/i)
  }
  assert.deepEqual(tools[4].inputSchema.required, ['runId'])
})

test('pipe accepts split UTF-8 messages, then rejects oversize or malformed input and invalid endpoints', () => {
  for (const bad of [Buffer.from('bad\n'), Buffer.alloc(lineLimit + 1), Buffer.from([255, 10])]) {
    const stream = new PassThrough()
    const results: unknown[] = []
    let failed = 0
    const dispose = lines(stream, value => results.push(value), () => { failed++ })
    const bytes = Buffer.from('{"name":"🌱"}\n{"id":1}\n')
    stream.write(bytes.subarray(0, 10))
    stream.write(bytes.subarray(10))
    stream.write(bad)
    dispose()
    stream.end()
    assert.deepEqual(results, [{ name: '🌱' }, { id: 1 }])
    assert.equal(failed, 1)
  }
  for (const endpoint of ['../pipe', '0', 'x'.repeat(24)]) assert.throws(() => socketPath(endpoint))
})

test('pipe strips a leading UTF-8 BOM and openPipe accepts antigravity alongside codex and claude', () => {
  const stream = new PassThrough()
  const results: unknown[] = []
  let failed = 0
  const dispose = lines(stream, value => results.push(value), () => { failed++ })
  stream.write(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"jobId":"j1","text":"hi"}\n')]))
  dispose()
  stream.end()
  assert.deepEqual(results, [{ jobId: 'j1', text: 'hi' }])
  assert.equal(failed, 0)
  assert.throws(() => openPipe('bad-endpoint', 'antigravity'), /Unsupported activity connection/)
  assert.throws(() => openPipe('a'.repeat(24), 'other'), /Choose a supported client/)
})
