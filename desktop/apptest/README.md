# Automatic app tests

```
npm run build
npm run test:app
```

Opens the real app, clicks through its windows, and talks to it through a fake microphone. **The app opens on your screen while this runs** (about five minutes), so leave the mouse alone. HeySimp itself can stay open.

| Tested | How |
| --- | --- |
| Windows (`windows.test.ts`) | Typing, chat history, a stopped model, every Settings tab, a new character across a restart, voice and size buttons |
| Microphone (`microphone.test.ts`) | Recordings in `fixtures/` go in as the microphone. Whisper hears them, a scripted model answers, Pocket TTS speaks, and Whisper checks what was spoken. Also talking over her, her own voice coming back, and a quiet room |

Each test uses a temporary profile, so your characters, chats and settings are not touched. The chat model is a script on this computer, no sound is played out loud, and the app's own services are pointed at an address where nothing answers.

- `npm run test:app -- windows` or `-- microphone` runs one half.
- The microphone tests copy Whisper and Pocket TTS from the installed app, and are skipped if they aren't there. Talking over her is tested in a full Pocket TTS voice, and in the Phonon and Pocket 18M voices once they have been downloaded in the app. `HEYSIMP_TEST_PROFILE=<folder>` uses another profile folder.
- A failed test saves a picture of each window in `results/`, and what she said if it was heard wrong, which Git ignores.
- A test marked `todo` describes something the app doesn't do yet. It is listed but doesn't fail the run.
- On Linux without a screen: `xvfb-run -a npm run test:app`.

To add a recording, save a 16 kHz mono 16-bit WAV in `fixtures/` with a plain 44-byte header, and name it in the test's `microphone` list. Numbers in that list are seconds of quiet. The recordings here were made with Pocket TTS.

The idea of playing recordings into the whole app comes from [AIRI](https://github.com/moeru-ai/airi)'s `testing-audio` package. No code was copied.

This checks what each window does, not mouse clicks that should pass through the overlay to the desktop, native menus, or how the character sounds.
