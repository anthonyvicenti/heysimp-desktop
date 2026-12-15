# Output driver contract

Use `createAudioSink(driver, outputId, probe)` for a driver bound to a selected device output. The probe returns its current `Availability` without opening hardware. A mismatched destination or absent driver is unavailable. Without a probe, readiness means a driver is configured. The host checks access before calling `play`. Allocate a fresh playback ID for every play, including a replay of the same turn.

The driver prepares a transient WAV without playing it. Abort must cancel pending work. A handle receives one start request. Report `started` only on actual start, `finished` on natural completion, `output-lost` if the selected device vanishes or `failed` for other errors. Never switch to a different device. Stop must silence immediately. Dispose must release the clip, handles and listeners even after cancellation. Do not throw from cleanup.

`createMutedSink()` exercises the same lifecycle with synthetic confirmations. For controlled playback use `{ auto: false, onReady }` and send driver transitions by ID through `transition`. The trace contains playback IDs and transitions only. The headless runs verify software behavior. Actual device routing, stop latency, silence after disconnect and audible playback need separate hardware checks.

## Observed traces

Run `npm run test:area -- src/audio` to reproduce. The injected driver and muted runs finished with zero live handles, driver listeners and signal listeners.

| Case | Ordered events |
| --- | --- |
| Success | A started → dispose → A finished |
| Stop during preparation | A stopped → late handle disposed |
| Abort during playback and repeat Stop | A started → silence → dispose → A stopped |
| Output removed | A started → silence → dispose → A output-lost |
| Replace A, delay A's completion | A started → silence → dispose → A stopped → B started → dispose → B finished |
| Controlled muted failure | A started → A failed |

## Hear one reply and dictate

In a saved scene with autoplay off, use [createReplyVoice](../voices/once.ts). Only Hear reply probes the local Pocket service. Play once approves the committed answer, Pocket and the selected PC output for a single replay. The offer expires after 30 seconds. Replay uses the turn controller with no writer, no persistent new grants and no change to autoplay. Existing revoked grants remain effective. Stop on navigation or change of destination.

Desktop dictation uses [createDictation](dictation.ts) in the host. Supply the visible conversation ID and foreground status, call stop(true) on blur, navigation and shutdown, and forward matching cancellation or release even if the view revision has advanced. Keep the default renderer media denial. Never inject the real driver into a muted or headless host. Explain that enabling the microphone trusts the existing offline whisper.cpp-compatible recognizer on port 8178. Approval applies to the current conversation while focused. Only a held press opens a source. Release closes it before checking readiness and submitting audio. A matching result appends to an unchanged editable draft. The dictation controller has no Send action.

| Surface | Listen | Dictate |
| --- | --- | --- |
| Linux x64 | Local Pocket through the selected system output | Default ALSA input through /usr/bin/arecord, 16 kHz mono, up to 30 seconds in memory |
| Direct phone or test browser | Explicit playback on the phone, independent phone grant | Separate microphone grant, foreground hold, browser permission and PC-local recognition |
| Missing input support, absent recognizer, or interrupted hold | Reading and playback remain independent | Keep the draft and type. Check voice settings for setup. |
| Relay | Disabled | Disabled |

The automated checks use muted sinks, fake subprocess streams, synthetic microphone tracks and disposable recognizer responses. Physical speaker routing, microphone support and capture latency, recognizer quality and Android permission behavior still require owner-approved hardware checks.
