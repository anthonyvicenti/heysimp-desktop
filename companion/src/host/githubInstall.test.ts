import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchGithubModule, parseGithubRepo } from './githubInstall.ts'

test('parseGithubRepo accepts owner/repo and GitHub HTTPS URLs and rejects unsafe inputs', () => {
  assert.deepEqual(parseGithubRepo('anthonyvicenti/heysimp-battlegrounds'), {
    owner: 'anthonyvicenti',
    repo: 'heysimp-battlegrounds',
    slug: 'anthonyvicenti/heysimp-battlegrounds',
  })
  assert.deepEqual(parseGithubRepo('https://github.com/anthonyvicenti/heysimp-cooking.git'), {
    owner: 'anthonyvicenti',
    repo: 'heysimp-cooking',
    slug: 'anthonyvicenti/heysimp-cooking',
  })
  assert.equal(parseGithubRepo('http://github.com/anthonyvicenti/heysimp-cooking'), null)
  assert.equal(parseGithubRepo('https://evil.example/anthonyvicenti/heysimp-cooking'), null)
  assert.equal(parseGithubRepo('../escape/repo'), null)
  assert.equal(parseGithubRepo('only-one-segment'), null)
})

test('fetchGithubModule downloads .heymod from GitHub Release assets and detects optional connector', async () => {
  const heymodBytes = Buffer.from('{"format":"heysimp.module","version":2}', 'utf8')
  const fakeFetch = (async (url: string | URL) => {
    const href = String(url)
    if (href === 'https://api.github.com/repos/anthonyvicenti/heysimp-battlegrounds/releases/latest') {
      return new Response(JSON.stringify({
        tag_name: 'v1.4.0',
        assets: [
          {
            name: 'battlegrounds.heymod',
            browser_download_url: 'https://github.com/anthonyvicenti/heysimp-battlegrounds/releases/download/v1.4.0/battlegrounds.heymod',
            size: heymodBytes.length,
          },
          {
            name: 'battlegrounds-connector.cjs',
            browser_download_url: 'https://github.com/anthonyvicenti/heysimp-battlegrounds/releases/download/v1.4.0/battlegrounds-connector.cjs',
            size: 350000,
          },
        ],
      }), { status: 200 })
    }
    if (href.endsWith('/battlegrounds.heymod')) {
      return new Response(heymodBytes, { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  const result = await fetchGithubModule('anthonyvicenti/heysimp-battlegrounds', fakeFetch)
  assert.equal(result.filename, 'battlegrounds.heymod')
  assert.equal(result.releaseTag, 'v1.4.0')
  assert.deepEqual(Buffer.from(result.bytes), heymodBytes)
  assert.equal(result.connectorAsset?.name, 'battlegrounds-connector.cjs')
})

test('fetchGithubModule falls back to raw main dist/<short>.heymod when no GitHub release exists yet', async () => {
  const heymodBytes = Buffer.from('{"format":"heysimp.module","version":2}', 'utf8')
  const fakeFetch = (async (url: string | URL) => {
    const href = String(url)
    if (href.endsWith('/releases/latest')) return new Response('not found', { status: 404 })
    if (href === 'https://raw.githubusercontent.com/anthonyvicenti/heysimp-cooking/main/dist/cooking.heymod') {
      return new Response(heymodBytes, { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  const result = await fetchGithubModule('anthonyvicenti/heysimp-cooking', fakeFetch)
  assert.equal(result.filename, 'cooking.heymod')
  assert.deepEqual(Buffer.from(result.bytes), heymodBytes)
})
