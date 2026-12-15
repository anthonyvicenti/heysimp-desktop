# Unsigned offline desktop for Linux x64

This recipe packages the independent Open Companion host. It supports the pinned **Linux x64** Electron distribution only. Other architectures and operating systems need their own runtime inventory and device checks. No installer, signing, publication, catalog or V3 service is involved.

## Rebuild and inspect

Use a fresh, fixed `companion/` checkout with no previous `dist/`. Run from its root. Use Node 24, npm 11 and GNU tar. Prepare dependencies in advance with `npm ci` and `npm run check:sqlite` if needed. These preparation steps may acquire npm packages and the Electron binary. The offline recipe requires them already installed. The inspector only runs the pinned installed Electron executable in Node mode.

```sh
npm run typecheck
npm run test:area -- packaging
npm test
npm run build
npm run smoke -- text
npm run smoke -- voice

outputs=$(mktemp -d /tmp/open-companion-XXXXXX)
node packaging/desktop.ts pack "$outputs/one"
node packaging/desktop.ts inspect "$outputs/one"

npm run build
node packaging/desktop.ts pack "$outputs/two"
node packaging/desktop.ts inspect "$outputs/two"
cmp "$outputs/one/inventory.json" "$outputs/two/inventory.json"
sha256sum "$outputs"/*/*.tar.gz
```

Both commands take an absolute path outside source control. Use a separate empty or nonexistent destination for each build, with its parent already present. Retain the archive, unpacked tree and `inventory.json` together. Inspect against the matching trusted checkout and build. The inspector verifies every unpacked file against local inputs, reproduces the archive digest from that tree and compares the sidecar before running the packaged JavaScript through the I2 headless checker. The window, IPC peers, HTTP responses and speaker are simulated. Only a trusted source checkout should be used as the comparison baseline.

The archive contains one `open-companion-<version>-linux-x64/` directory. Its `electron` binary loads `resources/app/package.json` and nine files in `resources/app/dist/`. The six desktop files are joined by `connect-helper.html`, `connect-helper.js` and `connect-preload.cjs`. It carries the runtime libraries, locales, resources, Electron LICENSE and Chromium notices. The default Electron sample, package manager, dependencies for development, test scripts, customer profiles, fixture data, provider weights and old application configuration stay out. An extra file, missing entry, link, changed hash or unexpected remote URL in the app fails inspection. Static URL checks cover literal addresses. The headless rehearsal verifies zero startup HTTP requests, then a deliberate device selection, one writer call and one interrupted voice playback without a catalog.

The primary page has no network permission. The separate Connect helper allows WebSockets. The main process restricts those requests to the configured operator and PC route. The packager checks both pages’ policies, local resources, helper bridge digest, and QR dependency notices. A change to the isolated preload requires review of its bundled bytes before updating the digest in [inventory.ts](inventory.ts). The muted local rehearsal does not activate Connect. Verify phone and helper behavior separately on the same frozen source.

## I2 evidence

The [reviewed inventory](i2-linux-x64.json) records each filename, mode, byte count and SHA-256 for version 0.1.0. These are the results for the accepted I2 source and this recipe. Repeat the checks for any later integrated candidate.

| Measurement | Value |
| --- | --- |
| Source SHA-256 | `242cb2f2cab0f79fe6d0954d9af90c42bbbf40077acaf485d0758a73e82d00ce` |
| Application input SHA-256 | `7710123b7cc6f058e878073ee4e6ddc1ebf3c90fb82398ea65f17c623739d84e` |
| Normalized inventory SHA-256, both runs | `05c4fbf354d3fdf19a5dae2ae25439f5ecd8c9021350c96fbd671658a8cb6bb5` |
| Archive SHA-256, run one | `9aec51cc437e48cafe4f06c3c7ef11a16f211dd8720cf557afeab57f4027dc68` |
| Archive SHA-256, run two | `9aec51cc437e48cafe4f06c3c7ef11a16f211dd8720cf557afeab57f4027dc68` |
| Files and bytes | 80 files, 331,000,137 bytes unpacked and 140,992,804 bytes compressed |
| Build tools | Node 24.14.1, npm 11.11.0, TypeScript 5.9.3, esbuild 0.28.2 and GNU tar 1.35 |
| Verified installed runtime | Electron 43.7.6 in Node-only mode, embedded Node 24.21.0, in-memory SQLite 3.53.4 |
| Local results | Typecheck, 4 packaging tests, 159 total tests, A01–A08 text and voice smokes and two package inspections passed |

The source fingerprint covers sorted package-relative sha256sum records before adding packaging, excluding `node_modules/` and `dist/`. The application fingerprint covers the generated manifest and six runtime entries. The package normalizes path order, permissions, timestamps, UID and GID. Filesystem timestamps of the unpacked tree and temporary profile names can differ. The two archives matched on this platform and toolchain. Changing the runtime, compressor or build tools may change these bytes.

## Installation, rollback and recovery

Use a fresh disposable OS profile for the first physical check. After verification, unpack into a new directory alongside any earlier Open Companion version. The user can deliberately open the unpacked `electron` executable. Linux desktop libraries, sandbox availability, display, actual speaker and real local provider checks remain open. No GUI or real model was launched for the evidence above.

The desktop uses a separate OS app-data directory, `heysimp-open-companion/profile/`. Personal scenes live in `scenes.sqlite` there. Prepared weights are optional under `assets/`. [Local services](../src/devices/README.md) load compatible files separately. Start with the scripted sample or text only when a provider is unavailable.

Before changing versions, use **Personal backup** to export the desired scenes to a private file outside both package directories. Keep the previous verified Open Companion package intact. To roll back, close the new app and reopen that previous package with a compatible profile. If schema compatibility is uncertain, leave the newer profile untouched and use a clean OS profile. Choose **Personal backup**, preview the private export, then restore as new. Confirm scene order, speaker labels, Unicode, character edits and notes. Re-select the writer and optional sound deliberately. Existing grants, sessions and external assets are outside the backup.
