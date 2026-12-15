import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commandFailure } from './command.ts'

function denied(code: string) {
  return Object.assign(Error('private pipe or profile path'), { code, path: 'private path' })
}

test('a blocked Windows pipe reports the exact permission code and a one-time retry', () => {
  for (const code of ['EPERM', 'EACCES']) {
    const result = commandFailure(denied(code), 'connect', 'win32')
    assert.equal(result.status, 'permission-denied')
    assert.equal(result.phase, 'connect')
    assert.equal(result.code, code)
    assert.equal(result.retryable, true)
    assert.match(result.message, /Windows blocked the HeySimp connection/)
    assert.ok(result.message.includes(code))
    assert.match(result.message, /one-time approval/)
    assert.match(result.message, /Stop if already approved/)
    assert.doesNotMatch(JSON.stringify(result), /private|pairing file/)
  }
})

test('file permissions are distinct from pipe access and stay free of profile details', () => {
  const file = commandFailure(denied('EACCES'), 'setup', 'win32')
  assert.equal(file.phase, 'setup')
  assert.match(file.message, /Windows blocked access to the HeySimp pairing file/)
  assert.equal(file.retryable, true)
  assert.doesNotMatch(JSON.stringify(file), /private/)
  assert.doesNotMatch(commandFailure(denied('EPERM'), 'connect', 'linux').message, /Windows/)
})

test('missing local pairing data does not imply that the pipe is absent or the activity expired', () => {
  const file = commandFailure(denied('ENOENT'), 'setup', 'win32')
  assert.equal(file.status, 'pairing-missing')
  assert.equal(file.phase, 'setup')
  assert.equal(file.code, 'ENOENT')
  assert.equal(file.retryable, false)
  assert.match(file.message, /missing from this profile.*same Windows account/)
  assert.doesNotMatch(JSON.stringify(file), /private|expired|approval|sandbox/)
  assert.doesNotMatch(commandFailure(denied('ENOENT'), 'setup', 'linux').message, /Windows/)
  const invalid = commandFailure(denied('private data'), 'setup', 'win32')
  assert.equal(invalid.status, 'unavailable')
  assert.equal(invalid.phase, 'setup')
  assert.equal(invalid.retryable, false)
  assert.match(invalid.message, /prepare the HeySimp command/)
  assert.doesNotMatch(JSON.stringify(invalid), /private|expired|approval|sandbox/)
})

test('a command that may have reached the desktop must never be replayed', () => {
  for (const code of ['EPERM', 'EACCES', 'ENOENT', 'EPIPE', 'ECONNRESET', 'ETIMEDOUT', undefined]) {
    const result = commandFailure(code && denied(code), 'exchange', 'win32')
    assert.equal(result.status, code === 'EPERM' || code === 'EACCES' ? 'permission-denied' : 'unavailable')
    assert.equal(result.phase, 'exchange')
    assert.equal(result.code, code)
    assert.equal(result.retryable, false)
    assert.match(result.message, /Delivery is unknown.*Stop.*Do not repeat/)
    assert.doesNotMatch(JSON.stringify(result), /private|approval|fresh prompt|expired/)
  }
})

test('stale, lost and unknown connections retain only known codes and never request extra permissions', () => {
  for (const code of ['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'private data', '']) {
    const result = commandFailure(denied(code), 'connect', 'win32')
    assert.equal(result.status, 'unavailable')
    assert.equal(result.phase, 'connect')
    assert.equal(result.code, code.startsWith('E') ? code : undefined)
    assert.equal(result.retryable, false)
    assert.match(result.message, /Could not reach HeySimp.*fresh prompt/)
    assert.doesNotMatch(JSON.stringify(result), /private|approval|expired|sandbox/)
  }
})
