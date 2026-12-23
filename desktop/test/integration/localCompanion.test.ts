import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

import type { OverlayView } from '../../src/lib/ipc.ts';
import {
  defaultLocalCharacters,
  isStarterBody,
  LocalModelProblem,
  STARTER_BODIES,
} from '../../src/lib/localStore.ts';
import { blankDraft, renderPersona } from '../../src/lib/studio.ts';
import { AvatarAssets } from '../../src/main/avatarAssets.ts';
import { lightVoice } from '../../src/main/lightVoices.ts';
import {
  LocalCompanion,
  type LocalChatMessage,
  type LocalCompanionDeps,
  type LocalSaid,
  type LocalSaidChunk,
} from '../../src/main/localCompanion.ts';

function makeTempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function setup(
  t: TestContext,
  overrides: Partial<LocalCompanionDeps> = {},
) {
  const folder = overrides.folder ?? makeTempDir(t, 'heysimp-local-');
  const views: OverlayView[] = [];
  const writings: string[] = [];
  const said: LocalSaid[] = [];
  const spoken: { text: string; voice: string }[] = [];
  const prompts: LocalChatMessage[][] = [];
  const instances: LocalCompanion[] = [];

  function open(extra: Partial<LocalCompanionDeps> = {}): LocalCompanion {
    const companion = new LocalCompanion({
      folder,
      replyStream: async (messages, onDelta) => {
        prompts.push(messages);
        onDelta('[happy] Hello ');
        onDelta('there!');
        return '[happy] Hello there!';
      },
      speak: async (sentence, voiceId) => {
        spoken.push({ text: sentence, voice: voiceId });
        return Buffer.from(`audio:${voiceId}:${sentence}`).toString('base64');
      },
      onView: (view) => views.push(view),
      onWriting: (text) => writings.push(text),
      onSaid: (line) => said.push(line),
      ...overrides,
      ...extra,
    });
    instances.push(companion);
    return companion;
  }

  t.after(() => {
    for (const instance of instances) instance.close();
  });

  return { folder, open, views, writings, said, spoken, prompts };
}

test('seeds all 5 starter bodies and presets with Ayaka active by default', (t) => {
  assert.deepEqual(
    STARTER_BODIES.map((b) => b.slug),
    ['ayaka', 'hina', 'rin', 'yui', 'rei'],
  );
  assert.equal(STARTER_BODIES[0]?.builtin, true);
  assert.ok(STARTER_BODIES.slice(1).every((b) => b.builtin === false));
  for (const slug of ['ayaka', 'hina', 'rin', 'yui', 'rei']) {
    assert.equal(isStarterBody(slug), true);
  }
  for (const slug of ['alya', 'amber', 'nova', 'u_1234', '']) {
    assert.equal(isStarterBody(slug), false);
  }

  const seeded = defaultLocalCharacters('2026-12-16T00:00:00.000Z');
  assert.equal(seeded.length, 5);
  assert.equal(seeded[0]?.id, 'ayaka');
  assert.deepEqual(
    seeded.map((c) => c.id),
    ['ayaka', 'hina', 'rin', 'yui', 'rei'],
  );

  const { open } = setup(t);
  const companion = open();
  assert.equal(companion.characterId, 'ayaka');
  assert.equal(companion.characterName, 'Ayaka');
  assert.equal(companion.activeCharacter.avatar, 'ayaka');
  assert.equal(companion.view().signedIn, true);
  assert.equal(companion.view().model, null);
  assert.equal(companion.view().busy, false);

  // Switching to a starter without an extracted Pro2D folder on disk stays on built-in stage (null).
  companion.chooseCharacter('hina');
  assert.equal(companion.characterId, 'hina');
  assert.equal(companion.activeCharacter.avatar, 'hina');
  assert.equal(companion.view().model, null);
  assert.equal(companion.view().error, '');
});

