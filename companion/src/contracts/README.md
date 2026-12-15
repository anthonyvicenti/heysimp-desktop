# Contract revision 1.4

Import through `index.ts`. Only fields marked `?` may be omitted. Omitted optional features convey no capability. Null writer means unbound. A missing route declaration must be passed as null and denied. All IDs are opaque strings, scoped to a profile unless explicitly portable. Timestamps and expirations are milliseconds on the caller's clock. Sizes are bytes. Sequence numbers start at 1 and ranges are inclusive. Revisions and generations are nonnegative integers.

| Port | Producer | Consumer |
| --- | --- | --- |
| SceneStore, Snapshot | C1 | C3, C5, host |
| RoutePolicy.decide (decideRoute) | C2 | C3, host |
| TurnController, TurnEvent | C3 | host |
| ContextBuilder.build (buildContext), previewSwitch | C4 | C3, host |
| Writer | P1, P4, E3 | C3 |
| Voice, AudioSink | P2, P3, E3 | C3 |
| DeviceTransport, PlaybackDriver, Availability | D2 | P1, P2, P3, host |
| HostView, HostAction, Dispatch | host | D1, U1–U5, D3 |
| SetupDocument, ModuleManifest | M1 | M2, M4, U3 |
| Activity, ActivityEvent, ConnectorHandle | P5, M3 | U4, host |
| Offer, Entitlement | E1 | E2, E3, E4 |
| PeerLink, Proposal | X1–X4 | host |

## Durable work

Open one isolated local profile via C1's `openSceneStore(path)`. Store calls are synchronous. Errors such as missing records, stale references and incompatible schemas throw and must remain distinguishable from empty data. A scene owns its writer, pins and exchanges. A character edit can affect several scenes. Content or binding edits invalidate their previews by revision. Changing a binding also advances generation, atomically. The next draft is independent of both. Preserve the exact speaker label at commit even after the character changes.

Capture the current scene generation in a TurnRef. Begin persists the submitted text separately from the editable draft. Consume that draft only if it is the submitted text. Never overwrite a newer draft on denial, cancellation, retry or recovery. Before dispatch, reconcile as `draft`. After marking possible delivery, reconcile as `uncertain` until an exact answer stages. A rejection before dispatch can be retried explicitly with unchanged text and turn ID, a new operation ID and current generation. Never auto-retry uncertainty. Cancel invalidates outstanding attempts by advancing generation and preserves their recovery classification. A staged answer may only be saved, including after interruption. Repeating a committed finish is idempotent. Reconcile by ID after lost acknowledgment. Store playback records independently by playback ID and scene. Only actual started and finished events count toward heard status. Never include playback records in Snapshot. Import generates fresh IDs and returns new scene IDs in input order.

## Data boundaries

Use RouteRequest for the actual operation. Compare it with declared capability, destination and categories. Approval is scoped to the profile, operation, recipient and categories. Unknown processing always blocks. See RouteDenial for stable user-facing failure keys. A grant, payment or known provider ID alone never authorizes dispatch. For writing, `text` is the new line, `history` complete earlier pairs. Voice uses `speech`, playback `audio`, activity `facts`. Pins require individual approval. Bind previews to the current revision, destination and writer. When selecting a new writer set firstSequence to the next sequence. Earlier history requires an explicit transfer.

A fresh budget includes reserved output. Count the complete candidate without signal via Budget.count. The deterministic fixture uses 4096 code points with 512 reserved. Adapters can provide a model-specific counter. A bound client holds the selected session itself and receives only text and signal. ContextResult names overflow and invalid selections. Result failures carry ProviderError and delivery certainty. The render route receives the reading copy only. AudioSink emits a started event only on driver confirmation, settles after exactly one terminal event, and drops transient bytes. Use stop with the specific playback ID.

The host supplies serializable HostView snapshots with monotone view revisions separate from scene revisions. Dispatch HostAction with a unique id, current view revision and explicit intent. D1 validates the complete action before forwarding it. The host verifies current choices, revision and intent before acting. Never pass filesystem paths from a view. Backup confirmations refer to a host-held preview.

Revision 1.1 adds two story actions to the existing envelope. All revision 1 shapes remain valid.

