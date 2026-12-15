import { test } from 'node:test'
import { oneStory, switching } from './cases.ts'

test('A09 only the selected story receives a new line and local-only blocks the next line', async () => {
  await oneStory(false)
})
test('A10 stale approval shares nothing, then one reviewed pair and a separate explicit recap cross', async () => {
  await switching(false)
})
