# Synthetic conformance inputs

Keep this directory out of the shipped app. Import `fixtures/index.ts` from tests only. Read `outcome(id)` for the scenario, allowed destinations, visible effects and forbidden effects. Drive the real component or host using the sample inputs, assert the visible state separately, then compare **observed** counters with `assertCounts(id, counters)`. Never use the expected counts to produce observed values.

| Cases | Fixture entry points |
| --- | --- |
| A01–A05 | `forbidden`, `setup`, `harbor.turns`, `orchard`, `fakeTransport`, `deferred`, `clock` |
| A06–A08 | Same script, `wav()` for silence, `assertTerminal` for one playback ID. Use real backup and a temporary profile. |
| A09–A10 | `fakeSession` for unit tests, `assertFields` on the actual adapter's outbound call in integration |
| A11–A14 | `setup`, `fakeActivity(runId)`, `assertUnique` on accepted occurrences only. Input intentionally repeats one occurrence. |
| A15–A17 | `offers`, `commerceEvents`, `fakeReceipt`, `forbidden` after removal |
| A18 | `outcome('A18')` with independent artifact evidence and invalid copies |
| A19–A20 | `clock`, `deferred`, `assertFields`, `forbidden` on unused routes |

A minimal passing harness check follows. The default detector increments its counter even if an application catches the rejection. Attach each relevant detector explicitly. They do not monitor uninstrumented operations.

```ts
import assert from 'node:assert/strict'
import { forbidden, fakeTransport } from './index.ts'

const guard = forbidden()
const { transport } = fakeTransport(guard.transport)
await assert.rejects(transport({
  path: '/', method: 'GET', maxBytes: 1, signal: new AbortController().signal,
}), /Unexpected/)
assert.equal(guard.counts.remoteCalls, 1)
```

Use `spy()` for call counts and field names. Compare only synthetic values inline inside an injected handler. Advance the clock in milliseconds and resolve each gate separately. The minimal draft store, writer, session, voice and sink stand in for missing neighbors in unit tests only. The 100 ms WAV is mono 16-bit PCM, 24 kHz. Neither this fixture nor a passing harness test establishes real playback or acceptance of an integration case.
