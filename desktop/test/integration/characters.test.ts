import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { MemoryStore } from '../../../engine/core/testing/memoryStore.ts';
import { addPreset, type Core } from '../../shared/index.ts';
import { Companion, type CompanionDeps, type CompanionView } from '../../src/main/companion';
import { type Drawing, OverlayFace } from '../../src/renderer/overlayFace';
import type { AvatarDetail } from '../../../engine/core/contract/avatars.ts';

function desk(overrides: Partial<CompanionDeps> = {}) {
  const store = new MemoryStore();
  const notices: string[] = [];
  const views: CompanionView[] = [];
  const requests: string[] = [];
  const companion = new Companion({
    token: async () => null,
    supabase: null,
    onView: (view) => views.push(view),
    onWriting: () => undefined,
    onSaid: () => undefined,
    voiceOn: () => false,
    idleSeconds: () => 0,
    visible: () => true,
    sayInTalk: () => null,
    notify: () => undefined,
    extraContext: () => [],
    captureScreen: async () => null,
    notice: (message) => notices.push(message),
    ...overrides,
  });
  companion.core = {
    store,
    worker: { pro2d: async (_method: string, path: string) => { requests.push(path); return null; } },
  } as unknown as Core;
  return { store, companion, notices, requests, view: () => views.at(-1)! };
}

test('sign-in uses the saved avatar, voice and conversation, including a later change of face on the same character', async () => {
  const { store, companion, view, requests } = desk();
  const hina = await addPreset(store, 'hina');
  await store.updateProfile({ activeCharacterId: hina.id });
  await store.addMessage(hina.id, { role: 'user', content: 'For Hina' });
  await companion.chooseCharacter();
  assert.equal(view().characterId, hina.id);
  assert.equal(view().character, 'Hina');
  assert.equal(companion.voice, hina.voice);
  const model = view().model!;
  assert.match(model, /^app:\/\/stage\/avatar\/.+\/model\.json$/);
  companion.push();
  assert.equal(view().model, model);
  await companion.avatars.serve(new Request(model));
  assert.deepEqual(requests, ['/v1/pro2d/avatars/hina/versions']);
  assert.deepEqual((await companion.history()).map((line) => line.text), ['For Hina']);
  await store.setCharacterAvatar(hina.id, 'ayaka');
  await companion.chooseCharacter(hina.id);
  assert.equal(view().model, null);
  assert.equal(view().character, 'Hina');
  assert.equal((await companion.avatars.serve(new Request(model))).status, 404);
  companion.stop();
});

test('the picker lists custom characters, omits archived presets, and saves a new preset once for the next sign-in', async () => {
  let resets = 0;
  const { store, companion, view } = desk({ onCharacterChanged: () => resets++ });
  const mine = await store.createCharacter({ name: 'Mine', avatar: 'custom', voice: 'noelle', personality: 'Helpful.' });
  const archived = await addPreset(store, 'rei');
  await store.archiveCharacter(archived.id);
  await store.addMessage(mine.id, { role: 'user', content: 'Private' });
  await companion.chooseCharacter();
  const core = companion.core;
  const choices = await companion.characterChoices();
  assert.ok(choices.some((choice) => choice.id === mine.id));
  assert.ok(!choices.some((choice) => choice.name === 'Rei'));
  const picked = choices.find((choice) => choice.name === 'Ayaka')!;
  await companion.chooseCharacter(picked.id);
  const id = view().characterId!;
  assert.equal(view().character, 'Ayaka');
  assert.equal(view().model, null);
  assert.equal(companion.voice, 'noelle');
  assert.equal((await store.getProfile()).activeCharacterId, id);
  assert.deepEqual(await companion.history(), []);
  assert.equal(companion.core, core);
  assert.equal(resets, 1);
  assert.deepEqual((await companion.characterChoices()).filter((c) => c.name === 'Ayaka'), [{ id, name: 'Ayaka' }]);
  await companion.chooseCharacter(mine.id);
  assert.equal(companion.voice, 'noelle');
  assert.ok(view().model);
  assert.equal((await companion.history())[0].text, 'Private');
  assert.equal(resets, 2);
  companion.stop();
});

