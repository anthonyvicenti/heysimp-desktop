# Desktop boundary

From the bundled main entry call `startDesktop(electron, { distDir: __dirname, open })`. Install `installBridge({ contextBridge, ipcRenderer })` from `preload.ts` in the isolated preload. The renderer uses `window.companion.subscribe(listener)` and `window.companion.dispatch(action)`. Dispose each subscription on unmount. Include a local-only content security policy in the host HTML. The production profile is under the OS app data directory in `heysimp-open-companion/profile`.

Use `createHeadlessDesktop({ profileDir, open, now })` with a dedicated temporary subdirectory and no Electron imports at runtime. It returns the same bridge plus `view()`, `setVisible(visible)` and `close()`. Inject only a muted sink in this mode.

Both entries call `open` synchronously. Use `profileDir` for storage, publish the first view at `startingRevision`, then return dispatch, optional visibility and close handlers. Failures thrown while opening surface an unavailable view and only Retry can open it again. Release partially acquired resources before throwing. The host validates current choices, revisions and permissions. Actions run independently so Stop can cancel pending work.

On close, reject further updates, signal hidden and ask the host to cancel activities, dispose drivers and drain its store. The shell waits up to 1500 ms before returning a timeout. Keep pending work durable throughout and reconcile it on the next launch. The host should put Stop in a persistent, keyboard-accessible control while any activity runs.

Automated checks cover headless lifecycle, simulated IPC and callback behavior. F1 verified SQLite in Electron's Node mode. Window display, platform lifecycle, permissions and hardware playback still require separate physical checks.
