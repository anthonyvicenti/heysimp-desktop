import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AvatarAssets, starterFolderMatchesRevision, starterFolderRevision } from '../../src/main/avatarAssets';
import { WORKER_URL } from '../../src/main/config';
import type { AvatarEntry } from '../../../engine/core/contract/avatars.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const folder = '/v1/pro2d/bundles/tohru/abc123/';
const tohru = { slug: 'tohru', asset_hash: 'abc123', model_path: folder + 'model.json' };
const worker = { pro2d: async () => tohru };

test('the selected model and its layers share one signed-in lookup and use only public file requests', async () => {
  const lookups: string[] = [];
  const sent: string[] = [];
  const assets = new AvatarAssets(async (url, init) => {
    sent.push(url);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers, undefined);
    if (url.endsWith('.json')) return Response.json({ assetHash: 'abc123' });
    const type = url.endsWith('.png') ? 'image/png' : 'image/webp';
    return new Response(Uint8Array.of(1, 2), { headers: { 'Content-Type': type, 'X-Upstream': 'private' } });
  });
  const model = assets.select({
    pro2d: async (method, path) => {
      lookups.push(method + ' ' + path);
      return tohru;
    },
  }, 'tohru')!;
  assert.match(model, /^app:\/\/stage\/avatar\/[^/]+\/model\.json$/);
  assert.deepEqual(await (await assets.serve(new Request(model))).json(), { assetHash: 'abc123' });
  const images = ['layers/Face.png', 'layers/v6_mv/back_hair_mid_front.webp', 'layers/Front%20Hair.png', 'layers/' + 'a'.repeat(189) + '.png'];
  for (const file of images) {
    const response = await assets.serve(new Request(new URL(file + '?v=abc123', model), { headers: { 'X-Page': 'ignored' } }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('X-Upstream'), null);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.of(1, 2));
  }
  assert.deepEqual(lookups, ['GET /v1/pro2d/avatars/tohru/versions']);
  assert.deepEqual(sent, ['model.json', ...images].map((file) => WORKER_URL + folder + file));
});

test('only the active selection can request a model and its layer images', async () => {
  let files = 0;
  const assets = new AvatarAssets(async () => {
    files++;
    return Response.json({});
  });
  const model = assets.select(worker, 'tohru')!;
  const read = (file: string) => assets.serve(new Request(new URL(file, model)));
  assert.equal((await read('layers/Face.png')).status, 404);
  assert.equal((await read(model)).status, 200);
  for (const file of [
    model.replace('app://stage/', 'app://overlay/'), '../other/model.json',
    'layers/%2Fother.png', 'layers/foo.js', 'layers/.hidden/file.png', 'other.json',
    'layers/' + 'a'.repeat(190) + '.png', 'layers/name/.file.png', 'layers/../file.png',
  ]) assert.equal((await read(file)).status, 404);
  assert.equal((await assets.serve(new Request(model, { method: 'POST' }))).status, 404);
  assert.equal(assets.select(worker, 'ayaka'), null);
  assert.equal((await read(model)).status, 404);
  assert.equal((await read('layers/Face.png')).status, 404);
  assert.notEqual(assets.select(worker, 'tohru'), model);
  assert.equal((await read(model)).status, 404);
  assert.equal(files, 1);
});

test('an unavailable avatar stays unavailable and retrying the same address asks again', async () => {
  let attempts = 0;
  let files = 0;
  const assets = new AvatarAssets(async () => {
    files++;
    return Response.json({});
  });
  const model = assets.select({
    pro2d: async () => {
      attempts++;
      if (attempts === 1) throw new Error('offline');
      if (attempts === 2) return { ...tohru, slug: 'another' };
      if (attempts === 3) return { ...tohru, model_path: 'https://elsewhere.test/model.json' };
      return tohru;
    },
  }, 'tohru')!;
  for (const status of [404, 404, 404, 200]) {
    assert.equal((await assets.serve(new Request(model))).status, status);
  }
  assert.equal(files, 1);
});

test('a switch stops an outstanding lookup even when the Worker ignores cancellation', async () => {
  let files = 0;
  const assets = new AvatarAssets(async () => { files++; return Response.json({}); });
  let release!: (raw: unknown) => void;
  const waiting = new Promise((resolve) => { release = resolve; });
  const model = assets.select({ pro2d: () => waiting }, 'tohru')!;
  const pending = assets.serve(new Request(model));
  assets.select(worker, 'other');
  release(tohru);
  assert.equal((await pending).status, 404);
  assert.equal(files, 0);
});

test('signing out aborts file downloads and discards their late results', async () => {
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  let aborted = false;
  const assets = new AvatarAssets(async (_url, init) => {
    init.signal?.addEventListener('abort', () => { aborted = true; });
    started();
    await waiting;
    return Response.json({ stale: true });
  });
  const model = assets.select(worker, 'tohru')!;
  const pending = assets.serve(new Request(model));
  await ready;
  assets.clear();
  assert.equal(aborted, true);
  release();
  assert.equal((await pending).status, 404);
});

test('an upstream error or wrong file type is never served to the stage', async () => {
  for (const response of [Response.json({}, { status: 404 }), new Response('wrong type')]) {
    const assets = new AvatarAssets(async () => response);
    const model = assets.select(worker, 'tohru')!;
    assert.equal((await assets.serve(new Request(model))).status, 404);
  }
});

