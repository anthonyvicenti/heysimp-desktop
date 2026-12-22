/** Bundles bench/run.ts into dist/bench/ and runs it with the same arguments. See bench/README.md. */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'dist/bench');
const outfile = path.join(outdir, 'run.js');
await build({
  // The light voices start their thread from a file beside this one.
  entryPoints: [path.join(root, 'bench/run.ts'), path.join(root, 'src/main/lightVoiceWorker.ts')],
  entryNames: '[name]',
  outdir,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'sherpa-onnx-node', 'phonon-tts'],
  nodePaths: [path.join(root, 'node_modules'), path.resolve(root, '..', 'engine', 'node_modules')],
  logLevel: 'warning',
});
const { status } = spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], { stdio: 'inherit', cwd: root });
process.exit(status ?? 1);