test('serves extracted local starter Pro2D folders safely and blocks path traversal', async (t) => {
  const root = makeTempDir(t, 'heysimp-starters-');
  const startersDir = path.join(root, 'starters');
  const hinaDir = path.join(startersDir, 'hina');
  const subDir = path.join(hinaDir, 'layers', 'v6_mv');
  mkdirSync(subDir, { recursive: true });
  writeFileSync(path.join(hinaDir, 'model.json'), JSON.stringify({ name: 'Hina', version: 1 }));
  writeFileSync(path.join(hinaDir, 'layers', 'face.png'), Uint8Array.of(137, 80, 78, 71));
  writeFileSync(path.join(subDir, 'hair.webp'), Uint8Array.of(82, 73, 70, 70));
  writeFileSync(path.join(startersDir, 'secret.txt'), 'private');

  const { open } = setup(t, { folder: path.join(root, 'local'), startersDir });
  const companion = open();
  assert.equal(companion.view().model, null);

  companion.chooseCharacter('hina');
  const modelUrl = companion.view().model;
  assert.ok(modelUrl);
  assert.match(modelUrl, /^app:\/\/stage\/avatar\/[a-f0-9-]+\/model\.json$/);
  assert.equal(companion.view().asset?.format, 'pro2d');
  assert.equal(companion.view().asset?.packaged, false);
  assert.equal(companion.avatars.owns(modelUrl), true);

  const modelRes = await companion.avatars.serve(new Request(modelUrl));
  assert.equal(modelRes.status, 200);
  assert.equal(modelRes.headers.get('Content-Type'), 'application/json');
  assert.equal(modelRes.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await modelRes.json(), { name: 'Hina', version: 1 });

  const pngRes = await companion.avatars.serve(new Request(new URL('layers/face.png?v=abc', modelUrl)));
  assert.equal(pngRes.status, 200);
  assert.equal(pngRes.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(new Uint8Array(await pngRes.arrayBuffer()), Uint8Array.of(137, 80, 78, 71));

  const webpRes = await companion.avatars.serve(new Request(new URL('layers/v6_mv/hair.webp', modelUrl)));
  assert.equal(webpRes.status, 200);
  assert.equal(webpRes.headers.get('Content-Type'), 'image/webp');
  assert.deepEqual(new Uint8Array(await webpRes.arrayBuffer()), Uint8Array.of(82, 73, 70, 70));

  for (const bad of [
    '../secret.txt',
    'layers/../face.png',
    'layers/%2e%2e%2fmodel.json',
    'layers/..%5cmodel.json',
    'layers/%2e%2e/secret.txt',
    'layers/%2Fface.png',
    'layers/.hidden.png',
    'layers/script.js',
    'other.json',
  ]) {
    const res = await companion.avatars.serve(new Request(new URL(bad, modelUrl)));
    assert.equal(res.status, 404, `expected 404 for ${bad}`);
  }
  assert.equal((await companion.avatars.serve(new Request(modelUrl, { method: 'POST' }))).status, 404);
});

test('creates, switches, edits, archives local characters and persists across restarts', (t) => {
  const changed: string[] = [];
  const { open } = setup(t, { onCharacterChanged: (c) => changed.push(c.id) });
  const first = open();

  const studio = blankDraft('Kira', 'Sharp, playful detective who notices every detail.');
  studio.look = 'Luna';
  studio.traits = ['Witty', 'Curious'];
  studio.switches.concise = true;

  const created = first.createCharacter({
    name: 'Kira',
    personality: renderPersona(studio),
    avatar: 'yui',
    voice: 'eve',
    studio,
  });
  assert.equal(created.name, 'Kira');
  assert.equal(created.avatar, 'yui');
  assert.equal(created.voice, 'eve');
  assert.deepEqual(created.studio, studio);

  first.chooseCharacter(created.id);
  assert.equal(first.characterId, created.id);
  assert.deepEqual(changed, [created.id]);

  const edited = first.updateCharacter(created.id, {
    name: 'Kira Noir',
    tagline: 'Midnight sleuth',
    speakingStyle: 'Crisp, dry one-liners.',
  });
  assert.equal(edited.name, 'Kira Noir');
  assert.equal(edited.tagline, 'Midnight sleuth');
  assert.equal(first.characterName, 'Kira Noir');
  assert.equal(first.characterPersona.speakingStyle, 'Crisp, dry one-liners.');

  // Archiving the active character switches back to Ayaka.
  first.archiveCharacter(created.id, true);
  assert.equal(first.characterId, 'ayaka');
  assert.equal(first.listCharacters().some((c) => c.id === created.id), false);
  assert.equal(first.listCharacters(true).find((c) => c.id === created.id)?.archived, true);
  assert.throws(() => first.chooseCharacter(created.id));

  // Unarchive and select again, then archive a different preset to verify persistence of both.
  first.archiveCharacter(created.id, false);
  first.chooseCharacter(created.id);
  first.archiveCharacter('rei', true);
  first.close();

  const reopened = open();
  assert.equal(reopened.characterId, created.id);
  assert.equal(reopened.characterName, 'Kira Noir');
  assert.equal(reopened.activeCharacter.tagline, 'Midnight sleuth');
  assert.equal(reopened.activeCharacter.avatar, 'yui');
  assert.deepEqual(reopened.activeCharacter.studio, studio);
  assert.equal(reopened.listCharacters().some((c) => c.id === 'rei'), false);
  assert.equal(reopened.listCharacters(true).find((c) => c.id === 'rei')?.archived, true);

  // Refuses to archive the last remaining active character.
  for (const c of reopened.listCharacters()) {
    if (c.id !== 'ayaka') reopened.archiveCharacter(c.id, true);
  }
  assert.equal(reopened.listCharacters().length, 1);
  assert.throws(() => reopened.archiveCharacter('ayaka', true));
});

test('imports .vrm and .zip local models, serves via selectLocalPackage, renames, and retires wearers on delete', async (t) => {
  const drop = makeTempDir(t, 'heysimp-drop-');
  const vrmSource = path.join(drop, 'Silver Knight.vrm');
  const zipSource = path.join(drop, 'Custom Rig.zip');
  const badPng = path.join(drop, 'photo.png');
  const emptyVrm = path.join(drop, 'empty.vrm');
  const vrmBytes = Uint8Array.of(0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00);
  const zipBytes = Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00);
  writeFileSync(vrmSource, vrmBytes);
  writeFileSync(zipSource, zipBytes);
  writeFileSync(badPng, Uint8Array.of(1, 2, 3));
  writeFileSync(emptyVrm, Uint8Array.of());

  const { folder, open } = setup(t);
  const companion = open();

  await assert.rejects(() => companion.importModel(badPng), LocalModelProblem);
  await assert.rejects(() => companion.importModel(emptyVrm), LocalModelProblem);

  const vrm = await companion.importModel(vrmSource);
  assert.equal(vrm.name, 'Silver Knight');
  assert.equal(vrm.format, 'vrm');
  assert.equal(vrm.size, vrmBytes.byteLength);
  assert.match(vrm.slug, /^u_[a-f0-9]{32}$/);

  const zip = await companion.importModel(zipSource);
  assert.equal(zip.name, 'Custom Rig');
  assert.equal(zip.format, 'pro2d');
  assert.equal(zip.size, zipBytes.byteLength);
  assert.equal(companion.listModels().length, 2);

  // Wear the imported VRM on Ayaka (active) and on Hina (archived) to test retirement of both.
  companion.updateCharacter('ayaka', { avatar: vrm.slug });
  companion.updateCharacter('hina', { avatar: vrm.slug });
  companion.archiveCharacter('hina', true);

  const view = companion.view();
  assert.ok(view.model);
  assert.match(view.model, /^app:\/\/stage\/avatar\/[a-f0-9-]+\/package$/);
  assert.deepEqual(view.asset, {
    format: 'vrm',
    revision: vrm.revision,
    packaged: true,
    mappingRevision: 0,
    mapping: null,
  });
  assert.equal(companion.avatars.owns(view.model), true);

  const served = await companion.avatars.serve(new Request(view.model));
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('Content-Type'), 'application/octet-stream');
  assert.equal(served.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(served.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()), vrmBytes);

  // Rejects query strings, subpaths, non-GET, and wrong origins.
  for (const bad of [
    new Request(view.model + '?v=1'),
    new Request(view.model + '/model.json'),
    new Request(view.model.replace('app://stage/', 'app://overlay/')),
    new Request(view.model, { method: 'POST' }),
  ]) {
    assert.equal((await companion.avatars.serve(bad)).status, 404);
  }

  // Direct AvatarAssets.selectLocalPackage works for .zip packages and clears cleanly.
  const directAssets = new AvatarAssets();
  const zipPath = companion.modelFilePath(zip.slug)!;
  const zipUrl = directAssets.selectLocalPackage(zipPath, 'pro2d');
  const zipRes = await directAssets.serve(new Request(zipUrl));
  assert.equal(zipRes.status, 200);
  assert.deepEqual(new Uint8Array(await zipRes.arrayBuffer()), zipBytes);
  directAssets.clear();
  assert.equal((await directAssets.serve(new Request(zipUrl))).status, 404);

  // Rename persists across restart and rejects blank / overlong names.
  const renamed = companion.renameModel(vrm.slug, 'Silver Paladin');
  assert.equal(renamed.name, 'Silver Paladin');
  assert.throws(() => companion.renameModel(vrm.slug, '   '), LocalModelProblem);
  assert.throws(() => companion.renameModel(vrm.slug, 'x'.repeat(65)), LocalModelProblem);

  const storedFile = path.join(folder, 'models', vrm.filename);
  assert.equal(existsSync(storedFile), true);
  companion.close();

  const reopened = open();
  assert.equal(reopened.listModels().find((m) => m.slug === vrm.slug)?.name, 'Silver Paladin');
  assert.equal(reopened.activeCharacter.avatar, vrm.slug);
  assert.match(reopened.view().model ?? '', /^app:\/\/stage\/avatar\/[a-f0-9-]+\/package$/);

  // Deleting retires both active and archived wearers back to Ayaka and removes file from disk.
  assert.equal(reopened.deleteModel('nonexistent'), false);
  assert.equal(reopened.deleteModel(vrm.slug), true);
  assert.equal(existsSync(storedFile), false);
  assert.equal(reopened.listModels().some((m) => m.slug === vrm.slug), false);
  assert.equal(reopened.activeCharacter.avatar, 'ayaka');
  assert.equal(reopened.view().model, null);
  assert.equal(reopened.view().asset, undefined);
  assert.equal(reopened.listCharacters(true).find((c) => c.id === 'hina')?.avatar, 'ayaka');

  // Importing .pro2d archives and unpacked Pro2D folders (`model.json` + layers) both work and serve cleanly.
  const pro2dFile = path.join(drop, 'Sakura.pro2d');
  writeFileSync(pro2dFile, zipBytes);
  const pro2dRec = await reopened.importModel(pro2dFile);
  assert.equal(pro2dRec.format, 'pro2d');
  assert.equal(pro2dRec.name, 'Sakura');

  const unpackedDir = path.join(drop, 'Mika 2D');
  mkdirSync(path.join(unpackedDir, 'layers'), { recursive: true });
  writeFileSync(path.join(unpackedDir, 'model.json'), JSON.stringify({ meshes: [{ texture: 'face.png' }] }));
  writeFileSync(path.join(unpackedDir, 'layers', 'face.png'), Uint8Array.of(137, 80, 78, 71));
  const folderRec = await reopened.importModel(path.join(unpackedDir, 'model.json'));
  assert.equal(folderRec.format, 'pro2d');
  assert.equal(folderRec.storage, 'folder');
  assert.equal(folderRec.name, 'Mika 2D');

  reopened.updateCharacter('ayaka', { avatar: folderRec.slug });
  const folderUrl = reopened.view().model;
  assert.ok(folderUrl);
  assert.match(folderUrl, /^app:\/\/stage\/avatar\/[a-f0-9-]+\/model\.json$/);
  assert.equal(reopened.view().asset?.packaged, false);
  assert.equal((await reopened.avatars.serve(new Request(new URL('layers/face.png', folderUrl)))).status, 200);
  assert.equal(reopened.deleteModel(folderRec.slug), true);
});

