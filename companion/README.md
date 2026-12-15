# Open Companion desktop

Develop in this directory using Node 24 and npm 11. This is a standalone package with its own lockfile and no V3 account or data dependency. The commands below do not launch an app window.

| Command | Expected result |
| --- | --- |
| `npm ci` | Installs the pinned toolchain into this package. Initial setup may need internet access. |
| `npm run typecheck` | Checks all TypeScript, including tests, without emitting files. |
| `npm run test:area -- src/ui/base` | Runs the two example control and focus tests. |
| `npm test` | Discovers all colocated tests and prints counts. A failed assertion exits nonzero. |
| `npm run build` | Bundles the desktop entries and copies static files to `dist/`. A bootstrap-only checkout emits `bootstrap.js` and `base.css`. |
| `npm run smoke -- text` | Runs the headless text scenario once I1 is present. Unknown scenarios fail. Substitute `voice` at I2. |
| `npm run check:sqlite` | Optional runtime check. Electron may acquire its binary on first use. It runs in Node mode, reports versions and exercises an in-memory database. |

After building the integrated desktop and preparing Electron, a person can launch **this package** deliberately with `npx --no-install electron .` from `companion/`. Keep this separate from automated checks. The baseline Linux x64 check reported Electron 43.7.6, embedded Node 24.21.0 and SQLite 3.53.4. That check covers database operations only.

## Entry points

The presence of `src/host/` or `checks/text/` requires all four host entries. The browser bundle must contain browser code only. Import other source files with explicit relative extensions.

| Under `src/host/` | Under `dist/` |
| --- | --- |
| `main.ts` | `main.cjs` with Electron external and `__dirname` pointing to the distribution directory |
| `preload.ts` | `preload.cjs` with the isolated bridge |
| `renderer.ts` | `renderer.js` as a browser script, plus `renderer.css` if CSS is imported |
| `index.html` | `index.html` referencing the deferred renderer script, `base.css` and any renderer stylesheet |

## Test conventions

Use `node:test` and `node:assert/strict` in `*.test.ts`, `*.test.mjs` or `*.test.js` beside the code. The runner scans package directories recursively, including checks, fixtures, examples, research, sandbox, creator kit, extensions and packaging. Hidden directories, links, dependencies, build output, coverage and test profiles are excluded. Area runs require one existing subdirectory with tests.

Tests run sequentially in a shared Node process with type stripping. Keep temporary profiles distinct, inject clocks and fake providers, and clean up with `t.after`. Use `new JSDOM()` per view test, pass its document explicitly and close its window afterward. See `src/ui/base/index.test.ts`. Base helpers include `button(document, label, onClick)`, `field(label, control)` and `preserveFocus(root, draw)` for stable `data-focus` values.

Each smoke scenario supplies a standalone `checks/<name>/smoke.ts` program that fails on an unmet condition. The runner sets `COMPANION_HEADLESS=1` and `COMPANION_MUTED=1` for tests and smokes. These flags describe intent. Always inject a headless driver and a muted sink and avoid discovery, hardware and real services.
