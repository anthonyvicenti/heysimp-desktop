import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

import type { AvatarDetail } from '../../../engine/core/contract/avatars.ts';
import { MemoryStore } from '../../../engine/core/testing/memoryStore.ts';
import { desktopCatalog, desktopTuning } from '../../src/main/avatarCatalog';
import { AvatarLibrary, type Core, addPreset, WorkerError } from '../../shared/index.ts';
import { ModelCleanup } from '../../src/main/modelCleanup';
import { Models } from '../../src/main/models';

async function panel(t: TestContext) {
  const folder = await mkdtemp(path.join(tmpdir(), 'models-test-'));
  t.after(async () => { await rm(folder, { recursive: true, force: true }); });
  const file = path.join(folder, 'local.vrm');
  await writeFile(file, Uint8Array.of(1, 2, 3));
  const store = new MemoryStore();
  const character = await addPreset(store, 'ayaka');
  const model: AvatarDetail = {
    slug: 'u_' + 'c'.repeat(32), revision: 'rev', size: 3, source: 'uploaded', format: 'vrm',
    name: 'local', actions: ['preview', 'apply', 'map', 'rename', 'delete'], mappingRevision: 1,
  };
  const actions: string[] = [];
  const notices: string[][] = [];
  const api = {
    catalog: async () => ({ models: [], imports: ['vrm'] }),
    reserve: async () => ({ id: 'draft', state: 'reserved' }),
    put: async (_id: string, body: Blob) => {
      actions.push('put');
      assert.equal((await body.arrayBuffer()).byteLength, 3);
      return { id: 'draft', state: 'valid', model };
    },
    cancel: async () => { actions.push('cancel'); },
    save: async () => { actions.push('save'); return model; },
    remove: async () => { actions.push('remove'); },
  };
  const core = { store, worker: { avatars: api } } as unknown as Core;
  const library = new AvatarLibrary(core.worker);
  const cleanup = new ModelCleanup(folder, 'owner');
  const models = new Models({
    pick: async () => file, current: () => true, core, library, cleanup,
    characterId: character.id, progress: () => {}, changed: () => {},
    confirm: async (_name, labels) => { notices.push(labels); return true; },
  });
  await models.act({ type: 'list', formats: ['vrm', 'pro2d'] });
  return { models, actions, model, store, character, folder, cleanup, core, library, notices };
}

test('private file paths stay in main, draft preview is cancelable and retrying a saved assignment does not upload twice', async (t) => {
  const { models, actions, model, store, character, folder } = await panel(t);
  const pick = await models.act({ type: 'pick' });
  assert.deepEqual(pick?.picked, { name: 'local.vrm', size: 3 });
  assert.ok(!JSON.stringify(pick).includes(folder));
  const first = await models.act({ type: 'upload', permitted: true });
  assert.equal(first?.preview?.draft, true);
  assert.equal(first?.wearing, 'ayaka');
  await models.act({ type: 'cancel' });
  assert.equal(models.assets.owns(first!.preview!.url!), false);
  await models.act({ type: 'pick' });
  await models.act({ type: 'upload', permitted: true });
  const set = store.setCharacterAvatar.bind(store);
  store.setCharacterAvatar = async () => null;
  const failed = await models.act({ type: 'use' });
  assert.equal(failed?.preview?.draft, false);
  assert.match(failed?.error ?? '', /Retry/);
  store.setCharacterAvatar = set;
  const applied = await models.act({ type: 'use' });
  assert.equal(applied?.wearing, model.slug);
  assert.equal((await store.getCharacter(character.id))?.avatar, model.slug);
  assert.deepEqual(actions, ['put', 'cancel', 'put', 'save']);
  models.close();
});

test('confirmed deletion lists archived users and retries cleanup without replacing a newer model', async (t) => {
  const { models, model, store, character, notices, library, cleanup, core, folder } = await panel(t);
  await models.act({ type: 'pick' });
  await models.act({ type: 'upload', permitted: true });
  await models.act({ type: 'use' });
  const archived = await addPreset(store, 'hina');
  await store.setCharacterAvatar(archived.id, model.slug);
  await store.archiveCharacter(archived.id);
  const set = store.setCharacterAvatar.bind(store);
  store.setCharacterAvatar = async () => { throw new Error('offline'); };
  const failed = await models.act({ type: 'delete' });
  assert.match(failed?.error ?? '', /incomplete/);
  assert.deepEqual(notices, [['Ayaka', 'Hina (archived)']]);
  store.setCharacterAvatar = set;
  await set(character.id, 'changed');
  assert.equal(await new ModelCleanup(folder, 'another').resume(core, library), false);
  assert.equal(await cleanup.resume(core, library), true);
  assert.equal((await store.getCharacter(character.id))?.avatar, 'changed');
  assert.equal((await store.getCharacter(archived.id, { includeArchived: true }))?.avatar, 'ayaka');
  assert.equal(await cleanup.resume(core, library), false);
  models.close();
});

test('an older Worker still serves public models and only their tuning can be requested', async (t) => {
  const { core, library, model } = await panel(t);
  const paths: string[] = [];
  core.worker.avatars.catalog = async () => { throw new WorkerError('not_found', 'older Worker'); };
  core.worker.pro2d = async (_method, path) => {
    paths.push(path);
    return { avatars: [{ slug: 'public', model_path: '/public/model.json', asset_hash: 'hash' }] };
  };
  const catalog = await desktopCatalog(core, library);
  assert.deepEqual(catalog.imports, []);
  assert.deepEqual(catalog.models.map((m) => m.slug), ['ayaka', 'public']);
  await desktopTuning(core, { ...model, actions: ['tune'], format: 'pro2d' });
  await desktopTuning(core, catalog.models[0]);
  await desktopTuning(core, catalog.models[1]);
  assert.deepEqual(paths, ['/v1/pro2d/avatars', '/v1/pro2d/avatars/public/tuning']);
});

test('closing a panel during upload aborts the transfer and a late result cannot become a preview', async (t) => {
  const { core, models, actions } = await panel(t);
  await models.act({ type: 'pick' });
  let start!: () => void;
  const started = new Promise<void>((resolve) => { start = resolve; });
  let done!: () => void;
  const wait = new Promise<void>((resolve) => { done = resolve; });
  const put = core.worker.avatars.put;
  core.worker.avatars.put = async (id, file, signal) => {
    start();
    await wait;
    assert.equal(signal?.aborted, true);
    return put(id, file, signal);
  };
  const pending = models.act({ type: 'upload', permitted: true });
  await started;
  models.close();
  done();
  assert.equal(await pending, null);
  assert.deepEqual(actions, ['put', 'cancel']);
});
