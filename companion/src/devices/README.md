# Installed resources

No launch probe, background refresh, download, login, capture or automatic model startup is required. Use the built-in sample and text-only choice without these services.

## Check this PC

Only check services the person has chosen and trusts to process data offline. A loopback port only identifies the first connection. Verify the actual services and their configuration separately before making offline claims. The inventory checks their advertised interfaces, without submitting a message or synthesizing speech.

| Service | Fixed address | Evidence |
| --- | --- | --- |
| [Ollama](https://docs.ollama.com/api/tags) | `127.0.0.1:11434` | GET `/api/tags` must list a positive-size GGUF model without cloud tags or remote metadata. The selected model handles POST `/api/chat`. |
| [Pocket TTS](https://github.com/kyutai-labs/pocket-tts/blob/main/pocket_tts/main.py) | `127.0.0.1:8000` | GET `/openapi.json` must identify the Kyutai Pocket TTS API with POST `/tts`. Use the default voice preloaded when the server starts. |

Use `createInventory({ ollama, pocket, profileDir })` with one `createDeviceTransport` per provider. For an externally managed service, explain “Checks the list of models on this PC. Only continue if you trust your Ollama service to work offline.” Only set `trustedOffline` on a deliberate check after this disclosure or an independent runtime verification. A false value clears the relevant check without a request.

* `checkText({ trustedOffline, signal })` asks only Ollama for its list. It leaves voice readiness and its expiry unchanged. A separate `check({ trustedOffline, signal })` checks both services from advanced setup. Both accept `retry: true` to refresh. Concurrent calls share a probe per endpoint. Each probe times out after four seconds and results expire after 30 seconds. Reading does no I/O.
* `textReadiness(result, savedWriterId)` returns a state, a short reason and the next step. Show one offered model (`one`), give a choice (`several`), or keep the exact previous selection (`selected`). A missing selection (`stale`) requires review. Use `next` for guidance when unverified, offline, empty or incompatible. A refused connection means that no service answered. It says nothing about whether Ollama is installed.
* Inspect `result.writers` in the host. Check the offered model, destination ID, storage size and advertised digest, when available, against a fresh result before the first dispatch. These are service declarations. Discovery cannot verify chat quality, model contents or the external service's privacy practices. A digest is a change indicator here. Only last-seen model names persist for display. Check again before use after restart. Never silently replace a saved choice.

## Import prepared files

Select a JSON manifest and confirm its storage estimate. Place the files beside that manifest under the fixed names below. Use only resources you have permission to use and a trusted manifest. The checksum verifies the bytes against the manifest, without authenticating its publisher.

| Manifest field | Value |
| --- | --- |
| `format` | `heysimp.assets` |
| `version` | `1` |
| `assets` | Array with one or both of the following entries, one per kind |
| Each entry | `kind`, short `name`, exact integer `bytes`, lowercase hexadecimal `sha256` |
| `ollama` | `model.gguf` containing a [GGUF v3](https://github.com/ggml-org/ggml/blob/master/docs/gguf.md) model |
| `pocket` | `voice.safetensors` containing a [Safetensors](https://github.com/safetensors/safetensors) voice state with a header smaller than 1 MiB |

`previewAssets` checks the data containers and available storage. Its install operation streams each file, checks the complete size and SHA-256, then atomically updates the active inventory in `profile/assets/assets-v1.json`. Disk space is needed for a full new copy. A failed operation keeps the previous inventory. Older or interrupted copies may remain on disk. Restart reads check file sizes without rehashing large weights.

The files are staged at `profile/assets/<sha256>-model.gguf` or `profile/assets/<sha256>-voice.safetensors` inside the OS app data directory for `heysimp-open-companion`. Use the local GGUF file when preparing the model in Ollama. Supply the voice state file as Pocket TTS's default voice when starting its already installed server. Then check the running services and select the installed model or voice. Staging neither registers nor starts a server. Backend architecture support, sufficient memory, actual generation and quality need separate verification.

## Playback

Call `installAudioOutput(ipcRenderer)` only in the isolated preload and permit `media-src blob:` in the host HTML. The desktop driver targets the current system output after deliberate selection. P3 starts and stops the driver. A reported device change interrupts playback. No audio is exposed to page JavaScript through the bridge. Call the driver's `dispose()` at shutdown. Automated tests use synthetic HTTP, container headers and audio events only.
