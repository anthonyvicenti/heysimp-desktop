# Using Open Companion

For the private Linux x64 UX build, open **Open Companion.desktop** in the owner folder. Follow the [launcher guide](../../../connect-checks/alpha/README.md) for prerequisites and recovery. The launcher owns a separate UX profile and phone service. Keep earlier versions and their profiles separate.

For desktop-only development use Node 24 and npm 11 in `companion/`. Follow the [package setup](../../README.md), run `npm run build` and deliberately launch with `npx --no-install electron .`. This uses the operating system app data directory under `heysimp-open-companion/profile`. Phone activation needs the launcher.

## Start with Iris

1. **Try a sample** starts a scripted preview. Pick a color. **Close preview** discards it. **Start a real chat** leaves all sample text behind.
2. **Chat on this PC** checks a trusted Ollama service with cloud features disabled. With a single compatible local model, read its name and what will be shared and choose a starter or send a typed line. Multiple models need an explicit choice. The app neither installs an unreviewed model nor changes the selected writer on failure.
3. In chat, **Menu → Settings → Setup** has **Check this PC** and **Import offline assets**. The latter copies reviewed files. The local service must load them separately. See [manifest and service instructions](../devices/README.md). Local addresses alone cannot establish offline processing.
4. Select **Hear reply** to check a local Pocket TTS voice and **Play once** to hear a saved reply. Choosing a voice in **Settings → Voice** enables automatic playback of future replies. **Text only** turns it off. **Stop** interrupts sound. A replay never asks the writer to generate again.
5. **Enable microphone** checks a trusted local recognizer. Hold to dictate and review your text. **Send** or Ctrl/Command + Enter submits. Enter inserts a line break. The Linux recorder and recognizer prerequisites are in the launcher guide.

## Continue a story

Choose **Menu → Settings → Stories → Manual exchange** and review the selection. In the conversation, **Send** opens a copy and paste window. Copy your line into the story app, paste its answer into Open Companion and select **Save exchange**. The app never reads the clipboard. Minimizing the window keeps the form open. Canceling or quitting keeps your unsent line for **Retry sending**. A pasted answer needs to be saved before quitting.

**Characters → Change writer** lets you choose a new writer and preview what it will receive. A new local writer gets no old messages by default. You can approve a range of complete exchanges or write your own recap. Editing the scene invalidates the preview. An unsent line from before a switch needs to be reviewed and entered as a new message.

Automatic story connections require a connector that can identify one conversation and match its final assistant answer. This build includes no live vendor connections. The tests offer two simulated stories. A connected story receives only the new line. On returning, review the gap and optionally use **Write a recap** to send a separate message. **Revoke story access** stops the local attempt and blocks further sends to that story until fresh approval. Check the external story before retrying an uncertain delivery.

## Keep your work

Use **Characters** to edit a character, open or create a scene, and save facts and private notes. Character changes apply across that character's scenes. Only approved facts go into the writer's context. Voice selection is independent. If you lose a service, you can still read, edit and export locally.

If a reply is marked unsaved, copy it or use **Retry saving** before quitting. Until staging succeeds, that exact reply exists only in memory. If delivery is uncertain, review the status before sending again. The app never automatically resends a line.

**Menu → Settings → Personal backup** exports committed exchanges, character edits and pins from selected scenes. **The JSON is unencrypted and includes private notes.** Choose a new name in a private folder on a drive that supports hard links. The file omits unsent drafts, connections, permissions, playback records and installed assets. **Restore from file** shows a review. **Restore as new** creates independent copies, leaving existing writing in place. Open a copy under **Characters** and choose its writer. See [backup limits and recovery](../backup/README.md).

## Check the software without opening a window