test('a rejected or unconfirmed profile write keeps the current voice, model and chat intact', async () => {
  const { store, companion, view, notices } = desk();
  const original = await addPreset(store, 'hina');
  const next = await addPreset(store, 'ayaka');
  await companion.chooseCharacter(original.id);
  const before = view();
  store.updateProfile = async () => store.getProfile();
  await companion.chooseCharacter(next.id);
  assert.deepEqual(view(), before);
  store.updateProfile = async () => { throw new Error('offline'); };
  await companion.chooseCharacter(next.id);
  assert.deepEqual(view(), before);
  assert.equal(companion.voice, original.voice);
  assert.equal(notices.length, 2);
  companion.stop();
});

test('calls and in-flight saves prevent conflicting switches, and a late profile answer cannot restore a signed-out character', async () => {
  let onCall = false;
  const { store, companion, view, notices } = desk({ inCall: () => onCall });
  const first = await addPreset(store, 'ayaka');
  const next = await addPreset(store, 'hina');
  await companion.chooseCharacter(first.id);
  onCall = true;
  await companion.chooseCharacter(next.id);
  assert.match(notices.at(-1)!, /live talk/);
  assert.equal(view().characterId, first.id);
  onCall = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const save = store.updateProfile.bind(store);
  let saves = 0;
  store.updateProfile = async (changes) => { saves++; await gate; return save(changes); };
  const pending = companion.chooseCharacter(next.id);
  await companion.chooseCharacter(first.id);
  assert.ok(view().switching && view().busy);
  assert.equal(view().characterId, first.id);
  assert.equal(saves, 1);
  companion.stop();
  release();
  await pending;
  assert.equal(view().signedIn, false);
  assert.equal(view().characterId, null);
  assert.equal(view().model, null);
  assert.equal(view().switching, false);
});

test('switching discards a late history page and screen description from the previous character', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { store, companion } = desk({
    captureScreen: async () => 'picture',
    see: async () => { await gate; return 'Old conversation'; },
  });
  const first = await addPreset(store, 'ayaka');
  await store.addMessage(first.id, { role: 'user', content: 'Old message' });
  await companion.chooseCharacter(first.id);
  const recent = store.recentMessages.bind(store);
  store.recentMessages = async (...args) => { await gate; return recent(...args); };
  const history = companion.history();
  const look = companion.look('');
  await companion.chooseCharacter('preset:hina');
  release();
  assert.deepEqual(await history, []);
  assert.equal(await look, '');
  companion.stop();
});

test('the overlay stays hidden until the requested face is ready and ignores late loads and failures', () => {
  const loads: (string | null)[] = [];
  const states: Drawing[] = [];
  const face = new OverlayFace(({ url }) => loads.push(url), (state) => states.push(state), () => assert.fail());
  face.pageReady();
  assert.deepEqual(loads, []);
  face.select(null);
  face.said({ type: 'loaded', renderer: 'pro2d', url: null });
  assert.equal(states.at(-1), 'ready');
  face.select('old');
  face.select('new');
  face.select('new');
  face.said({ type: 'loaded', renderer: 'pro2d', url: 'old' });
  face.said({ type: 'error', message: 'late', url: 'old' });
  assert.equal(states.at(-1), 'loading');
  face.said({ type: 'loaded', renderer: 'pro2d', url: 'new' });
  assert.equal(states.at(-1), 'ready');
  face.select(undefined);
  face.said({ type: 'loaded', renderer: 'pro2d', url: 'new' });
  assert.equal(states.at(-1), 'loading');
  assert.deepEqual(loads, [null, 'old', 'new']);
});

