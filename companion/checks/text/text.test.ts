import { test } from 'node:test'
import { outcome } from '../../fixtures/index.ts'
import { textCases } from './cases.ts'

for (const [i, run] of textCases.entries()) {
  const id = 'A0' + (i + 1)
  test(id + ' ' + outcome(id).visible, async () => { await run(false) })
}
