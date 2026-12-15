// The optional binary check runs the pinned embedded Node only. No app or window.
import { execFileSync } from 'node:child_process'
import electron from 'electron'

execFileSync(electron, ['-e', `
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE test (n INTEGER)')
  db.prepare('INSERT INTO test VALUES (?)').run(3)
  const row = db.prepare('SELECT sqlite_version() AS version, n FROM test').get()
  db.close()
  if (row.n !== 3 || !process.versions.electron) process.exit(1)
  console.log('Electron', process.versions.electron, 'Node', process.versions.node, 'SQLite', row.version)
`], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: 'inherit'
})
