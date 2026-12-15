# Module library

Mount `LibraryView(root, dispatch)` and import `library.css` from the renderer. Send each current host snapshot to `update` with an optional `library` field. Call `dispose` when leaving. The host wraps each `LibraryIntent` with an opaque action ID and revision and supplies a fresh snapshot after success, cancellation or failure. The first view shows installed modules even when the catalog is down.

The host owns file selection, validation, preview IDs, access decisions, billing, activation and serialization. Supply only public export fields in a share preview. Keep the document and private records outside the preview. Each confirmation must match a current host preview and its offered mode. The standard action follows `canConfirm`. The host can offer character or text import independently using `characterOnly` or `textOnly`. A compatible alternative requests another review.

Installing a module sends an empty grant list. During a separate activation review all permissions start unchecked. Required access must be checked before enabling. Denied optional access remains off. Displayed prices and allowances come from the seller offers provided by the host. No offer means the cost is unknown.

## Headless examples

Run `npm run test:area -- src/ui/library`. The fake host presents these synthetic cases.

| Review | Visible outcome | Captured actions |
| --- | --- | --- |
| Direct import with unavailable catalog | Harbor · Edition 1, Portrait by Example studio, compatible, no download, This PC, cost unknown | import → confirm standard with zero grants |
| Missing voice | One-time 7 credits and recurring 4 credits for 20 minutes monthly. Full installation unavailable. | confirm text with zero grants |
| Changed access | Play sound pending review, optional match facts denied | confirm update with zero grants → separate activation review → confirm with audio only |
| Share Iris | Character name, role and opening. Private data excluded. | share → confirm → separate personal backup |
| Remove Harbor | The lantern room affected, Iris edits retained, Initials offered as a replacement. Subscription continues until canceled. | review removal → cancel |

The canceled removal leaves Edition 1 enabled. The direct import generated zero purchases, grants or activations. These checks cover renderer actions. The host must separately verify actual exported bytes and installed state.