test('a fresh install starts with Pocket 18M voices and writes them down', (t) => {
  const { open, folder } = setup(t);
  const companion = open();
  assert.deepEqual(companion.listCharacters().map((c) => c.voice), STARTER_BODIES.map((b) => b.pocketVoice));
  assert.ok(STARTER_BODIES.every((b) => lightVoice(b.pocketVoice)));
  assert.equal(companion.createCharacter({ name: 'Mika', personality: 'Kind.' }).voice, 'pocket18m-fantine');
  const file = path.join(folder, 'characters.json');
  assert.ok(existsSync(file));
  companion.close();
  assert.equal(open().listCharacters().find((c) => c.id === 'hina')?.voice, 'pocket18m-eve');
});

test('an upgrade keeps the voices, characters and chats that were there', async (t) => {
  const { open, folder } = setup(t);
  const first = open();
  await first.say('Hey Ayaka!');
  first.updateCharacter('hina', { voice: 'jane' });
  first.close();
  // Before 0.5.28, a voice was only in the file once a character had been changed.
  const file = path.join(folder, 'characters.json');
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { characters: { id: string; voice?: string }[] };
  for (const c of saved.characters) if (c.id !== 'hina') c.voice = 'marius';
  delete saved.characters.find((c) => c.id === 'rin')!.voice;
  writeFileSync(file, JSON.stringify(saved));
  const upgraded = open();
  const voices = Object.fromEntries(upgraded.listCharacters().map((c) => [c.id, c.voice]));
  assert.deepEqual(voices, { ayaka: 'marius', hina: 'jane', rin: 'fantine', yui: 'marius', rei: 'marius' });
  assert.equal(upgraded.history()[0]?.text, 'Hey Ayaka!');
  upgraded.close();

  // An install that was used without ever changing a character has chats and no characters file.
  rmSync(file);
  assert.deepEqual(open().listCharacters().map((c) => c.voice), ['fantine', 'eve', 'jane', 'alba', 'anna']);
});

