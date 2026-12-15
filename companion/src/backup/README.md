# Private backup v1

The host calls `previewExport(store, sceneIds)` or `previewRestore(path)` on the main process. Display the returned summary before confirmation. Keep the original preview in the host, bind it to this profile and choice, and discard it on cancel or profile change. Never accept paths or preview objects from a renderer. The host's file chooser supplies the destination or source.

On confirmation call `writeBackup(path, preview)` or `restoreBackup(store, preview)`. Each takes the exact reviewed content once. A later edit to the source file or profile cannot change that content. Export returns the byte count. Restore returns counts and fresh scene IDs in the selected order. Reopen the original file for a new review if you need a different selection.

## Scope and format

This is readable, unencrypted private text. Use a private directory. Personal writing may itself contain sensitive information. Unlike a shareable setup, this UTF-8 JSON document includes committed dialogue, character edits, historical speaker names and pins, including private notes and approval flags. It omits credentials, rights, installed assets, connections, drafts, pending operations and playback metadata. No setup, provider or voice is activated.

Version 1 has exactly `format: "heysimp.backup"`, `version: 1`, `characters` and `scenes`. Relationships use short archive-local IDs prefixed c, s, p and t. The F2 Snapshot fields and strict validation are in `format.ts`. Sequence numbers start at 1 and have no gaps. The limits are 16 MiB, 2,000 characters and scenes each, 100,000 combined pins and exchanges, and 1,048,576 UTF-16 code units per text field. Invalid Unicode and embedded NULs fail validation.

## Failure recovery and A08 evidence

Writes use a new private sibling, sync and close it, then reread, validate and hard-link it to an unused name before cleaning up. Use a new filename if the destination exists. A filesystem without hard links cannot publish this format safely with this implementation. If the process stops abruptly, inspect any leftover hidden .part file privately before discarding it. Restore uses one C1 transaction and generates fresh IDs. On failure, correct the cause and retry or reopen the original backup. Existing work remains in place.

`npm run test:area -- src/backup` uses temporary SQLite files. The success case moved two selected scenes and two Unicode pairs from a three-scene source. The destination grew from one to three scenes, with no grant, binding, asset or playback records added. Unsupported data and a triggered failure inserting the second scene each left the reopened destination at one scene, one character and zero messages. Retrying the transaction after clearing the fault succeeded. A pre-existing export target retained its exact original bytes with no temporary sibling left.
