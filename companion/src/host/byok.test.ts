import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { accountAdviser, byokAdviser, normalizeByokConfig } from './byok.ts'
import { byokStore } from './byokStore.ts'
import type { AdviserJob } from '../contracts/index.ts'

const questionJob: AdviserJob = {
  protocol: 1,
  runId: 'run-1',
  jobId: 'job-1',
  snapshotId: 'snap-1',
  revision: 1,
  remainingMs: 10000,
  facts: { phase: 'recruit', gold: 6, tier: 3 },
  rows: { warband: ['Minion A 4/4'] },
  kind: 'question',
  questionId: 'q-1',
  question: 'Should I level?',
}

test('normalizeByokConfig enforces HTTPS for remote endpoints and allows HTTP only on localhost', () => {
  const remote = normalizeByokConfig({ url: 'https://api.openai.com/v1/', model: 'gpt-4.1-mini', apiKey: 'sk-test' })
  assert.equal(remote.config.url, 'https://api.openai.com/v1')
  assert.equal(remote.summary.host, 'api.openai.com')
  assert.equal(remote.summary.local, false)
  assert.equal(remote.summary.hasKey, true)

  const local = normalizeByokConfig({ url: 'http://127.0.0.1:1234/v1', model: 'qwen', apiKey: '' })
  assert.equal(local.summary.local, true)
  assert.equal(local.summary.hasKey, false)

  assert.throws(() => normalizeByokConfig({ url: 'http://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-1' }), /HTTPS/)
  assert.throws(() => normalizeByokConfig({ url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: '' }), /API key/)
  assert.throws(() => normalizeByokConfig({ url: 'https://user:pass@api.openai.com/v1', model: 'm', apiKey: 'sk-1' }), /credentials/)
  assert.throws(() => normalizeByokConfig({ url: 'https://api.openai.com/v1', model: '', apiKey: 'sk-1' }), /model/)
})

test('byokAdviser sends structured facts with Bearer auth and returns a validated reply', async () => {
  let seenUrl = ''
  let seenAuth = ''
  let seenBody = ''
  const adviser = byokAdviser(
    { url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-secret' },
    undefined,
    'Lead with one pick.',
    ['Note A'],
    async (input, init) => {
      seenUrl = String(input)
      seenAuth = (init?.headers as Record<string, string>).Authorization ?? ''
      seenBody = String(init?.body ?? '')
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'Level now while you have 6 gold.' } }] })
    },
  )

  const reply = await adviser.answer(questionJob, new AbortController().signal)
  assert.equal(seenUrl, 'https://api.openai.com/v1/chat/completions')
  assert.equal(seenAuth, 'Bearer sk-secret')
  assert.match(seenBody, /Should I level\?/)
  assert.equal(reply.kind, 'answer')
  assert.equal(reply.text, 'Level now while you have 6 gold.')
  assert.equal(reply.questionId, 'q-1')
})

test('byokAdviser surfaces auth rejection cleanly without leaking secrets', async () => {
  const adviser = byokAdviser(
    { url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-super-secret' },
    undefined,
    '',
    [],
    async () => new Response('Unauthorized sk-super-secret', { status: 401 }),
  )
  await assert.rejects(() => adviser.answer(questionJob, new AbortController().signal), /API key rejected/)
})

test('byokStore encrypts saved credentials via OS sealer (never plaintext on disk) and clears cleanly', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-byok-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const xorSeal = (buf: Buffer) => Buffer.from(buf.map((b) => b ^ 0x5a))
  const sealer = {
    available: () => true,
    seal: (plain: string) => xorSeal(Buffer.from(plain, 'utf8')),
    open: (sealed: Buffer) => xorSeal(sealed).toString('utf8'),
  }
  const store = byokStore(dir, sealer)
  assert.equal(store.canSave, true)
  assert.equal(store.load(), undefined)

  const summary = store.save({ url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', apiKey: 'sk-never-plaintext' })
  assert.equal(summary.host, 'api.openai.com')
  const rawOnDisk = readFileSync(join(dir, 'byok.sealed'), 'utf8')
  assert.doesNotMatch(rawOnDisk, /sk-never-plaintext/)

  const loaded = store.load()
  assert.equal(loaded?.config.apiKey, 'sk-never-plaintext')
  assert.equal(loaded?.summary.model, 'gpt-4.1-mini')

  store.clear()
  assert.equal(store.load(), undefined)
})

test('accountAdviser routes structured observations through signed-in HeySimp chat cleanly', async () => {
  const seen: { role: string; content: string }[][] = []
  const adviser = accountAdviser(
    async (messages) => {
      seen.push([...messages])
      return 'Level to Tavern 4 now.'
    },
    undefined,
    'Be concise.',
    ['Note 1'],
  )
  const reply = await adviser.answer(questionJob, new AbortController().signal)
  assert.equal(seen.length, 1)
  assert.match(seen[0]![1]!.content, /Should I level\?/)
  assert.equal(reply.kind, 'answer')
  assert.equal(reply.text, 'Level to Tavern 4 now.')
})