test('a characters file that cannot be read is left as it is', (t) => {
  const { open, folder } = setup(t);
  const file = path.join(folder, 'characters.json');
  writeFileSync(file, '{"characters": [{"id": "ayaka", "na');
  assert.equal(open().characterId, 'ayaka');
  assert.equal(readFileSync(file, 'utf8'), '{"characters": [{"id": "ayaka", "na');
});

test('say() streams deltas, saves persistent paginated history, speaks audio, and hush() aborts mid-reply', async (t) => {
  const { open, views, writings, said, spoken, prompts } = setup(t);
  const companion = open();

  await companion.say('Hey Ayaka!');

  assert.deepEqual(writings, ['Hello ', 'Hello there!']);
  assert.equal(said.length, 1);
  assert.equal(said[0]?.text, 'Hello there!');
  assert.equal(said[0]?.emotion, 'happy');
  assert.equal(said[0]?.audio, Buffer.from('audio:pocket18m-fantine:Hello there!').toString('base64'));
  assert.deepEqual(spoken, [{ text: 'Hello there!', voice: 'pocket18m-fantine' }]);
  assert.equal(views.some((v) => v.busy), true);
  assert.equal(views.at(-1)?.busy, false);

  const history1 = companion.history();
  assert.equal(history1.length, 2);
  assert.equal(history1[0]?.who, 'you');
  assert.equal(history1[0]?.text, 'Hey Ayaka!');
  assert.equal(history1[1]?.who, 'her');
  assert.equal(history1[1]?.text, 'Hello there!');

  // Second turn sees prior conversation in prompt and persists across restart.
  await companion.say('How are you?');
  assert.equal(prompts.length, 2);
  assert.equal(prompts[1]?.[0]?.role, 'system');
  assert.deepEqual(
    prompts[1]?.slice(1).map((m) => `${m.role}:${m.content}`),
    ['user:Hey Ayaka!', 'assistant:Hello there!', 'user:How are you?'],
  );

  // Pagination: latest 2 lines, then older 2 lines before them.
  const latest = companion.history(undefined, 2);
  assert.equal(latest.length, 2);
  assert.equal(latest[0]?.text, 'How are you?');
  const older = companion.history(latest[0]?.id, 2);
  assert.equal(older.length, 2);
  assert.equal(older[0]?.text, 'Hey Ayaka!');
  assert.equal(older[1]?.text, 'Hello there!');
  companion.close();

  const reopened = open();
  assert.equal(reopened.history().length, 4);

  // Focus Mode replies speak through the overlay without writing general chat history.
  const spokeFocus = await reopened.speakFocusReply('Buy Brann now!', 'excited');
  assert.equal(spokeFocus, true);
  assert.equal(said.at(-1)?.text, 'Buy Brann now!');
  assert.equal(said.at(-1)?.emotion, 'excited');
  assert.ok((said.at(-1)?.audio ?? '').length > 0);
  const silentFocus = await reopened.speakFocusReply('Quiet tip', 'thinking', { aloud: false });
  assert.equal(silentFocus, true);
  assert.equal(said.at(-1)?.emotion, 'curious');
  assert.equal(said.at(-1)?.audio, '');
  assert.equal(reopened.history().length, 4);
  reopened.close();

  // hush() aborts an in-flight reply cleanly without emitting onSaid or saving partial history.
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let aborted = false;

  const abortWritings: string[] = [];
  const abortSaid: LocalSaid[] = [];
  const hushedCompanion = open({
    onWriting: (text) => abortWritings.push(text),
    onSaid: (line) => abortSaid.push(line),
    replyStream: async (_messages, onDelta, signal) => {
      signal.addEventListener('abort', () => { aborted = true; }, { once: true });
      onDelta('[curious] Let me tell you');
      started();
      await hold;
      onDelta(' the rest of the story.');
    },
  });

  const beforeCount = hushedCompanion.history().length;
  const pending = hushedCompanion.say('Tell me a story');
  await ready;
  assert.equal(hushedCompanion.busy, true);
  hushedCompanion.hush();
  assert.equal(aborted, true);
  release();
  await pending;

  assert.equal(hushedCompanion.busy, false);
  assert.equal(abortSaid.length, 0);
  assert.equal(abortWritings.at(-1), '');
  assert.equal(hushedCompanion.view().error, '');
  assert.equal(hushedCompanion.history().length, beforeCount);
});

