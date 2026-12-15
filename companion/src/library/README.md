# Local setup and edition reviews

Use one synchronous `openLibrary(store, options)` per C1 profile. Opening reconciles any unfinished stage and returns its module IDs in `library.recovered`. The host owns file dialogs, inventory, rights and any later provider use. Supply an inventory of other installed editions and providers. The library adds its own current editions. All callbacks should read local state only.

```ts
const library = openLibrary(store, {
  inventory: () => ({ providers: [{ kind: 'writer', id: 'script' }] }),
  rights: manifest => localEditionDecision(manifest),
  offers: () => localOffers,
})
const review = library.preview(bytes)
// After the user has reviewed library.state().preview and chosen a mode
const result = library.confirm(review.id, 'character', [])
```

- `preview(input)` parses an M1 setup or module. The host retains a detached copy, so selecting another file cannot change a pending action. Send `state()` to U3 as `library`. It includes installed editions and at most one review. An absent offer shows an unknown cost.
- `confirm(previewId, mode, grants)` accepts only an offered mode and an empty grant list. Defaults are `standard` and `[]`. It checks inventory, availability, affected scenes, prices, changes and rights again. A changed review yields `{status:'refreshed', preview}` with a new ID. An applied result may contain a new `sceneId`, a shareable JSON string in `file` or an advisory `notice`. A canceled, consumed or replaced ID cannot confirm again. Call `cancel(previewId)` to discard the review.
- Setup confirmation imports a new character and empty scene transactionally via C1. Standard mode retains the public recommendations. Character mode omits them. Text mode retains just the writer preference. An optional recommendation-index write failure leaves the imported character intact and returns a notice. `choices(characterId)` reads the retained preferences. None bind a writer or authorize access.
- `alternative(previewId, choiceId)` reviews a different recommended pack with the exact ID U3 supplied, such as `portrait:example.studio.dock`. For removal or disable, reviewing another installed edition replaces the pending action with a separate activation review.
- `review(moduleId, operation)` handles rollback, disable, removal and explicit activation of a compatible data edition with no requested access. Access-bearing modules remain off. Purchase restore and access approval belong to the host's other flows. Removal never touches the characters, their recommendations or their writing.

## Sharing

Call `share(sceneId, selection)` for a U3 review or `shareSetup(snapshot, selection)` with a single selected character for the validated document. The host specifies the public name, creator, fields and capabilities. Inspect the reviewed text before sharing. A selected prose field can contain anything its author wrote there.

```ts
const preview = library.share(sceneId, {
  name: 'Lighthouse evenings', creator: 'Example studio', fields: ['role', 'opening'],
  capabilities: [{ kind: 'writer', requiredFor: 'conversation', select: 'ask' }],
})
```

The file contains `format`, `version`, `name`, `creator`, `character` and `capabilities`. The character includes name, role and opening. Unselected role or opening text becomes blank. Description and personality require explicit inclusion. Only M1 public preferences can accompany it. A personal backup is a separate C5 action. Only the host writes the confirmed file to a user-chosen destination.

## Edition safety

An injected decision of `'full'` for the exact manifest permits installation. Missing, `'preview'` and `'unavailable'` decisions allow public review only. Offers never confer rights. For example a host may approve the public `example.studio.harbor` edition `preview` and withhold the separate edition `full`. No module ID is hardcoded in the implementation. Assets are manifest names only. Installation has no download, billing or provider entry points.

C1 persists complete JSON edition records. M2 extends the record locally with the validated manifest, a unique installation ID and previous manifest metadata. The reserved `@library` edition indexes these records and tracks enabled installations, the one available rollback and recommendations. Public IDs cannot collide with this key. Indexing precedes staging. An exception from the injected `afterStage` leaves a recoverable candidate and the last committed edition in use. A fresh review or reopen discards the candidate. Rights are checked again before commit. Removal writes empty markers into both C1 slots and drops the index entry. Restored or upgraded editions start off.

## Offline evidence

Run `npm run typecheck` and `npm run test:area -- src/library` in `companion/`. The tests use isolated SQLite profiles and synthetic providers, rights and offers.

| Case | Observed outcome |
| --- | --- |
| A11 share and import | F3 Iris with name, role, opening and four public preferences. Zero private markers, pins, messages, bindings, grants or restricted filenames in the export. One unbound character on the recipient. |
| A12 cancel and interrupt | Edition 1 stays current. Edition 2 staged at interruption. Reopen restores 1 with no candidate. Unsupported edition 3 and a startup hook are rejected. |
| A12 upgrade and rollback | Reopen on 2, roll back and reopen on 1. Edited role, later pin and another scene’s draft survive. |
| Rights lost during staging | Refreshed public review, edition `preview` still current, no staged `full` edition. |
| Install effects | Zero enabled modules, grant updates, preference writes, fetch calls or discovery intervals. |

## Activity editions

Use `openModuleLibrary(store)` for a real desktop store. Calls with the same journal share one review and one set of active pins. Check `hasModuleStorage(store)` for older adapters. Use `preview(bytes, optionalTargetInstallationId)` for a local file. Only the trusted distribution controller uses `previewVerified(bytes, proof, recheck, optionalTargetInstallationId)`. It verifies the signature and authenticated index before calling. The synchronous recheck must verify continuing availability against that index. If the controller needs to refresh, do it before confirmation. No renderer can supply a proof or destination.

Show `state()` to the main window. Get the compiled public document from `inspect(reviewId)` for a synthetic replay, without installing. `confirm(reviewId)` returns the installation ID. `cancel(reviewId)` discards the in-memory review. Use `review(installationId, 'rollback' | 'remove')` and the same confirmation controls. A new file never updates another installation implicitly.

On Allow once, `pin(installationId)` provides the installed plan and exact digest. Check `valid()` before each delivery and abort on revocation. Keep the pin while a run is active and call `release()` on every exit path. Updates leave the current run on its approved edition. Removal and rollback wait for Stop. All activity controls restart off.
