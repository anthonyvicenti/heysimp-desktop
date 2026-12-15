# Conversation view

Use `ChatView(root, dispatch, stage?)` and pass increasing HostView revisions to `update`. Call `dispose` before unmount. The renderer imports `chat.css`. The host owns the scene, draft, active operation, notices, earlier history and Stop on scene change. Sample mode needs a synthetic scene and a defined `sample` array. Supply the optional stage node once. It receives a local `stage-mode` event with detail `large` or `compact`. The host owns stage disposal.

## Synthetic renders

At 1120 pixels the wide layout places Iris's portrait, scene title, name and “Harbor model · On this PC” beside the reading column. At 360 pixels the same heading sits next to a compact portrait above the thread. Both keep the status, Stop, labeled message field and Send below the conversation. The design switches at 48 rem. The 360 and 1120 DOM fixtures verify content and keyboard behavior. Geometry, zoom and screen reader checks remain for the built desktop.

Focus proceeds through Character, Full stage, the conversation and any paging, playback and recovery actions, enabled Stop, Your message and Send. Escape or Return to thread focuses the message field. Ctrl or Command with Enter submits. Plain Enter preserves a paragraph break.

## Reproducible observations

Run `npm run test:area -- src/ui/chat`. The fake host records actions without touching providers or storage.

| Synthetic input | Action trace and visible result |
| --- | --- |
| Send A twice, type B, denial, retry | draft A → send A → draft B → retrySend by A's ID. B remains editable. |
| Uncertain delivery, volatile answer, staged answer | checkSession → retrySave → retrySave. No send. |
| Text only, sample, unavailable history | No playback. closeSample → retryOpen. History never appears empty. |
| Read, stop and late audio | replay → stop. Stale operation and old revision ignored. |
| Scrolled up at 125 px | Remains at 125 after append. Earlier lines requests older. At 10 px from the end, follows the next update. |

The transcript renders at most 40 complete pairs per window. Adjacent pages overlap one turn to keep a reading reference. Only newly completed answers enter the live announcement region.

## First use and voice

The host supplies a ready local offer and a matching ready device choice on an unbound scene. Show the model and sharing text before either starter or **Send** issues `firstSend` with this scene, choice and offer. Revalidate in the host. A stale offer or an unbound draft gets **Check again**. Existing bindings use `send`. Opening the thread focuses the first suggestion, or the composer for a draft. Selecting a suggestion sends it immediately. Typing hides suggestions so one cannot replace a draft. Ctrl or Command with Enter submits outside composition.

Only the built-in Iris opening gets paint suggestions on a real thread. In the scripted preview, `send` stays with the existing temporary writer. **Close preview** issues `closeSample`. **Start a real chat** issues `checkText` without preview content. The host discards the preview and checks only the local text service.

When the host provides `speech`, **Hear reply** issues `hearReply` with a committed turn ID. A ready offer for that exact turn enables **Play once** with its voice ID. Older hosts keep the original replay control. An optional `speech.dictation` adds explicit enable, hold and withdrawal controls. Hold Space, Enter or a primary pointer. Release uses the same operation ID and only requests a draft. Stop, cancellation, lost capture while held, window blur, hiding or unmounting cancel it. The page never opens a microphone. The host must enforce grants and scene identity and publish an edited draft on completion only while the original operation is still valid.

The DOM tests simulate host messages, pointer capture and keyboard events. They verify actions and focus, with no inference or media devices.
