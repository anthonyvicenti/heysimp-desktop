import assert from 'node:assert/strict';
import { test } from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import { readPackage, unpack, withPro2dPackage } from '../package.ts';
import { formatFor, Loads } from '../loads.ts';

test('format and load identity distinguish two models at the same private content URL', () => {
  const loads = new Loads();
  const first = { type: 'load', url: '/content', packaged: true, format: 'vrm', revision: '1', loadId: 10 } as const;
  const second = { ...first, format: 'live2d', revision: '2', loadId: 11 } as const;
  assert.equal(loads.ask(first), 1);
  assert.equal(loads.ask({ ...first }), 'coming');
  assert.equal(loads.ask(second), 2);
  assert.equal(loads.isCurrent(1), false);
  assert.equal(formatFor(second), 'live2d');
  assert.equal(formatFor({ ...first, url: '/model.json' }), 'vrm');
  assert.equal(formatFor({ type: 'load', url: '/cat.model3.json?v=123' }), 'live2d');
  assert.throws(() => formatFor({ type: 'load', url: '/content', packaged: true }));
});

test('package fetch keeps permission in a header only and rejects expired or missing access', async (t) => {
  const url = 'https://example.invalid/v1/avatars/content';
  const grant = crypto.randomUUID();
  const signal = new AbortController().signal;
  const load = { type: 'load', url, packaged: true, format: 'vrm' } as const;
  const bytes = new Uint8Array([1, 3, 7]);
  let ok = true;
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    assert.equal(input, url);
    assert.equal(new Headers(init.headers).get('X-Avatar-Grant'), grant);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert.equal(init.signal, signal);
    return new Response(bytes, { status: ok ? 200 : 403, headers: { 'Content-Length': String(bytes.length) } });
  });
  await assert.rejects(readPackage(load, signal, () => {}));
  assert.deepEqual(new Uint8Array(await readPackage({ ...load, grant }, signal, () => {})), bytes);
  ok = false;
  await assert.rejects(readPackage({ ...load, grant }, signal, () => {}));
});

test('ZIP resolution stays inside one exported folder, including multi-view layers and cleanup on failure', async (t) => {
  const file = strToU8('texture');
  const model = strToU8(JSON.stringify({ meshes: [{ texture: 'a.png', multiView: { textures: ['layers/b.webp'] } }] }));
  const files = { 'cat/model.json': model, 'cat/layers/a.png': file, 'cat/layers/b.webp': file };
  const revoked = t.mock.method(URL, 'revokeObjectURL');
  await assert.rejects(withPro2dPackage(zipSync(files).buffer, async ({ textures }) => {
    assert.match(textures['a.png']!, /^blob:/);
    assert.match(textures['layers/b.webp']!, /^blob:/);
    throw new Error('Graphics unavailable');
  }), /Graphics unavailable/);
  assert.equal(revoked.mock.callCount(), 2);
  await assert.rejects(withPro2dPackage(zipSync({ 'model.json': model, 'layers/a.png': file }).buffer,
    async () => {}), /missing/);
  assert.throws(() => unpack(zipSync({ ...files, 'cat/../nested.zip': file }).buffer, 'pro2d'));
  assert.throws(() => unpack(zipSync({ ...files, 'cat/cat.model3.json': file }).buffer, 'pro2d'));

  // macOS Finder metadata (`__MACOSX`, `._*`, `.DS_Store`), flat textures, and JPEG layers unpack cleanly.
  const macModel = strToU8(JSON.stringify({ meshes: [{ texture: 'face.jpg' }] }));
  const macZip = zipSync({
    '__MACOSX/cat/._model.json': strToU8('junk'),
    'cat/.DS_Store': strToU8('junk'),
    'cat/model.json': macModel,
    'cat/face.jpg': file,
  });
  let seenFlat = '';
  await withPro2dPackage(macZip.buffer, async ({ textures }) => {
    seenFlat = textures['face.jpg'] ?? '';
  });
  assert.match(seenFlat, /^blob:/);
});