test('say() and speakFocusReply() pipeline streaming sentence TTS via onSaidChunk before LLM stream ends', async (t) => {
  const { open } = setup(t);

  let releaseSecondSentence!: () => void;
  const secondSentenceGate = new Promise<void>((resolve) => { releaseSecondSentence = resolve; });
  let firstSpeakStarted!: () => void;
  const firstSpeakReady = new Promise<void>((resolve) => { firstSpeakStarted = resolve; });

  const chunks: LocalSaidChunk[] = [];
  const fallbackSaid: LocalSaid[] = [];
  const spokenSentences: string[] = [];
  let streamFinished = false;
  let sentence1StartedBeforeStreamEnd = false;

  const companion = open({
    onSaid: (line) => fallbackSaid.push(line),
    onSaidChunk: (chunk) => chunks.push(chunk),
    replyStream: async (_messages, onDelta) => {
      onDelta('[excited] First full sentence is ready now! ');
      await secondSentenceGate;
      onDelta('Second sentence finishes the thought.');
      streamFinished = true;
    },
    speak: async (sentence, voiceId) => {
      spokenSentences.push(sentence);
      if (spokenSentences.length === 1) {
        sentence1StartedBeforeStreamEnd = !streamFinished;
        firstSpeakStarted();
      }
      return Buffer.from(`audio:${voiceId}:${sentence}`).toString('base64');
    },
  });

  const turn = companion.say('Tell me two sentences');
  await firstSpeakReady;
  assert.equal(sentence1StartedBeforeStreamEnd, true);
  assert.equal(streamFinished, false);

  releaseSecondSentence();
  await turn;

  assert.equal(fallbackSaid.length, 0);
  assert.deepEqual(spokenSentences, [
    'First full sentence is ready now!',
    'Second sentence finishes the thought.',
  ]);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0]?.first, true);
  assert.equal(chunks[0]?.seq, 0);
  assert.equal(chunks[0]?.emotion, 'excited');
  assert.equal(chunks[0]?.text, 'First full sentence is ready now!');
  assert.equal(chunks[1]?.first, false);
  assert.equal(chunks[1]?.seq, 1);
  assert.equal(chunks[1]?.turnId, chunks[0]?.turnId);
  assert.equal(chunks[1]?.text, 'Second sentence finishes the thought.');

  // History stores the single combined reply text cleanly.
  const hist = companion.history();
  assert.equal(hist.at(-1)?.id, chunks[0]?.turnId);
  assert.equal(hist.at(-1)?.text, 'First full sentence is ready now! Second sentence finishes the thought.');

  // Multi-sentence speakFocusReply also emits ordered chunks via onSaidChunk without tripping skipIfSpeaking on chunk 2.
  chunks.length = 0;
  spokenSentences.length = 0;
  let currentlySpeaking = false;
  const focusCompanion = open({
    speaking: () => currentlySpeaking,
    onSaid: (line) => fallbackSaid.push(line),
    onSaidChunk: (chunk) => {
      currentlySpeaking = true;
      chunks.push(chunk);
    },
    speak: async (sentence) => Buffer.from(`focus:${sentence}`).toString('base64'),
  });
  const spoke = await focusCompanion.speakFocusReply(
    'Watch the top lane closely right now! Their jungler is pathing straight toward you.',
    'concerned',
    { aloud: true, skipIfSpeaking: true },
  );
  assert.equal(spoke, true);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0]?.first, true);
  assert.equal(chunks[1]?.first, false);
  assert.equal(fallbackSaid.length, 0);

  // When speak() returns empty audio (e.g. Pocket TTS not downloaded), say() falls back to silent onSaid.
  const silentChunks: LocalSaidChunk[] = [];
  const silentSaid: LocalSaid[] = [];
  const silentCompanion = open({
    onSaid: (line) => silentSaid.push(line),
    onSaidChunk: (chunk) => silentChunks.push(chunk),
    speak: async () => '',
    replyStream: async (_messages, onDelta) => {
      onDelta('[happy] Silent caption fallback works cleanly.');
    },
  });
  await silentCompanion.say('Silent test');
  assert.equal(silentChunks.length, 0);
  assert.equal(silentSaid.length, 1);
  assert.equal(silentSaid[0]?.text, 'Silent caption fallback works cleanly.');
  assert.equal(silentSaid[0]?.audio, '');
});

test('say() shows why a reply failed, and the next message clears it', async (t) => {
  const { open } = setup(t);
  let broken = true;
  const companion = open({
    replyStream: async (_messages, onDelta) => {
      if (broken) throw new Error('Ollama did not reply.');
      onDelta('Hi!');
      return 'Hi!';
    },
  });
  await companion.say('Are you there?');
  assert.equal(companion.view().error, 'Ollama did not reply.');
  assert.equal(companion.view().busy, false);
  broken = false;
  await companion.say('And now?');
  assert.equal(companion.view().error, '');
});

test('say() after hush() waits for the stopped reply to let go, and is not lost', async (t) => {
  const { open } = setup(t);
  const asked: string[] = [];
  const companion = open({
    replyStream: async (messages, onDelta, signal) => {
      asked.push(messages.at(-1)?.content ?? '');
      if (asked.length === 1) {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
      }
      onDelta('Sure.');
      return 'Sure.';
    },
  });
  const first = companion.say('Tell me a story');
  await companion.say('Ignored while she answers');
  companion.hush();
  await companion.say('Something else');
  await first;
  assert.deepEqual(asked, ['Tell me a story', 'Something else']);
  assert.equal(companion.view().busy, false);
  assert.equal(companion.view().error, '');
});
