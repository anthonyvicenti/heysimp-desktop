# HeySimp desktop

Download the [Windows x64 preview](https://heysimp.ai/download) and open
`HeySimp.exe`. The portable preview is unsigned. Nova greets you with two choices.

- **Local Only** works without a HeySimp account. If Ollama is running with
  a chat model installed, choose **Use Ollama** to start talking immediately.
  To use your own agent, choose **Copy setup message** and paste it into an
  agent on this PC that can run PowerShell, read and write files, and keep
  listening for new messages. Leave that agent running. It may use its own
  cloud service. Pick Nova, Luna, Sage or Riley in Settings. These are four
  looks and personalities for the included Alya 2D model.
- **Connect to HeySimp** uses the same account as the phone and web app.
  Choose one of your saved characters and use HeySimp chat and voices in
  the overlay. The tray has the character, voice, call and sign-out controls.

Both modes use on-device English Whisper for conversation. The Windows
download includes the model. Mic input starts when you ask to speak.
In Local Only, **Settings → Switch modes** disconnects the agent. Copying
again also replaces its pairing. In connected mode, sign out to choose again.
Open **Modules** from local Settings or the connected tray. The library opens
in a separate window with its own profile.

## Skydive companion on Windows (experimental)

1. In **Settings → Look & Models**, select a Pro2D model and choose **Use this look**.
   Turn on **Skydive companion**. HeySimp uses the current avatar and gives up
   **Ctrl+Shift+Space** so ChatGPT can use it.
2. Open [Skydive in the ChatGPT desktop app](https://learn.chatgpt.com/docs/features/skydive).
   Try typing first. When HeySimp detects the toolbar, the avatar shrinks and
   follows it without taking focus or intercepting clicks. The tray shows the
   detection status. Closing or minimizing the toolbar restores the previous
   overlay position and visibility. HeySimp stops voice talk, call listening and
   screen watching while following. Restart them yourself if needed afterward.
3. Optionally choose a working voice under **Voice**, turn on **Voice replies**,
   then enable **Speak replies** in **Look & Models**. Try asking for a short
   answer. If the voice is silent, choose **Copy instruction** and paste it into
   Skydive's **Custom instructions**. This asks for a single on-screen note
   starting with `HeySimp says:`. The avatar omits the prefix when speaking.

The Windows helper uses window metadata and Windows UI Automation. It looks
for assistant-labelled static text or a marked note on a recognized Skydive
surface. Window titles and accessibility labels can change. Drawings and
inaccessible text may be missed. As a fallback, copy the answer and choose
**Read copied reply** in the HeySimp tray. That action reads the current
clipboard text once, even if the toolbar wasn't detected.

Speech uses up to 600 characters per reply. The selected voice provider receives
the text, so choose Pocket TTS or a Windows system voice to keep synthesis
local. HeySimp doesn't take screenshots for this feature, submit these replies
to a chat model, or add them to chat history. **Ctrl+Shift+M** mutes speech.
Turning off **Skydive companion** stops the helper and clears **Speak replies**.

## Character studio

In Local Only, open **Character studio** during setup or from Settings.
When connected, open it from the gear, right-click menu or tray.

- Select **New**, type a name and tap a trait. You can save with just those
  two choices. **Undo new** brings your previous draft back.
- **Advanced** lets you set reply length, follow-up questions, initiative
  and spoilers. Add a speaking style, background, scenario, opening lines
  and example dialogue. Check the combined text under **Character prompt**.
  Local Only allows 24,000 characters and an account allows 8,000.
- **AI Assist** sends the draft and selected options to your selected chat
  provider for a suggested rewrite. Provider charges may apply. The app
  leaves chat history out of the request. Choose **Use suggestion** or
  **Keep mine**. You can still edit the result before saving.
- **Import card** opens SillyTavern-style PNG or JSON cards (V1–V3),
  CHARX archives with a root `card.json`, Pygmalion JSON or plain text.
  Try [Juno, a late-night bookseller](examples/juno.json). The app reads
  the file locally. Review warnings for shortened text and omitted fields.
  Only `{{char}}` and `{{user}}` become names in the preview. Portraits,
  scripts, lorebooks and system overrides stay out of the character.
- **Export V2** saves the draft to a JSON file you can share. Traits,
  switches and speaking style become prose in the exported card.

Local Only replaces your active character on save, so export a copy first
if you want to keep both. The selected greeting opens your local chat.
On an account it guides the character's opening line. Imported and new
characters default to a new copy with the selected avatar and voice.
Existing custom characters can also be updated. Presets always make a copy.
The final personality syncs with your account. The individual buttons and
alternate greetings are kept on this PC when encrypted storage is available.

## Choose chat and voice separately

Select **Other AI & voice** during local setup or **AI & voice** from
Settings. When signed in, use the gear on the character, right-click her, or
open the tray menu. Both services start on HeySimp for a new signed-in
account. You can keep either one while changing the other.

| Choice | Setup |
|---|---|
| Ollama | Start the local server, then select an installed chat model. The default address is `http://127.0.0.1:11434`. **Use Ollama** picks the last selected model if present or the first available one. |
| OpenAI-compatible API | Enter the base URL, chat model ID and optional key. The app appends `/chat/completions`. |
| System voice | Automatic prefers Microsoft Zira, then another installed female voice, then the Windows default. Select a voice and use **Preview voice** to hear it. |
| OpenAI-compatible TTS | Enter the base URL, speech model ID, voice ID and optional key. The app appends `/audio/speech`. **Use local Kokoro defaults** fills in `http://127.0.0.1:8880/v1`, `kokoro` and `af_heart`. Start a compatible server separately. |

Choose **Save changes**. Use HTTPS for remote providers. Plain HTTP is
available on loopback. Ollama discovery only contacts this computer. Check
your server's own settings if you need offline inference. Provider failures
do not switch services automatically.

**My AI agent** lets an agent write the character's replies. The optional
**Advanced · PC work sessions** section is for tasks on a linked computer.
It can install a background service and register tools. Skip it for modules.

## Use an AI in a module

When updating on Windows, close Modules, choose **Quit** in HeySimp’s tray
menu, then open the new executable. Either window can otherwise keep an
older copy running.

1. Open **Modules**. For an older Battlegrounds installation, choose
   **Review Battlegrounds update** and review the bundled 1.3.0 edition.
   Its built-in reader can read a board without an Ollama model.
2. Select **Start** on a module (or **Try a replay** for an offline scripted
   demo) and pick how you want advice:
   - **Use your AI subscription (default):** Select **Codex**, **Claude Code**,
     or **Antigravity**. HeySimp copies a one-time setup prompt into your
     clipboard. Paste it into your own open chat session on this PC and approve
     the local helper if asked. Compare the pairing code in your chat with
     HeySimp and select **Codes match**. HeySimp never logs into your account or
     spawns your coding CLI in the background.
   - **Bring your own API key (BYOK):** Select **Use an API key**, choose a
     preset (OpenAI, Google Gemini, OpenRouter, or a custom OpenAI-compatible
     endpoint), enter your model ID and key, and continue. Keys stay in memory
     for the session and are never written to disk.
   - **Stay offline:** Select **Use this PC** to use the built-in reader and/or
     a local Ollama model with zero network requests.
3. Select your game or app window. If the module declares a target app (such as
   Hearthstone) and its window is open, HeySimp detects it automatically and
   offers **Watch Hearthstone** (or **Select Hearthstone window** if it is not
   open yet). You can also choose **Analyze a screenshot** for a single board.
4. Review **Data details** and select **Start watching** (or **Analyze
   screenshot**). Images stay on this PC; only approved observations, module
   context, questions and your goal go to your chosen AI. No HeySimp credits
   are used for module advice. Choose **Quiet** for questions only.
5. Choose **Ask about this** for advice and **Stop** to end sharing. Revoking
   access, losing the window or connection, or closing the activity also ends
   access.

### What leaves the app

The selected chat service receives messages and character context. The
selected voice service receives spoken text, including a sample if you
preview a custom voice. Providers can bill your own account. Signed-in
conversations still sync with HeySimp. Account memory, PC routing and
screen and call tools retain their existing settings. Local Only keeps a
short chat context in memory for direct model requests and clears it on
character, mode or chat provider changes.

Each signed-in account and Local Only have independent settings. On systems
with a keychain, Electron encrypts the provider profile in
`providers/<profile>/providers.sealed`. Otherwise settings last for the
session. The UI only receives the presence of a stored key. Changing an
endpoint requires replacing or removing the old key.

## What it runs

- The windows (welcome, overlay and sign-in) draw and ask over IPC. They
  have no network, no Node and no token.
- The main process (`src/main/`) holds the sign-in, talks to the chat Worker and
  the hub, records and recognises speech, and decides what she does.
- The phone's code comes in through `shared/index.ts` and the re-export files
  beside it (`shared/voiceOut.ts`, `shared/context.ts`, `shared/prompts.ts`).
  esbuild bundles it into `dist/src/main/main.js`. Nothing is copied.
- Her character stage is built from `engine/avatar/stage.ts` directly by
  `scripts/build-stage.mjs` into `app/stage/`.

See also: [`../engine/core/README.md`](../engine/core/README.md) (the shared
platform-free core) and [`../companion/README.md`](../companion/README.md) (the
embedded module host).

## Run it

From the repository root, run `npm run setup` once (or install `engine/`,
`companion/`, and `desktop/`), then:

```sh
cd companion && npm run build   # embedded module host
cd ../desktop
npm start                       # build:stage, then build, then Electron
npm run start:no-sandbox        # the same, with Electron's sandbox switched off
```

## Test and check

There is no test sign-in and no headless mode: `npm start` puts her on the
screen of whoever is at this computer. An agent working alone runs the automated
checks below and launches Electron only with the user's go-ahead.

| Command | What it does |
|---|---|
| `npm run typecheck` | Three `tsc --noEmit` passes: `tsconfig.json` (`src/lib`, `src/preload`, `test`), `tsconfig.main.json` (`src/main` and `shared`), `tsconfig.renderer.json` (`src/renderer`). Writes nothing. |
| `npm run build` | Typecheck, then `scripts/build.mjs` (esbuild) into `dist/`. |
| `npm test` | Builds (`pretest`), then runs `dist/test/*.test.js` with `node --test`. |
| `node scripts/check-welcome.mjs` | Checks the first-run UI with a simulated agent, microphone and avatar stage using the companion package's jsdom. |
| `node scripts/check-providers.mjs` | Checks provider settings, model discovery, key changes and voice preview with simulated services. |
| `node scripts/check-studio.mjs` | Checks character editing, import, export, AI review and saves using mock services. |
| `npm run package` | `scripts/package.mjs`: installers into `release/<version>/`. See "Packaging". |

The tests are in `test/`: window placement and click-through (`window`),
addressing (`addressing`), voice prints (`voices`), the call app's sound
(`callAppSound`), the send card (`pcSendView`), the tray (`tray`), the
recogniser (`hearing`), and under `test/mind/`: providers, the screen watch and
the call.

## Sign-in and settings

Sign-in uses the same HeySimp account as the phone and the website
(Supabase). Two ways:

- **Google.** Opens your browser. Google comes back to
  `http://127.0.0.1:47613/auth/callback` (or 47614, 47615). Those three
  addresses must be on Supabase's redirect list. The PKCE verifier stays in
  this process.
- **Email and password.**

The session is kept in `account.json` in the app data folder, sealed with
Electron's `safeStorage`. Without a system keychain (on Linux, the `basic_text`
backend) it is kept in memory only, and you sign in again after a restart.
Signing out affects this computer only; the phone stays signed in.

The public addresses come from [`engine/endpoints.json`](../engine/endpoints.json)
(`src/main/config.ts`). Each can be overridden for a test setup with
`HEYSIMP_WORKER_URL`, `HEYSIMP_HUB_URL`, `HEYSIMP_SUPABASE_URL`,
`HEYSIMP_SUPABASE_KEY` and `HEYSIMP_WEB_URL`. The model downloads take
`HEYSIMP_MODEL_URL` and `HEYSIMP_SPEAKER_URL`.

## Layout

| Path | What it holds |
|---|---|
| `src/main/main.ts` | Entry point. Windows, tray, shortcuts, the IPC the windows may use, and the lockdown (no web requests from windows, the `app://` pages). |
| `src/main/account.ts` | Sign-in (Google through the browser, or email) and the sealed session. |
| `src/main/companion.ts` | Her in the conversation: the shared chat, the PC router, the hub, news from their computer, looking at the screen, and her lines (text and voice). |
| `src/main/talk.ts` | Live talk: the shared call runner, with this computer's ears and addressing. |
| `src/main/addressing.ts` | On a call, which lines are for her: her name, a follow-up, or the shortcut. |
| `src/main/hearing.ts` | Speech: the model download and check, and the channels to the recogniser thread. |
| `src/main/hearingWorker.ts` | The recogniser's own thread: sherpa-onnx, the speech model and the voice-print model. |
| `src/main/voices.ts` | Telling the voices on a call apart; saved voice prints, sealed. |
| `src/main/appSound.ts` | Linux: records the speakers' monitor with `pw-record` or `parec`. |
| `src/main/callAppSound.ts` | Windows: records only the call app's sound (per-app loopback). |
| `src/main/tray.ts` | The tray menu, built from one state object and rebuilt only when that state changes. |
| `src/main/pcSendView.ts` | Turns a send from the shared code into what the window draws. |
| `src/main/config.ts` | The public addresses (see "Sign-in and settings"). |
| `src/main/mind/mind.ts` | Her mind: connects the senses, the timeline, attention, voice-out, her face and the providers. |
| `src/main/mind/timeline.ts` | Everything she perceives: the last two hours, at most 1000 moments. |
| `src/main/mind/attention.ts` | The loop that decides: ANSWER, NUDGE, COMMENT or NONE. |
| `src/main/mind/callSense.ts` | Listen-in: finished lines become moments. |
| `src/main/mind/callNotes.ts` | The call kept: transcript, running summary, notes and a short memory. |
| `src/main/mind/screenSense.ts` | Watching the screen, when asked. |
| `src/main/mind/providers.ts` | Where each task runs: their own AI, or HeySimp. |
| `src/main/mind/localTools.ts` | One-off runs of the user's own explicitly configured local command (e.g. Ollama). |
| `src/main/mind/cues.ts`, `face.ts` | Free cues from the words (a question, a laugh, bad news) and her passing face. |
| `src/lib/` | Rules with no Electron in them: `geometry.ts` (placement, click-through rectangles) and `appPages.ts` (the `app://` pages and their policies). |
| `src/preload/` | What each window may ask of the main process: `overlay.ts`, `signin.ts`. |
| `src/renderer/` | The pages' scripts: `overlay.ts`, `signin.ts`, `stageBridge.ts` (inside her frame), `stageLink.ts` (how the overlay and her frame find each other whichever starts first, and what passes between them), `mic-worklet.ts` (16 kHz chunks). The overlay decides which character she is with the phone's own `engine/lib/stageFace.ts`. |
| `shared/` | Re-exports of `engine/core` and `engine/lib`, bundled into the main process. |
| `app/` | The pages and their styles. `app/stage/` is copied in by `build-stage.mjs`. |
| `scripts/` | `build.mjs`, `build-stage.mjs`, `package.mjs`. |

## How a local message flows

`src/main/welcome.ts` starts a pairing when you copy the setup message.
`src/main/localAgent.ts` writes a setup request, then one chat request at a time.
The agent reads `request.json` and writes `reply.json` with the matching ID.
The desktop removes completed exchanges. Reopening the app requests a new
handshake in the saved folder. If the agent stopped listening, copy setup again.
The agent receives text, including the transcript when you use the mic.

## How a connected message flows

**Typed.** Typing to her (the dock, a click on her, or Ctrl+Shift+Space) sends
the line to `Companion.say`. The shared `TextChat` sends it to the chat
Worker with her context: a note about their computer, and whatever she is
following. The PC router (`PcSends.route`) decides in parallel whether the
message is work for their computer. If it is, a card shows what is being sent,
with a moment to undo. Her reply comes back as a caption. Her voice is a speech
request, made only when voice is on.

If the message asks her to look or to watch, the screen is taken or the watch
starts before the reply is written.

**Live talk.** Ctrl+Shift+V, the tray or the dock starts `LiveTalk`. It
prepares Whisper, checks
the day's spending, and starts the shared `CallRunner`. The overlay asks for
the microphone (the only media permission it is given, apart from a screen
capture with sound while listening in), resamples it to 16 kHz in
`mic-worklet.ts`, and sends 0.1 s chunks (`desk:audio`). The main process gives
them to `WhisperTalk`. The recogniser sends back partial and final lines, and the
runner takes the turns. Her sentences are played by the character frame
(`play`), and the frame reports each clip's start and end back (`desk:playback`).
While she talks, the microphone also hears her, so her words are told apart
from theirs.

**Listen-in.** Ctrl+Shift+L, the tray or the dock's ear button starts listening (`Mind.startListening`).
The call is "them", heard from the computer's sound. Their side is "you",
heard from the microphone, which live talk shares.

While Listen-in is on, Live Talk stays ready for her name even if you spend
hours just listening. Turning Listen-in off resumes the remaining part of
Live Talk's 30-minute limit and starts a fresh wait for speech. You can
still end Live Talk yourself, and the daily spending cap still applies.

- Linux: `pw-record` or `parec`, from `appSound.ts`. Chromium cannot see the
  speakers' monitor, so the main process records it.
- Windows: the call app's own sound (Discord, Teams, Zoom and others), by
  per-app loopback. With no call app running, all sound except HeySimp's own.
- Other systems: the overlay asks for a screen capture with its sound
  (`startAppSound`). The main process approves it only while listening.
- If no call sound comes within 90 seconds while they talk, the app says so.

Each finished line goes to the timeline and to attention. A line that may be
for her starts a check. Her spoken words go through the voice-out queue to her
speakers, not into the call.

The app hears the other people as a single audio mix. In the hearing worker,
`callLines.ts` checks for short pauses and compares the voices on either side
of a word break. It splits continuous speech into lines of at most six seconds,
even while the speaker model is loading. Each line with at least a second of
speech gets its own voice print once the model is ready. Short replies can
stay unlabelled, and voices that overlap can still be mixed up.

Lines that sound alike become "Voice 1", "Voice 2" and so on. The listening
badge on the overlay lists them, and naming one keeps its print sealed on this
computer.

Notes (`callNotes.ts`) keep the call. The transcript is saved every minute once
the call is at least two minutes and 600 characters. A running summary is
folded in every 6,000 characters. When the call ends, the notes are written to
`Documents/HeySimp Notes/` (if notes are on), and a short memory of the call
goes into her account through `core.store.addEpisode`. Quitting mid-call waits
up to 12 seconds to save it.

Each call keeps its own notes. Summing a call up can take minutes (their own
AI is tried first, with four minutes to answer), and another call can start
meanwhile: what comes back late goes to the call it was written for, never
into the next one. The memory goes to the account and character the call
started with, and is not written if that account has signed out since. The
notes file is written either way.

**Watching the screen.** "Watch me play …" or "keep an eye on my screen" starts
`ScreenSense`. Every 10 seconds the main process takes a 32×18 grey copy of the
screen the pointer is on, and compares it with the last one looked at. A look is
made when the screen changed (mean difference of 6 or more), or after three
minutes. Looks come at most every 30 seconds and 60 an hour. Only then is the
1280-pixel JPEG made, and it goes to the chosen tool. Each description is a
moment for attention, which comments at most once a minute while watching.

Watching stops after an hour, on a first look that fails, after two failed
looks, from the 👁 badge, when asked, or on sign-out.

**One look.** The 👀 button, Ctrl+Shift+K, or "look at my screen" calls
`Companion.lookNow` (or `look`). The main process takes one picture of the
screen the pointer is on, at most 1600 pixels, as a JPEG at quality 72. It is
described, and she says what she sees. The picture is not kept after the look.
A look by one of their own tools writes it to a temporary folder for the run,
which is deleted afterwards (`localTools.ts`).

**What she says unasked.** Everything she says unasked goes through `VoiceOut`
(`engine/core/mind/voiceOut.ts`). The order is: an answer to them, then news
from their computer, then a nudge, then a comment. It waits while she is
speaking and while they talk. Nudges are at least 30 seconds apart. Comments
come at most every three minutes (every minute while watching), and at most six
an hour (forty when watching).

News from their computer (`PcNews`, shared) is said here only when she is
showing, not busy, the computer was used in the last five minutes, or a live
talk is open. Otherwise the phone may say it. Sessions' questions appear as a
card, with choices or a typed answer, or can be hidden.

## Her mind

Every model call names a task. `providers.ts` decides where it runs.

| Task | Default | Where it runs |
|---|---|---|
| Looking at your screen (`vision`) | Automatic | Their own AI first. HeySimp only for a one-off look, never while watching (unless it is chosen). |
| Deciding when to speak up (`attention`) | HeySimp | The server. Automatic tries their own AI first, which takes several seconds. |
| Call notes and memories (`notes`) | Automatic | Their own AI first, then HeySimp. Nothing waits on it. |

Automatic tries your own configured local command first, then HeySimp. A tool
that fails is rested for 10 minutes. The tray's **Screen and call AI** menu
sets each task (Automatic, Your own command, or HeySimp).

HeySimp does not auto-spawn Codex, Claude Code, or Antigravity CLIs in the
background against consumer subscriptions. Runs on this computer are one-off
invocations of your own explicitly configured local command (with a timeout of
90 seconds, or four minutes for notes), using a temporary folder and passing
the prompt on stdin.

Your own command is set in the settings file: **Screen and call AI → Set your
own command…** opens `settings.json`, with `"ai": { "custom": "ollama run llava {image}" }`.
`{image}` is replaced by the picture's path. Without it, the prompt names the
file. The file is read again when it changes. Runs set `HEYSIMP_HEADLESS=1`.

## Keys and tray

Click the name above the character to switch. The menu shows your characters
and the available starters. Picking one saves it to the same profile the
phone uses and opens its conversation. End live talk or listen-in first.
Switching stops an active screen watch. The overlay draws the saved avatar
and offers **Retry** if the model cannot load.

Right-click the character or click the frame icon in the hover controls to
open **Appearance**. Choose **Full body**, **Waist up** or **Head only**,
then choose a size from **50%** to **150%**. The two choices are independent
and saved on this computer. On a shorter display the window fits the available
height and returns to the chosen size when there is room.

Shortcuts (`main.ts`; Cmd on macOS):

| Shortcut | Does |
|---|---|
| Ctrl+Shift+Space | Type to her, or put the typing bar away. Reserved for ChatGPT while Skydive companion is enabled. |
| Ctrl+Shift+V | Live talk on or off. |
| Ctrl+Shift+L | Listen in on calls on or off. |
| Ctrl+Shift+K | Look at my screen (one picture, described and said). |
| Ctrl+Shift+J | In live talk: the next thing they say is for her. Otherwise it starts live talk. |
| Ctrl+Shift+M | Her voice on or off. |
| Ctrl+Shift+H | Hide her, or show her again. |

The tray menu (`tray.ts`):

- Show her or Hide her; Type to her; Live talk or End live talk.
- Her voice; Listen in on calls; Write call notes when I stop listening (all
  ticks).
- Open call notes; Look at my screen.
- Appearance (the same framing and size choices as on the character).
- Stop watching my screen (with the tool's name, only while watching).
- Screen and call AI, with a submenu for each task: Automatic, Your own
  command, HeySimp.
- Talk to her, not the call (Ctrl+Shift+J); Forget the N voices I named.
  Greyed out when signed out, and until a voice has been named.
- Characters and settings (opens the website); Sign out or Sign in; Quit.

## Files on this computer

The app data folder is Electron's `userData`, named after `package.json`'s
`name`: `~/.config/heysimp-desktop` on Linux, `%APPDATA%\heysimp-desktop` on
Windows.

| Path | What | Notes |
|---|---|---|
| `local/startup.json` | Mode, character, personality, mute and setup state | Stored on this computer. |
| `local/agent/` | Pairing and current plain-text request and reply | A normal quit keeps the pairing. Switching modes revokes it. |
| `settings.json` | Window position, framing, size, voice, notes, AI choices | Written by the menus and by dragging her. AI choices are also read again when edited by hand. |
| `account.json` | The sign-in session | Sealed by `safeStorage`. Memory only with no keychain. |
| `voices.sealed` | Saved voice prints | Sealed. Not written with no keychain. Deleted when none are saved. |
| `models/` | The speech model and the voice-print model | Downloaded once, on first use. Each file is checked against its SHA-256. |
| `logs/main.log` | What failed, and where | Rotated to `main.log.old` past 1 MB. Only failures and states, not speech or typing. |
| `Documents/HeySimp Notes/` | Call transcripts and notes | Plain Markdown. Only with notes on. |
| Crash dumps (Crashpad) | Native crashes | Stay on this computer; nothing is uploaded. |

Call notes still use `sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06`. The four
files total about 71 MB and come from heysimp.ai (on systems other than Windows,
the k2-fsa release is the fallback). The voice-print model (`titanet-small`) is
one 40 MB file, from heysimp.ai. The Kroko model is CC-BY-SA 4.0 (Banafo).

## Light voices

**Settings → Voice** also lists two light local voices beside Pocket TTS. They
use only the processor and start speaking sooner, but cannot copy a voice clip.
Each model is downloaded and SHA-256-verified the first time one of its voices
is picked or previewed. Until then the closest Pocket TTS voice speaks.

| Voice | Download | From |
| --- | --- | --- |
| Phonon | 65 MB | [Phonon 31M](https://huggingface.co/gradium/phonon-31m-en) by Gradium, Apache 2.0 |
| Pocket 18M (five voices) | 116 MB | [Pocket TTS 18M](https://huggingface.co/kyutai/pocket-tts-without-voice-cloning) by Kyutai, CC BY 4.0 |

Both run in Gradium's [`phonon-tts`](https://www.npmjs.com/package/phonon-tts)
WebAssembly engine, in a thread of its own (`src/main/lightVoiceWorker.ts`).

## Packaging

Install dependencies in `engine/`, `companion/`, and `desktop/` first. From
`desktop/`, run:

```sh
npm run package
```

To bundle offline Whisper speech files into a Windows installer, pass
`--speech-assets=/absolute/path/to/speech` matching the SHA-256 values in
[windows-speech.json](scripts/windows-speech.json). When omitted, the Windows
build downloads and SHA-256-verifies Whisper tiny.en automatically on first
microphone use.

`npm run package` runs `scripts/package.mjs`. It takes `--linux`, `--win`,
`--mac` and `--nsis` (which implies `--win`). With none, it builds this system's
targets. Output goes to `release/<version>/`. The `build` block in `package.json`
sets the targets:

- **Linux:** an AppImage and a `.deb`, x64.
- **Windows:** an NSIS installer (one click, per user) on Windows or with
  `--nsis`. Elsewhere, a portable `.exe`. No installer is built without Wine.
- **macOS:** a universal `.dmg`, on a Mac only. The app has no Dock icon
  (`LSUIElement`), and hardened runtime is on.

The package holds `package.json`, `app/**`, the main process, the recogniser
thread, the preloads and the renderer scripts. Speech is a native module, one
per system. `sherpa-onnx-node` has one package for each system. The other
systems' packages are fetched from npm into `.native/`, and each installer
gets only its own. The repo has no signing or notarisation settings.

Connected mode uses the public service addresses from the shared app.

## Platforms and limits

- **Linux, X11** is what the code is written for. The window is a toolbar-type
  window, and the pointer is polled every 60 ms to switch between catching and
  ignoring clicks (Linux does not forward moves to a click-through window).
- **Windows and macOS** get pointer moves through the click-through window
  (`forward: true`). Their window code paths are in the code, but they have not
  been run here.
- **Wayland** is not checked.
- **Speech** needs the model downloaded once, so the first live talk or
  listen-in needs a connection. Listen-in on Linux needs PipeWire (`pw-record`)
  or PulseAudio (`parec`). Per-app capture on Windows needs Windows 10 2004 or
  later, per its code comment.
- **The recogniser** keeps at most four seconds of sound waiting. If it falls
  behind, the oldest sound goes unheard, and the log says so.
- **The thread** is ended five minutes after live talk and listen-in are both
  off, and on quit. The next use prepares it again.
- **Speech is recognised here.** No sound is written to disk. Words are: the
  transcript and the notes, when notes are on. What leaves the computer is
  text (live talk turns, and lines sent for checks, notes and memories) and,
  for a look, one picture, sent to the tool or server chosen.
- **Shared code stays platform-free.** `engine/core/` must stay free of React
  Native, Electron and Node imports (see `AGENTS.md`). This app bundles it and the
  parts of `engine/lib/` it uses unchanged, so a change there changes the desktop too.