test('a failed avatar never requests Alya, and retry and page restart load the same saved face', () => {
  const loads: (string | null)[] = [];
  const states: Drawing[] = [];
  let reloads = 0;
  const face = new OverlayFace(({ url }) => loads.push(url), (state) => states.push(state), () => reloads++);
  face.select('tohru');
  face.pageReady();
  face.said({ type: 'error', message: 'missing', url: 'tohru' });
  face.said({ type: 'loaded', renderer: 'pro2d', url: null });
  assert.equal(states.at(-1), 'failed');
  assert.deepEqual(loads, ['tohru']);
  face.retry();
  assert.equal(states.at(-1), 'loading');
  face.said({ type: 'loaded', renderer: 'pro2d', url: 'tohru' });
  assert.equal(states.at(-1), 'ready');
  face.pageReady();
  assert.deepEqual(loads, ['tohru', 'tohru', 'tohru']);
  face.said({ type: 'error', message: 'offline', url: 'tohru' });
  face.pageReady();
  assert.equal(loads.length, 4);
  face.select(null);
  face.said({ type: 'error', message: 'graphics reset', url: null });
  face.retry();
  assert.equal(reloads, 1);
  face.pageReady();
  assert.deepEqual(loads.slice(-2), [null, null]);
});

test('saved private models follow changes on another device, keep the same stage URL on remapping and withhold disabled extras', async () => {
  let speaking = false;
  const { store, companion, view } = desk({ speaking: () => speaking });
  const slug = 'u_' + 'c'.repeat(32);
  const model: AvatarDetail = {
    slug, source: 'uploaded', format: 'vrm', revision: 'asset1', size: 3,
    actions: ['preview', 'apply'], name: 'Personal', mappingRevision: 0,
  };
  Object.assign(companion.core!.worker, { avatars: {
    catalog: async () => ({ models: [model], imports: [] }),
    detail: async () => ({ ...model }),
  } });
  const original = await addPreset(store, 'ayaka');
  await store.setExpressionsOff(original.id, ['blush']);
  await companion.chooseCharacter(original.id);
  const before = view();
  assert.equal(before.model, null);
  await store.setCharacterAvatar(original.id, slug);
  speaking = true;
  await companion.refreshModel();
  assert.equal(view().model, before.model);
  speaking = false;
  await companion.refreshModel();
  const url = view().model;
  assert.match(url!, /\/package$/);
  assert.equal(view().asset?.format, 'vrm');
  companion.drawn(url, 0, [{ id: 'wink', label: 'Unknown words', talkStyle: 'sad' }, { id: 'blush' }, { id: 'hat' }]);
  assert.deepEqual(companion.expressions, [{ id: 'wink', label: 'Wink' }]);
  model.mappingRevision++;
  await companion.refreshModel();
  assert.equal(view().model, url);
  assert.equal(view().asset?.mappingRevision, 1);
  companion.drawn(url, 0, [{ id: 'wink' }]);
  assert.deepEqual(companion.expressions, []);
  model.revision = 'asset2';
  await companion.refreshModel();
  assert.notEqual(view().model, url);
  assert.equal(view().characterId, original.id);
  assert.equal(companion.voice, original.voice);
  companion.stop();
});

test('desktop rejects stale load identifiers and reports unsupported models without substituting another avatar', () => {
  const states: Drawing[] = [];
  const loads: import('../../../engine/lib/stageFace.ts').LoadWord[] = [];
  const face = new OverlayFace((word) => loads.push(word), (state) => states.push(state), () => assert.fail());
  face.pageReady(['pro2d', 'vrm']);
  const asset = { format: 'vrm' as const, revision: 'version', packaged: true, mappingRevision: 0, mapping: null };
  face.select('url', { ...asset, format: 'live2d' });
  assert.equal(states.at(-1), 'failed');
  assert.equal(loads.length, 0);
  face.select('vrm', asset);
  const first = loads.at(-1)!;
  face.said({ type: 'error', loadId: first.loadId, message: 'offline', url: first.url });
  face.retry();
  const retry = loads.at(-1)!;
  assert.notEqual(retry.loadId, first.loadId);
  face.said({ type: 'loaded', loadId: first.loadId, renderer: 'vrm', url: first.url });
  assert.equal(states.at(-1), 'loading');
  face.said({ type: 'loaded', loadId: retry.loadId, renderer: 'vrm', url: retry.url });
  assert.equal(states.at(-1), 'ready');
});