The local **Manual exchange** choice reserves `manualStoryId`. A person moves the text. No connector can claim this ID. A device destination alone does not imply manual exchange.

- `manualReply` carries the current pending manual turn's `turnId` and the exact `text` the person pasted. The host checks that the turn still awaits a reply. This action grants no clipboard access.
- `revokeStory` carries the selected story's `writerId`. The host revokes that writer's access and cancels affected work while keeping the local transcript.

F3 provides conformance doubles and assertion helpers from `../../fixtures/` once accepted. Runtime modules must never import those test fixtures. The placeholder module and extension records do not implement a parser or authorize execution.

Revision 1.2 adds the Library screen, library review actions and run-specific watcher controls. Confirmations reference a single host-owned preview. Only the host can provide documents, attach a source or solicit run approval. Earlier intents remain valid.

Revision 1.3 adds explicit catalog review, restore and service disconnection. The optional host integration owns all proofs and seller choices. The screen requests a listing by opaque ID. No action accepts checkout instructions, payment details or a receipt.

## Revision 1.4 · Conversation first

The [conversation types](conversation.ts) extend the desktop envelope only. Existing screens, actions, storage and Connect wire contracts stay compatible. A missing field never conveys authority. The main process chooses which views to supply. The desktop validates each action's shape in [actions.ts](../desktop/actions.ts). The host must reject stale view revisions, reused IDs, expired offers, changed evidence and wrong-scene decisions before acting.

- W4 and W5 receive `entry: 'welcome'` for a fresh scene or `'returning'` for a binding, draft, saved writing or recovery. Use `deriveEntry(scene, recovery)` in the host. Selecting Settings opens `screen: 'setup', entry: 'advanced'`. The existing `sample` action enters an isolated preview, `closeSample` leaves it, and `checkText` starts a real check with no sample history.
- W3 supplies text readiness. W4 and W5 see `local: {state:'idle'}`, then `{state:'checking'}`, then e.g. `{state:'choose',choiceIds:['a','b']}` for `selectWriter`, or `{state:'ready',choiceId:'a',offerId:'once',sharing:'Message and character go to this PC.'}`. Resolve labels through `writers`. Send a first line only by explicit action. Apply `matchesFirstOffer` to the host-held preview and the current scene. Consume the preview before dispatch, recheck policy and the actual destination and keep prior bindings on the normal switching path. Retry via `checkText` or open advanced setup for manual control.
- W6 can provide `local: {state:'missing',reason:'No models',remedy:'Choose a model.',setup}` or a failure such as `{state:'failed',reason:'Out of space',remedy:'Free space and retry.'}`. An optional `setup` is a reviewed LocalOffer, e.g. `{offerId:'review',name:'Fixture',source:'Test publisher',downloadBytes:12,storageBytes:36,location:'App data',note:'Test only'}`. Use `{state:'consent',setup}` for review, then `{state:'installing',operationId:'copy',progress:'Verifying'}`. Only approve the exact offer displayed. Scope cancel and removal to the corresponding app-owned operation.
- W9 and W10 receive e.g. `phone: {canReconnect:true,permitted:false,usb:'unavailable',guidance:'Reconnect the cable.'}`. A remembered binding may enable a Reconnect offer. It grants nothing. Host permission applies to one current scene and precedes pairing. Use the existing [ConnectView and ConnectCommand](connect/README.md) with their own IDs and revisions for invitations, comparison, approvals, direct media and disconnect. Revoke invalidates every active grant for this phone.
- W11 can show `speech: {state:'idle',dictation:'off'}`, then `{state:'checking',turnId:'saved'}`, `{state:'ready',turnId:'saved',voiceId:'pocket',dictation:'ready'}` or `{state:'unavailable',guidance:'Start the local voice.'}`. The existing turn reports playback. Only explicit opt-in can enable future playback. A held press goes through `listening` and a normal release through `transcribing` to an editable draft. Cancellation and revocation discard late work.

See [typed examples of every new action](../desktop/actions.test.ts) and [offer checks](conversation.test.ts). The examples omit the common envelope until dispatch, when the caller adds a unique `id` and the current `revision`. Receivers must not infer consent from an example or a display label.
