import assert from 'node:assert/strict'
import { createHash, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { copy, corrected, installed, lateAdviser, question, release, update } from './index.ts'
import { proof, publicKey } from './signed.ts'

test('the signed public record covers exactly the proposed module, including whitespace', () => {
  const bytes = readFileSync(new URL('./example.json', import.meta.url))
  const signature = Buffer.from(proof.signature, 'base64')
  assert.ok(verify(null, Buffer.from(proof.payload), publicKey, signature))
  assert.ok(!verify(null, Buffer.from(proof.payload + ' '), publicKey, signature))
  assert.equal(release.size, bytes.length)
  assert.equal(release.digest, createHash('sha256').update(bytes).digest('hex'))
  assert.notEqual(copy.installationId, installed.installationId)
  assert.ok(update.access.fields.includes('turn') && !copy.access.fields.includes('turn'))
})

test('a late answer echoes the original revision, even after cancellation and correction', async () => {
  const stale = await lateAdviser.answer(question, AbortSignal.abort())
  assert.equal(stale.revision, question.revision)
  assert.notEqual(stale.revision, corrected.revision)
})
