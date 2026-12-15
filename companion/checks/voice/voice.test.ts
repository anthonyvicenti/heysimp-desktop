import { test } from 'node:test'
import { interruption, scorePreview, speechFailures } from './speech.ts'
import { personal } from './personal.ts'

test('A06 saving survives slow, refused and broken speech', async () => { await speechFailures(false) })
test('A07 replay uses one stopped clip with no late animation', async () => { await interruption(false) })
test('A08 private offline restore, rollback and deletion during dispatch', async () => { await personal(false) })
test('U6 scores a real preview and rejects a forbidden send', async () => { await scorePreview(false) })
