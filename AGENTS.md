# HeySimp Desktop — Agent & Contributor Guide

This repository contains the open-source HeySimp Desktop overlay application (`desktop/`), the embedded Open Companion module runtime (`companion/`), and the platform-free shared engine and 2D/3D avatar stage (`engine/`).

## Stack & Packages
Each package has its own `node_modules` (no npm workspaces):
- `engine/` — Platform-free shared core (`core/`), session controllers (`lib/`), and 2D Pro2D + 3D VRM avatar stage (`avatar/`).
- `companion/` — Embedded module host, `.heymod` compiler/validator/runtime, hybrid connector runner, BYOK/Ollama/HeySimp adviser layer, and module UI.
- `desktop/` — Electron main process, preloads, locked-down renderer windows, local Whisper speech recognition, Character Studio, Model Manager, and packaging scripts.

## Key Commands
Run from repo root (or directly inside each package):
- `npm run setup` — install dependencies in `engine/`, `companion/`, and `desktop/`
- `npm run typecheck` — strict TypeScript check (`--noEmit`) across all three packages
- `npm run build` — build `companion/`, build `desktop/app/stage/` from `engine/avatar/stage.ts`, and bundle `desktop/`
- `npm run test:app` — click through and talk to the real app in a temporary profile (`desktop/apptest/README.md`). It opens windows on the user's desktop, so ask first unless the machine has no user.
- `npm test` — run unit and integration tests across `engine/`, `companion/`, and `desktop/` (Node 24 recommended for `companion/`)

## Rules & Things That Bite
- **Do not launch Electron unprompted.** `npm start` puts a live overlay on the user's desktop; agents working alone run `typecheck`, `build`, and `test`, and only run `npm start` with explicit user approval.
- **Never run `tsc` in emit mode.** All packages check types with `--noEmit`; `esbuild` builds `dist/` and `desktop/app/stage/`.
- **Keep `engine/` platform-free.** No Electron, React Native, or Node-only imports inside `engine/core/`, `engine/lib/`, or `engine/avatar/`.
- **Never commit secrets or `.env*` files**, and never leak credentials into renderer IPC or child connector environments (`safeConnectorEnv` in `companion/src/connectors/`).
- **Keep browser bundles free of Node imports.** Files imported by `companion/src/ui/` or `desktop/src/renderer/` are bundled for the browser; keep `node:fs`/`electron` helpers in separate main-process modules.
- **Code style:** TypeScript strict mode, no `any`, `async`/`await`, 2-space indentation.
