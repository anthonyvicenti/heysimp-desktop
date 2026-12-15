/**
 * Builds the desktop's character stage page directly from ../engine/avatar/stage.ts
 * (the 2D Pro2D engine, Three.js, and @pixiv/three-vrm).
 *
 * A desktop window runs under a strict Content Security Policy with no inline
 * scripts, so the renderer bundle is written as a standalone file:
 *
 *   app/stage/index.html   the page: optional built-in character JSON + scripts
 *   app/stage/stage.js     the bundled avatar stage renderer
 *
 * By default, open-source builds render the built-in procedural Three.js stand-in
 * avatar until the user imports any .vrm or .pro2d model in Model Manager (or signs
 * into a HeySimp account). To embed a custom Pro2D character folder at build time,
 * set HEYSIMP_BUILTIN_CHARACTER=/path/to/character-folder (containing model.json
 * and layers/) or place one at engine/assets/characters/default/.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const engineRoot = path.resolve(root, '..', 'engine');
const out = path.join(root, 'app', 'stage');

const IMAGE_TYPES = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

function texturesOf(model) {
  const names = new Set();
  for (const mesh of model.meshes ?? []) {
    if (typeof mesh.texture === 'string' && mesh.texture) names.add(mesh.texture);
    for (const name of mesh.multiView?.textures ?? []) {
      if (typeof name === 'string' && name) names.add(name);
    }
  }
  return [...names].sort();
}

function isSafeTexturePath(name) {
  if (path.isAbsolute(name) || name.includes('\\') || /^[a-z]+:/i.test(name)) return false;
  if (name.split('/').some((part) => part === '' || part === '.' || part === '..')) return false;
  return Object.prototype.hasOwnProperty.call(IMAGE_TYPES, path.extname(name).toLowerCase());
}

/**
 * Optional Pro2D character JSON data block: its model.json and every referenced
 * texture as a data: URL. Returns null when no custom character folder is present,
 * in which case the stage renders the built-in stand-in avatar cleanly.
 */
async function loadBuiltInCharacter() {
  const override = process.env.HEYSIMP_BUILTIN_CHARACTER?.trim();
  const folder = override
    ? path.resolve(override)
    : path.join(engineRoot, 'assets', 'characters', 'default');

  let model;
  try {
    model = JSON.parse(await readFile(path.join(folder, 'model.json'), 'utf8'));
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }

  const textures = {};
  for (const texture of texturesOf(model)) {
    if (!isSafeTexturePath(texture)) {
      throw new Error(`Unsafe image path in built-in character: ${texture}`);
    }
    const type = IMAGE_TYPES[path.extname(texture).toLowerCase()];
    const bytes = await readFile(path.join(folder, 'layers', texture));
    textures[texture] = `data:${type};base64,${bytes.toString('base64')}`;
  }

  // "<" only ever occurs inside a JSON string, where \u003c means the same.
  // Escaping it guarantees nothing inside the data block can close the <script> tag.
  return JSON.stringify({ model, textures }).replace(/</g, '\\u003c');
}

const result = await build({
  absWorkingDir: engineRoot,
  entryPoints: ['avatar/stage.ts'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['chrome120'],
  legalComments: 'inline', // Keep MIT notices for three.js, @pixiv/three-vrm, and fflate.
  nodePaths: [path.join(engineRoot, 'node_modules'), path.join(root, 'node_modules')],
  write: false,
  logLevel: 'warning',
});

const bundle = result.outputFiles[0].text;
const character = await loadBuiltInCharacter();

const page = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Character</title>
<link rel="stylesheet" href="stage.css">
</head>
<body>
${character === null ? '' : `<script type="application/json" id="builtin-character">${character}</script>\n`}<script src="bridge.js"></script>
<script src="stage.js"></script>
</body>
</html>
`;

await mkdir(out, { recursive: true });
await writeFile(path.join(out, 'stage.js'), bundle);
await writeFile(path.join(out, 'index.html'), page);

console.log(
  `stage: built ${(bundle.length / 1024).toFixed(0)} kB of renderer` +
    (character === null
      ? ' (built-in stand-in; import any .vrm or .pro2d model in Model Manager)'
      : ` and ${(character.length / 1024).toFixed(0)} kB of built-in character`),
);
