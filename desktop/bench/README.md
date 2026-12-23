# Automatic model tests

```
npm run bench
```

Tests every local model that is installed, through the app's own Local Mode code, and writes a report you can open on a phone. No window opens and your characters, chats, microphone and screen are not touched. Nothing is sent off the PC.

| Tested | How |
| --- | --- |
| Speed | A five-turn talk with the voice on: time to first words, first sound, model load, memory used |
| Answers | Questions with one right answer, plus the speaking rules in the app's own prompt (short, no markdown) |
| Vision | Six made-up screenshots in `fixtures/`: the Screen Look comment, then details read off the picture |
| Voice | The voice reads five lines and Whisper writes down what it hears |

Options, from `desktop/`:

- `npm run bench -- --models gemma,qwen` tests only the models whose name matches.
- `npm run bench -- --repeats 1` is a quick look (about a minute a model). The default of 3 is steadier.
- `npm run bench -- --download qwen3.5-4b` first downloads a model from the app's list (`id` in `src/lib/hardware.ts`), then tests everything.
- `npm run bench -- --voice phonon` uses another local voice than the character's own. A light voice (`src/main/lightVoices.ts`) is downloaded first if it is missing.
- `npm run bench -- --cpu` keeps the models off the graphics card, like a PC without one.
- `npm run bench -- --while "HeySimp and Hades, 1080p"` labels a run made with something else open, such as the character on screen and a game running. It is only compared with runs under the same label, so use the same words, game, scene and settings each time.
- `npm run bench -- --data <folder>` uses another profile folder.

Each run is saved in `results/`, which Git ignores, and is compared with the last run of the same model with the same number of repeats. A change bigger than normal wobble is printed as `WORSE`.

On Windows the test opts out of power saving first. Windows moves a busy process with no window onto the slow cores, but the app has a window, so without this the voice measures almost twice as slow as it is in the app. Runs from before this change are not compared with newer ones.

Tone is not scored, because no rule can. The report lists every reply so you can read them. Close games and the HeySimp app first, unless you label the run with `--while`: they share the graphics card and change the numbers.

To add a test, add a line to `scenarios.ts`. To add a picture, add an HTML page to `fixtures/` and run `fixtures/render.ps1`.
