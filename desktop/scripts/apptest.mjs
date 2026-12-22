/** Bundles apptest/*.test.ts into dist/apptest/ and runs them against the built app. See apptest/README.md. */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const file of ['dist/src/main/main.js', 'app/stage/index.html']) {
  if (existsSync(path.join(root, file))) continue;
  console.error('Build the app first: npm run build (in the repository root).');
  process.exit(1);
}
const wanted = process.argv.slice(2);
const names = readdirSync(path.join(root, 'apptest'))
  .filter((file) => file.endsWith('.test.ts'))
  .map((file) => file.slice(0, -'.ts'.length))
  .filter((name) => !wanted.length || wanted.some((word) => name.startsWith(word)));
if (!names.length) {
  console.error('No such test. Choose from: windows, microphone.');
  process.exit(1);
}
const outdir = path.join(root, 'dist/apptest');
await build({
  entryPoints: names.map((name) => path.join(root, 'apptest', `${name}.ts`)),
  outdir,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'sherpa-onnx-node', 'playwright-core'],
  nodePaths: [path.join(root, 'node_modules'), path.resolve(root, '..', 'engine', 'node_modules')],
  logLevel: 'warning',
});
// One app at a time: two would share the processor and the timings would mean nothing.
// The time limit is for a whole file, not one test: the microphone half takes about 3.5 minutes.
const { status } = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=600000', ...names.map((name) => path.join(outdir, `${name}.js`))], { stdio: 'inherit', cwd: root });
process.exit(status ?? 1);