Run `npm run typecheck`, `npm test`, `npm run build`, `npm run smoke -- text`, `npm run smoke -- voice`, `npm run smoke -- sessions`, `npm run smoke -- modules`, `npm run smoke -- commerce` and `npm run smoke -- expansion` from `companion/`. The smokes use disposable profiles, synthetic services and muted output. The [verification record](../../../docs/open-companion/evidence/verification.md#i6) separates those results from the pending physical desktop and real provider checks.

## Try a creator’s setup

1. Choose **Import a setup** on the first screen or **Library** then **Import a file**. Pick the [free lighthouse setup](../../creator-kit/examples/free.setup.json). Review the character, missing features, destinations and cost. An unknown price does not mean free.
2. Choose **Import character only** if the listed features are unavailable. To retain the public recommendations, check the local writer first and use **Install**. A new scene starts with no connected writer. Choose your own in **Setup**. You can use initials and keep voice off.
3. In **Library**, choose **Share a setup** to inspect the character's public text and suggestions. Check that the prose itself contains nothing private. Choose **Save setup file** and a fresh filename. Keep **Personal backup** private. It serves a different purpose.
4. Review module metadata separately. An edition without confirmed rights remains a preview. Installation leaves capabilities off. Review affected scenes before removing a module. **Roll back** returns to the preceding committed edition while preserving later character and scene edits. An interrupted installation is cleared on reopen.

A second creator edits only their JSON file and validates it with the [creator kit](../../creator-kit/README.md). No app code edits, catalog or account are required for compatible character files.

### External commentary

The [offline match example](../../examples/match/README.md) uses a separate process and two simulated launchers. A supplied request shows its source, end condition, recipient and fields. **Allow once** starts one read-only binding. Commentary is separate from personal chat. **Mute commentary** keeps the caption. **Stop watching** or **Revoke access** cancels pending output. If the source cannot confirm shutdown, check it separately. The normal desktop ships without a live launcher, capture source or commentary service.

## Optional service rehearsal

Only the offline checks supply a seller, hosted providers and local catalog snapshots. The regular app uses none of them. In the rehearsal **Setup** shows the selected offers once per edition, initial total, recurring terms, limits, processing destinations and recovery contact. Choosing a writer and voice requires separate decisions. Local-only blocks remote processing. **Library** lets you review a listing or a previously saved purchase. A simulated local verifier must match the exact edition before restoring its synthetic content.

**Sign out and remove paid connections** cancels current work, revokes service access, clears the selected paid providers and enables local-only. Save any unresolved staged replies before changing their writers. Keep the package and matching receipt separately. A personal backup retains your writing. It does not store proof of purchase. Cancel renewal with the seller separately. A lost acknowledgment requires checking the original operation before any new attempt. No real payment or seller system is available in this build.

## Connect phone

Choose **Connect phone** in a conversation with a working local writer and choose Android or the PC browser. Keep **Local only** on. Phone permission is independent. Follow the [launcher guide](../../../connect-checks/alpha/README.md) for USB, private invitation and both confirmations. The PC must stay awake. Connected screens return to the same scene. A saved pairing only enables **Reconnect**. Replacing it ends the previous pairing.

**Phone connected** offers separate playback and push-to-talk grants. Select Pocket in Voice for phone playback, or approve the local recognizer for phone dictation. Review the draft before sending. **Disconnect** ends the current session. **Forget phone** blocks access. Clear the browser copy there too. **Stop all** in Privacy blocks remote providers and disconnects the phone. Only the [isolated rehearsal](../../../connect-checks/release/README.md) exercises an approved temporary text relay.

## Optional extension rehearsal

Only the separate [extension rehearsal](../../checks/expansion/cases.ts) explicitly loads [the prototype controls](extensions.ts). The default desktop has no phone, relay, Office, browser or email connection. Pairing the synthetic PC approves its remote text route. A dropped acknowledgment leaves that PC unavailable. A separate review lists each relay hop and the fields visible there. Approval queries the original operation and cannot resend the message.

The document exercise compares an exact selection before replacement. The page example follows one selected page until Stop or navigation. The mail example can only draft and discard. Disabling the rehearsal releases its grants, views and pending callbacks. All endpoints and content are synthetic.
