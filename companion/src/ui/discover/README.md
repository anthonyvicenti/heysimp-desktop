# Discover and edition review

Include `discover.css` after `library.css`. Create `Discover(container, send)` once beside the module shelf. Call `update(view)` on each host revision and `dispose()` when leaving the renderer. The view hides itself outside Library, during another review, and in Studio. Search and filtering use the supplied snapshot. Opening Discover or receiving a link never starts a request.

Pass a `catalog` field in the host view, based on `distributor.snapshot()`. The required fields are `entries` and `expired`. Pass `checkedAt` as a Unix timestamp in milliseconds when available. Use `enabled: false` without a configured registry. A failed refresh can keep the previous entries with `offline: true`. Assessments are optional host decisions keyed by digest. An empty `needs` list means tool availability is confirmed. Omit that list while availability is unknown.

| Incoming view | Visible controls and outgoing `CatalogAction` |
| --- | --- |
| Cached entries or an empty index | Refresh sends `{ type: 'refresh' }` for an explicit index and update check. |
| `pending: { qualifiedId, edition }` from a link, or a result card | Load preview sends `{ type: 'load', qualifiedId, edition }`. A newer edition of an installed catalog copy also sends its `installationId`. No local copy is targeted. |
| `working` with short progress text | Cancel download sends `{ type: 'cancel' }` to abort the current request. |
| `error` and the original `retry` target | Retry requests the exact same edition. Without an edition, Retry checks the index. |
| Link or failure | Dismiss sends `{ type: 'dismiss' }` to clear the pending request or error. |

Use `Review(doc, item, installed, control, catalog, pinnedId)` in the shelf for imports, downloads, updates, rollback and removal. Supply the existing shelf control factory. It receives a label, focus key and an action factory. The review sends only `ModuleAction` values with `reviewId`. The host owns source selection, verification, confirmation and cancellation. If a catalog confirmation is in progress, abort it before discarding the review. After confirmation the shelf renders the installed copy and its separate Start action. Only the host can approve or start a run.

Run `npm run test:area -- src/ui/discover` in `companion/`. The tests use S1 fixtures and injected actions with no network or device access.
