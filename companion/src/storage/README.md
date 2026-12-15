# Local scene store

`openSceneStore(path)` opens a single-profile SQLite database synchronously. The caller supplies a private path, owns the handle and calls `close()` on shutdown. Closing twice is safe. An empty file initializes schema 1 and an unrelated random local profile with local-only enabled and sound off. Unknown schemas fail without a migration or data reset. The database is readable private text on disk. The host must distinguish an open or read error from empty history.

Foreign keys tie turns to scenes and both messages and playback to turns. Preferences and grants belong to this file's singleton profile. Scene deletion removes only that scene, its dependent rows and its active selection. Archiving a character preserves scenes. Character and pin edits advance content revisions independently of the draft. Changes to installed editions have their own stage and commit journal. Rollback discards a staged update or returns to the previous committed edition.

Single statement writes are atomic. Multi-step writes, migrations, snapshot reads and reads spanning tables use short synchronous transactions with rollback on error. The host must call Stop before changing scene, writer, permissions or character during an active operation. Switching writers checks revision and advances generation in one transaction. Each callback is checked against the scene, generation, latest turn, operation and required state. Completion retry is idempotent by exact reference.

| Reopen after | Reconcile | Messages for this turn |
| --- | --- | --- |
| beginTurn | draft | 0 |
| markDispatched | uncertain | 0 |
| stageReply | staged | 0 |
| failed second message insert | staged | 0 |
| finishTurn, including repeated finish | committed | 2 |

An unchanged unsent retry uses the same turn ID, a fresh operation ID and current generation. It never consumes the next draft. A new explicit turn can follow an uncertain one. The earlier outcome is still available via `reconcile(sceneId, turnId)`. Cancellation increments generation. A canceled staged answer gets a fresh reference from reconciliation and must be saved before switching writers or starting another turn. Saving never calls a provider. Playback records are separate and leave the text unchanged.

Snapshot import expects C5 to validate the archive first. It rekeys records in a single transaction and returns fresh unbound scene IDs in archive order. Installation, grants, preferences and playback remain untouched. To reproduce failure tests use `npm run test:area -- src/storage`. The tests use temporary databases with a trigger aborting the second message insert.

Activity storage extends schema 1 with additive tables in [modules.ts](modules.ts). The same open handle owns `modules`. It stores exact payloads by SHA-256, current and previous installation references, local draft revisions, signed index high-water marks and known revocations. Saving a private draft with revision 0 creates it and returns revision 1. Subsequent writes require the exact previous revision. Only pass a compiled public document to sharing. Never include active runs, thumbnails or grants in draft data.

A stage holds an uncommitted digest. The commit transaction rechecks the stored bytes, moves the current and previous pointers together and drops unreferenced data. Reopening the profile discards unfinished stages and reports affected installation IDs in `recovered`. A failed disk write leaves the last committed edition available. Free space and restart before retrying the same update. Personal exports only contain the selected scenes and characters.
