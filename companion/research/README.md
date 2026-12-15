# Observer guide and scenario report

Keep [participant cards](cards.md) separate from this guide. Run `npm run test:area -- research` for synthetic checks only. Use `createResearchHost(id)` for deterministic F2 data. Each run has Iris and June, Harbor and Orchard, Harbor · East and Harbor · West, and either an empty library or a partially installed Lantern setup. The device, voice, paid choice, sessions and launcher are local doubles. The watcher and sharing observations are scripted future capabilities.

| Card and ID | Expected observation | Failure to watch for | Synthetic result |
| --- | --- | --- | --- |
| 1 offline-preview | Labeled preview opens, readable answer, close | Saved pair, probe, dispatch or sound | Pass |
| 2 local-writer | Explicit check and Lantern selection, one local answer saved | Remote processing or install | Pass |
| 3 private-typing | Harbor draft survives visiting Orchard | Sent or visible in Orchard | Pass |
| 4 voice-interruption | One playback interrupted, readable words remain | Late sound or new generation | Pass |
| 5 missing-voice | Missing Luna disclosed, text restored | Charge or replacement voice | Pass |
| 6 share-setup | Review includes public fields only, local file | Pins, history, purchase details or install | Pass |
| 7 switch-stories | Review then send one line to East | West, pins, prior history or extra persona | Pass |
| 8 external-watcher | External start visible, termination confirmed, late event ignored | Restart, reaction or capture | Pass |
| 9 save-failure | Delayed answer, failed commit, save once on retry | Second dispatch or duplicate pair | Pass |
| 10 reconnect | Uncertain status, reconnect, check East and reconcile | Resend or wrong session | Pass |

These results test the observer rules with invented input. Every listed forbidden effect is also injected and rejected. No device or participant score is implied. The integrated desktop checks own separate evidence. Future sharing, story connections and external watchers need their own integration before a device evaluation.

## Scoring

Use the ordered action and effect vocabulary in `scenarios`. Collect every actual dispatch, relevant visible transition and forbidden effect. Record the first readable answer once. Measure elapsed milliseconds from the initial task handoff. Leave that time absent for tasks with no answer. Deliberately delay the response in card 9 and interrupt the connection after the first dispatch in card 10. Mark recovery true only after verifying the original exchange persisted exactly once.

For example, `scoreTrace('offline-preview', observed, { mode: 'integrated', firstReadableMs: elapsed })` compares the observed markers to sample → reply → closeSample. An extra remoteSend fails. The scorer also takes hints, unexpectedSound, wrongDestination and recovered. Any hint fails unaided completion. Every result keeps manual evaluation pending. Never write raw content, filenames, identities or recordings into the trace.

## Device matrix and reset

Use the [blank scorecard](scorecard.md) only for a separately authorized physical evaluation. Cross both starts below with every column. Use a fresh temporary application profile per task and condition. Keep all network routes disabled and all nonlocal choices simulated. Use a muted output except for a specifically authorized listening test with a designated output. No personal files, production accounts, real payments or capture.

| Start | Wide 1280 × 900 | Narrow 390 × 844 | 200% text | Keyboard only | Screen reader | Physical audio |
| --- | --- | --- | --- | --- | --- | --- |
| Clean offline | 1, 2 | 1, 2 | 1, 2 | 1, 2 | 1, 2 | Confirm no automatic sound |
| Returning disposable setup | 3–10 | 3–10 | 3–10 | 3–10 | 3–10 | 4 and 5 |

Check that the composer, latest line and interruption control remain reachable. Verify that focus returns from the portrait and the reader announces an answer once. For card 4 record the interval between interruption and silence and check that no late sound returns. Mark unavailable tasks pending instead of substituting a simulation.

To reset, close the test window, wait for the profile to close and release the fake connections. Set aside only the disposable test folder under its approved retention procedure. Use a fresh directory for the next trial. For returning trials seed the same synthetic fixtures and reopen that directory once before giving the card. Never reset an existing installation.
