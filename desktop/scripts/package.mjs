/**
 * Makes the installers.
 *
 *   npm run package                  # this system's usual targets
 *   npm run package -- --linux --win --speech-assets=/absolute/path/to/whisper-files
 *
 * Nothing secret goes in: the app signs in to the HeySimp account itself, and
 * its addresses (src/main/config.ts) are public ones.
 *
 * Targets (see "build" in package.json): Linux AppImage and .deb (x64);
 * Windows x64; macOS dmg (on a Mac only). With no target named it makes what
 * this system can: Linux and Windows on Linux, macOS on a Mac, Windows on
 * Windows.
 *
 * Windows from Linux: with no Wine to write an uninstaller, the Windows build
 * is the "portable" target, one .exe that unpacks itself and runs, with
 * nothing installed. On Windows, or with --nsis where Wine is installed, it is
 * the NSIS installer.
 *
 * Speech recognition (sherpa-onnx-node) is a native module with one package
 * per system. npm installs only this system's, so another's is fetched from
 * npm here (into .native/, not node_modules) and each installer gets only its
 * own.
 *
 * Output goes to release/.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

function stop(message) {
  console.error(message);
  process.exit(2);
}

function readArgs(argv) {
  const out = { linux: false, win: false, mac: false, nsis: false, speech: '' };
  for (const arg of argv) {
    if (arg.startsWith('--speech-assets=')) out.speech = path.resolve(arg.slice('--speech-assets='.length));
    else if (arg === '--linux') out.linux = true;
    else if (arg === '--win') out.win = true;
    else if (arg === '--mac') out.mac = true;
    else if (arg === '--nsis') out.nsis = out.win = true;
    else stop(`Unknown option: ${arg}`);
  }
  return out;
}

function run(command, args, cwd = root) {
  const bin = process.platform === 'win32' && command === 'npm' ? 'npm.cmd' : command;
  const done = spawnSync(bin, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' && bin.endsWith('.cmd') });
  if (done.status !== 0) stop(`${command} ${args.join(' ')} failed.`);
}

/** The speech module's native package for a system, in node_modules (copied from .native/ when not this system's). */
function nativePackage(name) {
  const target = path.join(root, 'node_modules', name);
  if (existsSync(path.join(target, 'sherpa-onnx.node'))) return;
  const version = JSON.parse(readFileSync(path.join(root, 'node_modules', 'sherpa-onnx-node', 'package.json'), 'utf8')).version;
  const store = path.join(root, '.native');
  mkdirSync(store, { recursive: true });
  run('npm', ['pack', `${name}@${version}`, '--silent'], store);
  const tarball = readdirSync(store).find((f) => f.startsWith(`${name}-${version}`) && f.endsWith('.tgz'));
  if (!tarball) stop(`Could not fetch ${name}@${version}.`);
  const unpacked = path.join(store, name);
  rmSync(unpacked, { recursive: true, force: true });
  mkdirSync(unpacked, { recursive: true });
  run('tar', ['-xzf', tarball, '-C', unpacked, '--strip-components=1'], store);
  cpSync(unpacked, target, { recursive: true });
}

const args = readArgs(process.argv.slice(2));
if (!args.linux && !args.win && !args.mac) {
  if (process.platform === 'darwin') args.mac = true;
  else if (process.platform === 'win32') args.win = true;
  else {
    args.linux = true;
    args.win = true;
  }
}
if (args.mac && process.platform !== 'darwin') stop('macOS builds are made on a Mac (signing and notarising need one).');

// Build companion modules directly from the workspace (single Electron process via embedded.cjs).
const companion = path.join(root, '..', 'companion');
run('npm', ['run', '--silent', 'build'], companion);
const companionDist = path.join(companion, 'dist');
const resources = readdirSync(companionDist)
  .filter((name) => !name.endsWith('.map'))
  .map((name) => ({ from: path.join(companionDist, name), to: 'modules/' + name }));

// The app first: the character page from the phone, then the TypeScript.
function windowsSpeech(directory) {
  if (!directory) {
    console.warn('package: --speech-assets not provided; Windows build will download & SHA-256 verify Whisper on first mic use.');
    return [];
  }
  const files = JSON.parse(readFileSync(path.join(root, 'scripts/windows-speech.json'), 'utf8'));
  return Object.entries(files).map(([name, sha]) => {
    const from = path.join(directory, name);
    if (createHash('sha256').update(readFileSync(from)).digest('hex') !== sha) stop('Mismatched speech file: ' + name);
    return { from, to: 'whisper/' + path.basename(name) };
  });
}

run('npm', ['run', '--silent', 'build:stage']);
run('npm', ['run', '--silent', 'build']);

const output = path.join(root, 'release', 'current');
rmSync(output, { recursive: true, force: true });
const base = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).build.files;
/** Every system's speech package but this one's is left out. */
const onlyNative = (keep) => [
  ...base,
  ...['linux-x64', 'linux-arm64', 'win-x64', 'win-arm64', 'win-ia32', 'darwin-x64', 'darwin-arm64']
    .filter((p) => !keep.includes(p))
    .map((p) => `!node_modules/sherpa-onnx-${p}/**`),
];

const { build } = require('electron-builder');
const made = [];
const common = {
  projectDir: root,
  publish: 'never',
};
const config = (keep) => ({
  directories: { output },
  npmRebuild: false,
  files: onlyNative(keep),
  extraResources: keep.includes('win-x64') ? [...resources, ...windowsSpeech(args.speech)] : resources,
  artifactName: '${productName}-${version}-${arch}.${ext}',
  portable: { artifactName: '${productName}-${version}-${arch}-portable.${ext}' },
});

if (args.linux) {
  nativePackage('sherpa-onnx-linux-x64');
  made.push(...(await build({ ...common, linux: [], config: config(['linux-x64']) })));
}
if (args.win) {
  nativePackage('sherpa-onnx-win-x64');
  const target = process.platform === 'win32' || args.nsis ? 'nsis' : 'portable';
  made.push(...(await build({ ...common, win: [target], config: config(['win-x64']) })));
}
if (args.mac) {
  made.push(...(await build({ ...common, mac: [], config: config(['darwin-x64', 'darwin-arm64']) })));
}

console.log('\nMade:');
for (const file of made.filter((f) => !f.endsWith('.blockmap'))) {
  try {
    console.log(`  ${path.relative(root, file)}  ${(statSync(file).size / 1024 / 1024).toFixed(1)} MB`);
  } catch {
    console.log(`  ${path.relative(root, file)}`);
  }
}
