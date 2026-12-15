import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { localCatalog } from '../../../catalog-worker/scripts/local.mjs'

const pythonPath = execFileSync('python3', ['-m', 'site', '--user-site'], { encoding: 'utf8' }).trim()
const local = await localCatalog({ assets: true })
const home = mkdtempSync(join(tmpdir(), 'catalog-site-'))
try {
  const browser = spawn(
    'python3',
    [resolve(import.meta.dirname, 'catalog.py'), local.origin, resolve(process.argv[2])],
    {
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH,
        PYTHONPATH: pythonPath,
        PYTHONDONTWRITEBYTECODE: '1',
        HOME: home,
        TMPDIR: home,
      },
    },
  )
  const [code] = await once(browser, 'exit')
  assert.equal(code, 0)
  const count = await local.db
    .prepare('SELECT COUNT(*) AS n FROM reports JOIN releases USING(digest) WHERE qualifiedId=? AND edition=?')
    .bind('example.studio.battlegrounds', '1.3.0')
    .first('n')
  assert.equal(count, 1)
  console.log('Local report stored', await local.stats())
} finally {
  await local.close()
  rmSync(home, { recursive: true, force: true })
}
