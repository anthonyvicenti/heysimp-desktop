# Local stage

Create `StageView(element, { harbor: portrait })` with the packaged portrait supplied by the host. Import `stage.css` in the renderer. A character with `portrait: 'harbor'` receives that illustration. The host can also supply a resized local PNG via `avatarImage`. Missing handles, other strings, load failures and incompatible artwork show initials. The renderer never resolves a path or remote address.

The host's `avatarLibrary(profileDir, nativeImage)` accepts local PNG and JPEG images up to 8 MiB and 4096 pixels per side. Import requires an explicit file selection. Save the handle returned by `add` with the character. Only `choices()` and the active image returned by `resolve(handle)` cross to the UI. The library stores up to 64 normalized PNGs, each at most 256 pixels per side. The local stage uses the shared playback event and pose formats. Run `node src/avatar/check-stage.mjs` from `companion/` to verify compatibility. The stage does not load model archives or contact account services.

Call `update(view)` for each new revision. Pass the actual playback event on the turn or the view. The event must identify the current scene and generation. A turn event must also match the current turn ID. Supply unique playback IDs. Motion begins on a matching started event. The stage drops late events from replaced or completed clips. Immediately call `stop()` on local Stop while the host also silences output. The chat surface owns the keyboard and touch controls.

Use `setMode('compact' | 'large' | 'hidden')` or dispatch a `stage-mode` event with that detail on the element. Hiding the stage or document releases its artwork and all animation targets. Reduced motion leaves a static status mark. Call `dispose()` on unmount.

For an activity, pass `activityPlayback` from the single selected sink. Its scene ID identifies the active run and its turn ID identifies the snapshot. A muted or inactive run cannot animate. The overlay receives only the derived speaking state, never an audio clip.

Mount `askControl(container, send)` on the stable module panel container, call `update(run, askSpeech)` after each panel draw, and dispose it on unmount. The host's `askDictation` owns microphone approval for that pinned question. Call `stop()` on window blur and quit. A successful hold appends text to the editable question only if the player has kept the draft unchanged. The player still sends it explicitly.

## Static baseline

The host's sample renderer source measured 2,276 bytes. The serialized stage SVG for Iris measured 2,014 UTF-8 bytes including the mouth and accessibility attributes. A Node 24 JSDOM run took 0.6 ms for 10,000 unchanged-character updates following initial display, with a single portrait creation. No speech or animation requests occur at idle.

Run `npm run test:area -- src/ui/stage` for the lifecycle tests. Simulated 360 and 1120 pixel windows exercise the DOM at compact and large sizes. A minute of fake time while hidden yielded zero requested frames and no remaining animation elements. Layout, device playback and actual rendering performance require separate desktop checks.
