# HeySimp Desktop

An open-source AI companion overlay for your desktop — featuring on-device speech recognition, interactive 2D (Pro2D) and 3D (VRM) avatars, full **Local Mode** with zero account required, and a **Module** ecosystem for games, workflows, and everyday activities (**Data only** `.heymod` packs that contain zero executable code, plus opt-in **Runs local code** sidecar connectors with explicit user trust confirmation).

> **100% Local Mode out of the box.** Run completely privately with [Ollama](https://ollama.com/), OpenAI/OpenRouter/custom OpenAI-compatible APIs (BYOK), or local coding agents (Claude Code, Codex) — or optionally sign in to a HeySimp account to sync characters, memory, and PC hub sessions with the mobile & web apps.

## Highlights

- **Transparent Desktop Overlay** — Lives unobtrusively at the edge of your screen with smart click-through geometry, draggable framing, captions, and tray controls.
- **2D & 3D Avatar Stage** — Built-in WebGL renderer powered by Three.js, `@pixiv/three-vrm`, and the Pro2D layered rig engine. Import any `.vrm` or `.pro2d` model locally via Model Manager, with real-time lip sync, eye gaze, touch reactions, and emotion cues.
- **On-Device Speech Recognition** — Uses `sherpa-onnx` + Whisper (`tiny.en`) locally on your PC. Audio never leaves your machine for transcription; models are verified by SHA-256 before loading.
- **Character Studio** — Create, edit, import, and export character cards (PNG/JSON), customize persona sheets and voices, and switch between built-in local presets (Nova, Luna, Sage, Riley) or custom characters.
- **Sandboxed Module System (`companion/`)** — Drop in `.heymod` activity packs (or build your own with `@heysimp/module-sdk`) that watch structured state, run deterministic triggers, and connect to local tools or games via hybrid connectors.
- **Bring Your Own Brain (or Account)** — Works with Ollama, any OpenAI-compatible endpoint (API keys encrypted via Electron `safeStorage` / OS keychain), local CLI agents, or one-click HeySimp account sign-in.

## Module Ecosystem

HeySimp Desktop embeds the Open Companion module runtime. Build, share, or install community modules using the companion ecosystem repositories:

| Repository | Purpose |
|---|---|
| [`heysimp-module-sdk`](https://github.com/anthonyvicenti/heysimp-module-sdk) | TypeScript SDK, schema validator, replay engine, and CLI (`heysimp-module`) for authoring `.heymod` packs |
| [`heysimp-module-template`](https://github.com/anthonyvicenti/heysimp-module-template) | GitHub template repository with CI and tests to start a new module in 2 minutes |
| [`heysimp-battlegrounds`](https://github.com/anthonyvicenti/heysimp-battlegrounds) | Reference hybrid module with a real-time Hearthstone Battlegrounds log connector |
| [`heysimp-cooking`](https://github.com/anthonyvicenti/heysimp-cooking) | Reference visual/step-by-step coaching module |

## Security & Privacy Architecture

Security boundaries are enforced in code and verified in automated tests:

- **Zero-network renderer windows:** All UI windows (`overlay`, `welcome`, `models`, `studio`, `providers`, `signin`, `stage`) run under strict Content Security Policies with no Node access, no tokens, and no direct network privileges.
- **OS keychain credential storage:** API keys (BYOK), account sessions, and voice prints are sealed with Electron `safeStorage` (Windows DPAPI / macOS Keychain / Linux Secret Service) and never exposed back to renderer pages.
- **Fail-closed module integrity:** Installed `.heymod` archives and sidecar connectors are SHA-256 checked on load; modified binaries refuse to run.
- **Executable connector trust gate & env scrubbing:** Executable sidecar connectors require explicit user approval in the Review screen before launching, and child connector processes run through `safeConnectorEnv` so API keys, tokens, and cloud credentials from your shell are stripped automatically.

See [SECURITY.md](SECURITY.md) for the full threat model and vulnerability disclosure policy.

## Quick Start

### Prerequisites

- **Node.js 24** recommended (`companion/` targets Node 24's built-in `node:sqlite` and `--test-isolation=none`; Node 22.12+ also works for `engine/` and `desktop/`).
- **npm 10+**

### Install, Build & Run

```bash
git clone https://github.com/anthonyvicenti/heysimp-desktop.git
cd heysimp-desktop

# 1. Install dependencies in engine/, companion/, and desktop/
npm run setup

# 2. Typecheck and build the avatar stage, module runtime, and Electron app
npm run typecheck
npm run build

# 3. Launch HeySimp Desktop
npm start
```

> **Linux note:** If your environment restricts the Electron SUID sandbox, launch with `npm --prefix desktop run start:no-sandbox`.

### Running Tests

```bash
# Run all test suites (Node 24)
npm test

# Or run each package individually:
npm run test:engine      # Avatar stage, expressions, physics, and Pro2D tests
npm run test:companion   # Module host, sandbox, BYOK, connector, and UI tests
npm run test:desktop     # Overlay, speech, provider, window, studio, and integration tests
```

## Repository Structure

```text
heysimp-desktop/
├── desktop/          # Electron main process, preloads, renderer windows, local speech, packaging
├── companion/        # Embedded module host, .heymod compiler/runtime, hybrid connectors, adviser bridge
├── engine/           # Platform-free core (chat, context plan, characters, voice, session controllers)
│                     # and the 2D Pro2D + 3D VRM Three.js avatar stage renderer
└── tsconfig.base.json
```

Each package (`engine/`, `companion/`, `desktop/`) maintains its own dependencies so platform boundaries stay explicit and auditable.

## Customizing & Self-Hosting

### Custom Built-In Avatar (Build Time)

Open-source builds render the built-in procedural Three.js stand-in avatar by default, and users can import any `.vrm` or `.pro2d` character at runtime in **Model Manager**.

To bake a local Pro2D character folder (`model.json` + `layers/`) into `app/stage/index.html` at build time:

```bash
HEYSIMP_BUILTIN_CHARACTER=/path/to/your-pro2d-character npm run build:stage
```

### Overriding Cloud Endpoints

When using optional connected-account mode, public endpoints come from [`engine/endpoints.json`](engine/endpoints.json). Every endpoint can be overridden via environment variables for local development or self-hosted backends:

- `HEYSIMP_WORKER_URL` — Chat & voice API worker URL
- `HEYSIMP_HUB_URL` — PC agent session hub URL
- `HEYSIMP_SUPABASE_URL` / `HEYSIMP_SUPABASE_KEY` — Auth & synced storage
- `HEYSIMP_WEB_URL` — Web companion URL
- `HEYSIMP_MODEL_URL` / `HEYSIMP_SPEAKER_URL` — Optional speech model mirror overrides

## Packaging Installers

```bash
# Builds for your current OS into desktop/release/current/
npm run package

# Or pass explicit targets:
npm --prefix desktop run package -- --linux
npm --prefix desktop run package -- --win
npm --prefix desktop run package -- --mac
```

For offline-ready Windows builds with Whisper pre-bundled, pass `--speech-assets=/absolute/path/to/whisper-files` matching the SHA-256 manifest in [`desktop/scripts/windows-speech.json`](desktop/scripts/windows-speech.json). Without `--speech-assets`, packaged Windows builds automatically download and SHA-256 verify Whisper `tiny.en` on first microphone use.

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

Source code is licensed under the [MIT License](LICENSE). See [NOTICE](NOTICE) for trademark, brand, character artwork, and third-party model attributions.
