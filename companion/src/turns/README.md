# Turn controller

Pass the revision 1 store, policy, context builder, provider lookups and synchronous event callback to `createTurnController`. The host should call `stop()` before changing scenes, bindings or preferences, revoking access or deleting a scene. Call `forgetDeletedScene(id)` after confirmed deletion to release a volatile answer. Reopening a scene can show `getUnsaved(id)` ahead of its durable recovery state.

| Event | UI behavior |
| --- | --- |
| draft, writing | Show the submitted line. Keep a newer draft separate. |
| failed | Display the reason. Only retry a send explicitly if recovery confirms a draft. |
| uncertain | Review possible delivery by ID. No automatic resend. |
| unsaved | Offer copy and save-only retry while this process is alive. |
| staged | The exact answer can be saved after restart. |
| saved | Show committed text immediately. A finished playback may also carry this stage. |
| synthesizing, playing | Show voice progress. Only the matching started event means sound began. |
| speech-failed, stopped | Keep the transcript. Check playback records separately from written history. |

Before staging succeeds, a crash can lose the exact answer. Recovering an uncertain operation cannot reconstruct it. A lost commit acknowledgment triggers reconciliation by ID. Saving again never dispatches a writer or starts speech. Stop invalidates the local attempt synchronously. A provider may have already processed the request or may ignore cancellation.

The local doubles in `index.test.ts` exercise ordering and errors with deferred results. The happy path calls writer, render and play once each, in this order.

```text
begin → draft → writing → dispatch → write → stage → commit → saved
      → synthesizing → render → play → playing → saved (finished)
```
