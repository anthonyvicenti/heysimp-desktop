# Contributing to HeySimp Desktop

Thanks for helping build HeySimp Desktop!

## Development Setup

1. Install **Node.js 24** (recommended so `companion/` tests run with native `node:sqlite` and `--test-isolation=none`).
2. Clone the repo and install dependencies:
   ```bash
   npm run setup
   ```
3. Verify everything passes before making changes:
   ```bash
   npm run typecheck
   npm run build
   npm test
   ```

## Architecture & Invariants

- **`engine/` must stay platform-free.** Do not import Electron, React Native, or Node-only built-ins in `engine/core/`, `engine/lib/`, or `engine/avatar/`.
- **Renderer windows stay locked down.** Never enable `nodeIntegration`, disable `contextIsolation`, loosen CSP headers, or pass secrets/tokens into renderer pages.
- **No emitted `.js` files from `tsc`.** Every package typechecks with `--noEmit`; `esbuild` handles all bundling into `dist/` and `desktop/app/stage/`.
- **TypeScript strict mode.** Avoid `any`, prefer `async`/`await`, use 2-space indentation, and keep explicit `.ts` extensions on relative imports in packages run with Node type stripping (`engine/` and `companion/`).
- **Module SDK parity.** If you change module schema or trigger semantics in `companion/src/packs/` or `companion/src/activities/`, update the host-vs-SDK conformance tests and coordinate a matching release in [`heysimp-module-sdk`](https://github.com/anthonyvicenti/heysimp-module-sdk).

## Building Community Modules

You don't need to fork HeySimp Desktop to add support for a new game, app, or activity! Start from [`heysimp-module-template`](https://github.com/anthonyvicenti/heysimp-module-template) and build a standalone `.heymod` package with [`@heysimp/module-sdk`](https://github.com/anthonyvicenti/heysimp-module-sdk).

## Pull Request Checklist

- [ ] `npm run typecheck` passes cleanly
- [ ] `npm run build` succeeds cleanly
- [ ] New or changed behavior includes unit/integration tests (`node:test`)
- [ ] No secrets, tokens, local paths, or proprietary character assets included
- [ ] PR description explains *why* the change is needed and how it was tested
