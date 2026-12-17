import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

import { collectModelTextures, StarterCache } from '../../src/main/starterCache';

function makeTemp(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'heysimp-startercache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('collectModelTextures normalizes valid textures and drops unsafe paths', () => {
  const model = {
    meshes: [
      { texture: 'face.png', multiView: { textures: ['v6_mv/hair.webp', 'layers/eyes.jpg'] } },
      { texture: '../secret.png' },
      { texture: '/abs.png' },
      { texture: 'script.js' },
    ],
  };
  assert.deepEqual(collectModelTextures(model), [
    'layers/eyes.jpg',
    'layers/face.png',
    'layers/v6_mv/hair.webp',
  ]);
});

test('StarterCache downloads and caches starter Pro2D bundle with auth only on versions lookup, and deduplicates', async (t) => {
  const dir = makeTemp(t);
  const requests: { url: string; auth: string | null }[] = [];
  const cachedSlugs: string[] = [];

  const fetchFile: typeof fetch = async (input, init) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get('Authorization');
    requests.push({ url, auth });
    if (url.endsWith('/v1/pro2d/avatars/hina/versions')) {
      assert.equal(auth, 'Bearer test-jwt');
      return Response.json({
        slug: 'hina',
        asset_hash: 'h123',
        model_path: '/v1/pro2d/bundles/hina/h123/model.json',
      });
    }
    assert.equal(auth, null, 'Bundle files must never receive Authorization header');
    if (url.endsWith('/v1/pro2d/bundles/hina/h123/model.json')) {
      return Response.json({
        meshes: [{ texture: 'face.png', multiView: { textures: ['v6_mv/hair.webp'] } }],
      });
    }
    if (url.endsWith('/layers/face.png')) return new Response(Uint8Array.of(137, 80, 78, 71));
    if (url.endsWith('/layers/v6_mv/hair.webp')) return new Response(Uint8Array.of(82, 73, 70, 70));
    return new Response('not found', { status: 404 });
  };

  const cache = new StarterCache({
    startersDir: dir,
    workerUrl: 'https://worker.example.test',
    getToken: async () => 'test-jwt',
    fetchFile,
    onCached: (slug) => cachedSlugs.push(slug),
  });
  t.after(() => cache.close());

  assert.equal(cache.hasStarter('hina'), false);
  const [r1, r2] = await Promise.all([cache.ensureStarter('hina'), cache.ensureStarter('hina')]);
  assert.equal(r1.cached, true);
  assert.equal(r2.cached, true);
  assert.equal(cache.hasStarter('hina'), true);
  assert.deepEqual(cachedSlugs, ['hina']);
  assert.equal(requests.filter((r) => r.url.endsWith('/versions')).length, 1);
  assert.equal(existsSync(path.join(dir, 'hina', 'model.json')), true);
  assert.deepEqual(new Uint8Array(readFileSync(path.join(dir, 'hina', 'layers', 'face.png'))), Uint8Array.of(137, 80, 78, 71));
  assert.deepEqual(new Uint8Array(readFileSync(path.join(dir, 'hina', 'layers', 'v6_mv', 'hair.webp'))), Uint8Array.of(82, 73, 70, 70));
});

test('StarterCache returns auth_required on 401 for non-builtin starters and falls back to public avatar-stage.html for ayaka', async (t) => {
  const dir = makeTemp(t);
  const facePng = Uint8Array.of(137, 80, 78, 71);
  const stageHtml = `<!doctype html><html><body><script type="application/json" id="builtin-character">${JSON.stringify({
    model: { name: 'ayaka_pro2d', meshes: [{ texture: 'face.png' }] },
    textures: { 'face.png': `data:image/png;base64,${Buffer.from(facePng).toString('base64')}` },
  })}</script></body></html>`;

  const cache = new StarterCache({
    startersDir: dir,
    workerUrl: 'https://worker.example.test',
    webUrl: 'https://app.example.test',
    getToken: async () => null,
    fetchFile: async (input) => {
      const url = String(input);
      if (url === 'https://app.example.test/avatar-stage.html') {
        return new Response(stageHtml, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      return new Response('unauthorized', { status: 401 });
    },
  });
  t.after(() => cache.close());

  const hina = await cache.ensureStarter('hina');
  assert.deepEqual(hina, { cached: false, reason: 'auth_required' });
  assert.equal(cache.hasStarter('hina'), false);

  const ayaka = await cache.ensureStarter('ayaka');
  assert.equal(ayaka.cached, true);
  assert.equal(cache.hasStarter('ayaka'), true);
  assert.equal(existsSync(path.join(dir, 'ayaka', 'model.json')), true);
  assert.deepEqual(new Uint8Array(readFileSync(path.join(dir, 'ayaka', 'layers', 'face.png'))), facePng);
});

test('StarterCache accepts 64-char SHA-256 asset hashes and wrapped versions payloads', async (t) => {
  const dir = makeTemp(t);
  const shaHash = 'a'.repeat(64);
  const facePng = Uint8Array.of(137, 80, 78, 71);

  const cache = new StarterCache({
    startersDir: dir,
    workerUrl: 'https://worker.example.test',
    getToken: async () => 'test-jwt',
    fetchFile: async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/pro2d/avatars/rin/versions')) {
        return Response.json({
          slug: 'rin',
          versions: [
            { is_active: false, assetHash: 'b'.repeat(64), modelPath: `/v1/pro2d/bundles/rin/${'b'.repeat(64)}/model.json` },
            { is_active: true, assetHash: shaHash, modelPath: `https://worker.example.test/v1/pro2d/bundles/rin/${shaHash}/model.json` },
          ],
        });
      }
      if (url.endsWith(`/v1/pro2d/bundles/rin/${shaHash}/model.json`)) {
        return Response.json({ assetHash: shaHash, meshes: [{ texture: 'face.png' }] });
      }
      if (url.endsWith('/layers/face.png')) return new Response(facePng);
      return new Response('not found', { status: 404 });
    },
  });
  t.after(() => cache.close());

  const res = await cache.ensureStarter('rin');
  assert.equal(res.cached, true);
  assert.equal(existsSync(path.join(dir, 'rin', 'model.json')), true);
});
