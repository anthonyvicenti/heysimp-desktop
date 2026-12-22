/**
 * Builds everything the app runs, and its tests, into dist/. Nothing is
 * written anywhere else, and dist/ is emptied first, so what is in it
 * afterwards is exactly what today's sources make:
 *
 *   dist/src/main/main.js     the main process: src/main/main.ts and everything
 *                             it imports, including the phone app's shared
 *                             code (shared/index.ts), in one file
 *   dist/src/main/hearingWorker.js
 *                             the speech recogniser's thread (src/main/hearingWorker.ts),
 *                             a file of its own because a thread starts from one
 *   dist/src/preload/*.js     each window's preload (src/preload)
 *   dist/renderer/*.js        the pages' own scripts (src/renderer)
 *   dist/test/*.test.js       every test under test/, one file each
 *
 * main.ts finds the preloads and the pages' scripts by these paths, hearing.ts
 * finds the thread's file beside main.js, and package.json's "main" and
 * "build.files" name them too ("asarUnpack" as well, for the thread's file).
 *
 * Types are not checked here: that is `npm run typecheck`, which writes nothing.
 */
import { build } from 'esbuild';
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const source = (...parts) => path.join(root, ...parts);

/** What runs in Node: one file each, with Electron and the native modules left outside it. */
const node = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'sherpa-onnx-node', 'loopback-capture'],
  // Packages engine/ or desktop/ imports are resolved from both node_modules folders.
  nodePaths: [source('node_modules'), path.resolve(root, '..', 'engine', 'node_modules')],
  logLevel: 'warning',
};

/** What runs in a window. */
const page = {
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  logLevel: 'warning',
};

/** The pages load these as modules (overlay.html, signin.html, and the overlay's audioWorklet.addModule). */
const MODULE_SCRIPTS = ['overlay', 'settings', 'models', 'signin', 'welcome', 'providers', 'studio', 'mic-worklet'];
/** The character's frame loads this one as a plain script, ahead of the phone's renderer (app/stage/index.html). */
const PLAIN_SCRIPTS = ['stageBridge'];

rmSync(dist, { recursive: true, force: true });

await build({
  ...node,
  entryPoints: [source('src/main/main.ts')],
  outfile: path.join(dist, 'src/main/main.js'),
  sourcemap: 'linked',
});
console.log('Built dist/src/main/main.js');

// The recogniser's thread loads the speech module itself (the main process no longer does).
await build({
  ...node,
  entryPoints: [source('src/main/hearingWorker.ts')],
  outfile: path.join(dist, 'src/main/hearingWorker.js'),
  sourcemap: 'linked',
});
console.log('Built dist/src/main/hearingWorker.js');

// So does the light voices' thread, with its own engine.
await build({
  ...node,
  entryPoints: [source('src/main/lightVoiceWorker.ts')],
  outfile: path.join(dist, 'src/main/lightVoiceWorker.js'),
  external: [...node.external, 'phonon-tts'],
  sourcemap: 'linked',
});
console.log('Built dist/src/main/lightVoiceWorker.js');

// A sandboxed preload can require only 'electron': whatever else one imports
// is bundled into it, and a Node module it could not load stops the build.
const preloads = readdirSync(source('src/preload'))
  .filter((file) => file.endsWith('.ts'))
  .sort();
await build({
  ...page,
  entryPoints: preloads.map((file) => source('src/preload', file)),
  outdir: path.join(dist, 'src/preload'),
  format: 'cjs',
  external: ['electron'],
});
console.log(`Built ${preloads.length} preloads into dist/src/preload`);

await build({
  ...page,
  entryPoints: MODULE_SCRIPTS.map((name) => source('src/renderer', `${name}.ts`)),
  outdir: path.join(dist, 'renderer'),
  format: 'esm',
});
await build({
  ...page,
  entryPoints: PLAIN_SCRIPTS.map((name) => source('src/renderer', `${name}.ts`)),
  outdir: path.join(dist, 'renderer'),
  format: 'iife',
});
console.log(`Built ${MODULE_SCRIPTS.length + PLAIN_SCRIPTS.length} page scripts into dist/renderer`);

// Tests are bundled the same way as the main process, so they can use the
// phone's shared code. One in a folder keeps the folder in its name:
// test/mind/call.test.ts is dist/test/mind-call.test.js.
const tests = readdirSync(source('test'), { recursive: true })
  .filter((file) => file.endsWith('.test.ts'))
  .sort();
await build({
  ...node,
  entryPoints: tests.map((file) => ({
    in: source('test', file),
    out: file.slice(0, -'.ts'.length).split(path.sep).join('-'),
  })),
  outdir: path.join(dist, 'test'),
});
console.log(`Built ${tests.length} tests into dist/test`);