const upload: AvatarEntry = {
  slug: 'u_' + 'a'.repeat(32), source: 'uploaded', name: 'Preview', format: 'vrm',
  mappingRevision: 0, size: 3, revision: 'digest', actions: ['preview', 'apply'],
};

test('a private model gets one opaque local address with no credentials or file names on the page', async () => {
  let grants = 0;
  const assets = new AvatarAssets(async (url, init) => {
    assert.equal(url, WORKER_URL + '/v1/avatars/content');
    assert.deepEqual(init.headers, { 'X-Avatar-Grant': String(grants) });
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    return new Response(Uint8Array.of(1, 2, 3), { headers: { 'X-Internal': 'no' } });
  });
  const local = assets.selectUpload(upload, async (model) => {
    assert.equal(model.revision, upload.revision);
    return { url: WORKER_URL + '/v1/avatars/content', grant: String(++grants) };
  });
  assert.match(local, /^app:\/\/stage\/avatar\/[a-f0-9-]+\/package$/);
  for (const address of [local + '?v=1', local + '/model.json', local.replace('stage', 'overlay')]) {
    assert.equal((await assets.serve(new Request(address))).status, 404);
  }
  assert.equal(grants, 0);
  for (let n = 1; n <= 2; n++) {
    const res = await assets.serve(new Request(local, { headers: { Authorization: 'ignored' } }));
    assert.equal(grants, n);
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(res.headers.get('X-Internal'), null);
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), Uint8Array.of(1, 2, 3));
  }
  assets.clear();
  assert.equal((await assets.serve(new Request(local))).status, 404);
});

test('private packages reject untrusted content addresses, size mismatches and superseded reads', async () => {
  let reads = 0;
  const assets = new AvatarAssets(async () => {
    reads++;
    return new Response(Uint8Array.of(1, 2, 3, 4));
  });
  const badUrl = assets.selectUpload(upload, async () => ({ url: 'https://elsewhere.test', grant: '' }));
  assert.equal((await assets.serve(new Request(badUrl))).status, 404);
  assert.equal(reads, 0);
  const local = assets.selectUpload(upload, async () => ({ url: WORKER_URL + '/v1/avatars/content', grant: '' }));
  assert.equal((await assets.serve(new Request(local))).status, 404);
  const pending = assets.serve(new Request(local));
  assets.select(worker, 'ayaka');
  assert.equal((await pending).status, 404);
  assert.equal(reads, 1);
  const missing = assets.select({ pro2d: async () => assert.fail('private slug must stay out of the public API') }, upload.slug);
  assert.equal((await assets.serve(new Request(missing!))).status, 404);
});

test('a public model that predates the reserved prefix needs an explicit builder entry', async () => {
  const slug = upload.slug;
  const asset = new AvatarAssets(async () => Response.json({ assetHash: 'abc123' }));
  const historical = { pro2d: async () => ({
    slug, asset_hash: 'abc123', model_path: '/v1/pro2d/bundles/' + slug + '/abc123/model.json',
  }) };
  const unavailable = asset.select(historical, slug, upload)!;
  assert.equal((await asset.serve(new Request(unavailable))).status, 404);
  const listed = asset.select(historical, slug, { ...upload, format: 'pro2d', source: 'starter' })!;
  assert.equal((await asset.serve(new Request(listed))).status, 200);
});

test('open-source builds without an embedded built-in character serve ayaka from the Worker and accept JPEG + normalized MIME types', async () => {
  const ayakaBundle = { slug: 'ayaka', asset_hash: '3f9df1017751', model_path: '/v1/pro2d/bundles/ayaka/3f9df1017751/model.json' };
  const assets = new AvatarAssets(async (url) => {
    if (url.endsWith('.json')) {
      return new Response(JSON.stringify({ assetHash: '3f9df1017751' }), {
        headers: { 'Content-Type': 'Application/JSON ; charset=utf-8' },
      });
    }
    if (url.endsWith('.jpg')) {
      return new Response(Uint8Array.of(9, 8), { headers: { 'Content-Type': 'image/jpeg' } });
    }
    return new Response('missing', { status: 404 });
  }, { builtInAvailable: false });

  const modelUrl = assets.select({ pro2d: async () => ayakaBundle }, 'ayaka');
  assert.ok(modelUrl && modelUrl.endsWith('/model.json'));
  const modelRes = await assets.serve(new Request(modelUrl!));
  assert.equal(modelRes.status, 200);
  assert.deepEqual(await modelRes.json(), { assetHash: '3f9df1017751' });

  const jpgRes = await assets.serve(new Request(new URL('layers/Face.jpg?v=3f9df1017751', modelUrl!)));
  assert.equal(jpgRes.status, 200);
  assert.equal(jpgRes.headers.get('Content-Type'), 'image/jpeg');
  assert.deepEqual(new Uint8Array(await jpgRes.arrayBuffer()), Uint8Array.of(9, 8));
});

test('starterFolderRevision and starterFolderMatchesRevision match cached assetHash cleanly', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'heysimp-starter-rev-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'model.json'), JSON.stringify({ assetHash: 'eb03f3656c0f' }));
  assert.equal(starterFolderRevision(dir), 'eb03f3656c0f');
  assert.equal(starterFolderMatchesRevision(dir, undefined), true);
  assert.equal(starterFolderMatchesRevision(dir, 'bundled'), true);
  assert.equal(starterFolderMatchesRevision(dir, 'eb03f3656c0f'), true);
  assert.equal(starterFolderMatchesRevision(dir, 'olderhash'), false);
});
