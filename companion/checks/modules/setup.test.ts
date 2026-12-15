import { test } from 'node:test'
import { sharing, rollback } from './setup.ts'

test('A11 · install a free character, share only public preferences and use it on a fresh PC', async () => {
  await sharing(false)
})
test('A12 · interrupt, reopen, then roll back without losing edits', async () => {
  await rollback(false)
})
