# Offline examples

All names, writing, events and costs are fictional. These files describe test inputs and expectations. They make no network requests and record no observed results.

* [Shareable setup](lighthouse.setup.json) follows version 1 exactly. The recipient sees format, version, name, creator, character name, role and opening. They get four capability preferences with a kind each. The writer has requiredFor and select, voice has optional, language and prefer, portrait has optional and pack, and activity has optional, pack and start.
* [Private scenes](private-scenes.json) supplies the script for Iris and a separate draft for June. Keep this out of the share file. Compare the exact text, speakers and order across restarts.
* [Launcher](launcher.json) assigns the same source and run ID to all steps. Use a fresh run ID on each replay. In A13 supply a timely answer as well as the late one. A14 uses only the delayed answer.
* [Offers](commerce.json) includes fictional costs, a preview, a permanent edition, an expiring subscription and an unavailable choice.
* [Matrix](outcomes.json) maps every [acceptance case](../../docs/open-companion/RELEASE.md) to inputs, visible results, permitted destinations, counts and forbidden effects. Destinations are test doubles or local resources. Zero means the effect must never occur during that run.

## Failure index

| Case | Why the check matters |
| --- | --- |
| A01 | A sample must leave no personal history or background work. |
| A02 | A restart must preserve words without mixing scenes. |
| A03 | Denial and read errors must preserve unsent writing. |
| A04 | A failed save must never trigger another generation. |
| A05 | Stop and uncertainty both rule out automatic repeats. |
| A06 | Voice problems must leave writing usable and private. |
| A07 | Late audio events must not misrepresent what played. |
| A08 | Restore must protect existing work and deletion must persist. |
| A09 | Consent covers just one story and message. |
| A10 | A changed scene invalidates a sharing preview. |
| A11 | Sharing a character must keep private work local. |
| A12 | An interrupted update must leave a usable edition. |
| A13 | A repeated or stale observation must not provoke a reaction. |
| A14 | Disconnection alone cannot confirm a stop. |
| A15 | A bundle can be counted twice when selected by feature. |
| A16 | Proof and operation identity prevent accidental unlocks and charges. |
| A17 | Loss of hosted services must leave local editing available. |
| A18 | Release evidence applies only to the tested artifact. |
| A19 | A dropped link cannot authorize a new route. |
| A20 | A preview binds the decision to one target and action. |

## Fixture controls for F3

Start each independent run at 0 ms. Advance a fake clock for dispatch, delayed completion, playback, expiry, stop and acknowledgment. The launcher uses atMs for arrival, timeMs for occurrence and expiresMs for the expiration instant, all measured from that same origin. Keep the clock independent of the order in which deferred results resolve. Count calls and bytes per destination, durable pairs per scene, draft and save events, playback and drawing, activity starts and reactions, charges by operation, release decisions and extension actions. Preserve trace order across a simulated restart.