test('a mapping changed during a slow load is reapplied when the rig can accept it', () => {
  let id: number | undefined;
  const commands: Record<string, unknown>[] = [];
  const face = new OverlayFace((word) => { id = word.loadId; }, () => {}, () => assert.fail(), (word) => commands.push(word));
  face.pageReady(['vrm']);
  const asset = { format: 'vrm' as const, revision: 'immutable', packaged: true, mappingRevision: 1, mapping: null };
  face.select('opaque', asset);
  face.select('opaque', { ...asset, mappingRevision: 2 });
  const remaps = () => commands.filter((c) => c.type === 'mapping');
  assert.equal(remaps().length, 0);
  face.said({ type: 'loaded', loadId: id, renderer: 'vrm', url: 'opaque' });
  assert.deepEqual(remaps(), [{ type: 'mapping', loadId: id, mapping: null }]);
  face.said({ type: 'loaded', loadId: id, renderer: 'vrm', url: 'opaque' });
  assert.equal(remaps().length, 1);
});

test('an explicit local selection supersedes a delayed refresh without another catalog lookup', async () => {
  const { store, companion, view } = desk();
  const character = await addPreset(store, 'ayaka');
  const model: AvatarDetail = {
    slug: 'u_' + 'f'.repeat(32), format: 'vrm', size: 10, name: 'New face', source: 'uploaded',
    actions: ['apply'], mappingRevision: 0, revision: 'rev',
  };
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  Object.assign(companion.core!.worker, { avatars: { catalog: async () => { await wait; return { models: [], imports: [] }; } } });
  await companion.chooseCharacter(character.id);
  const stale = companion.refreshModel();
  const next = await store.setCharacterAvatar(character.id, model.slug);
  companion.applied(next!, model);
  assert.equal(view().asset?.format, 'vrm');
  const chosen = view().model;
  release();
  await stale;
  assert.equal(view().model, chosen);
  assert.equal(view().characterId, character.id);
  companion.stop();
});

test('OverlayFace accepts placeholder renderer for built-in fallback while still rejecting it for real model URLs', () => {
  const states: Drawing[] = [];
  const loads: import('../../../engine/lib/stageFace.ts').LoadWord[] = [];
  const face = new OverlayFace((word) => loads.push(word), (state) => states.push(state), () => assert.fail());
  face.pageReady(['pro2d', 'vrm']);

  face.select(null);
  const builtInLoad = loads.at(-1)!;
  face.said({ type: 'loaded', loadId: builtInLoad.loadId, renderer: 'placeholder', url: null });
  assert.equal(states.at(-1), 'ready');

  face.select('app://stage/avatar/test/model.json', {
    format: 'pro2d', revision: 'rev1', packaged: false, mappingRevision: 0, mapping: null,
  });
  const realLoad = loads.at(-1)!;
  face.said({ type: 'loaded', loadId: realLoad.loadId, renderer: 'placeholder', url: realLoad.url });
  assert.equal(states.at(-1), 'failed');
});

test('open-source Companion serves cached starter folders directly for Ayaka and falls back to Worker when uncached', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'heysimp-companion-starter-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ayakaDir = path.join(root, 'ayaka');
  mkdirSync(path.join(ayakaDir, 'layers'), { recursive: true });
  writeFileSync(path.join(ayakaDir, 'model.json'), JSON.stringify({ assetHash: '3f9df1017751' }));

  const { store, companion, view, requests } = desk({
    builtInAvailable: false,
    starterFolder: (slug) => (slug === 'ayaka' ? ayakaDir : null),
  });
  const ayaka = await addPreset(store, 'ayaka');
  await companion.chooseCharacter(ayaka.id);
  const localUrl = view().model!;
  assert.match(localUrl, /^app:\/\/stage\/avatar\/.+\/model\.json$/);
  const res = await companion.avatars.serve(new Request(localUrl));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { assetHash: '3f9df1017751' });
  assert.deepEqual(requests, []);

  // Uncached starter falls back to Worker lookup instead of returning null.
  const hina = await addPreset(store, 'hina');
  await companion.chooseCharacter(hina.id);
  const hinaUrl = view().model!;
  assert.match(hinaUrl, /^app:\/\/stage\/avatar\/.+\/model\.json$/);
  await companion.avatars.serve(new Request(hinaUrl));
  assert.deepEqual(requests, ['/v1/pro2d/avatars/hina/versions']);
  companion.stop();
});
