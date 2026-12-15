import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sheetTold } from '../../../engine/core/characters/persona.ts';
import { MAX_CHARACTER_NAME_CHARS, MAX_CHARACTERS_PER_USER, MAX_SHEET_CHARS } from '../../../engine/core/limits.ts';
import { MemoryStore } from '../../../engine/core/testing/memoryStore.ts';
import { addPreset, createCore, type Character } from '../../shared/index.ts';
import { blankDraft, renderPersona, type StudioDraft } from '../../src/lib/studio';
import { AccountStudio } from '../../src/main/accountStudio';

const original = {
  name: 'Wren', personality: 'Patient and direct.', tagline: 'A familiar face',
  backstory: 'Built a lighthouse.', speakingStyle: 'Short, clear sentences.',
  voice: 'own:fixture', avatar: 'my-avatar', traits: ['warm', 'friend', 'brief'],
};

function fixture() {
  const store = new MemoryStore();
  const forbidden = (): never => assert.fail('Account studio must only access the supplied memory store.');
  const core = createCore({
    store, userId: store.userId, workerUrl: 'https://worker.invalid',
    supabase: { from: forbidden, rpc: forbidden }, fetch: forbidden, getToken: forbidden,
  });
  let active = true;
  const studio = (row: Character, cache?: ConstructorParameters<typeof AccountStudio>[3]) =>
    new AccountStudio(core, row.id, () => active, cache);
  return { store, studio, leave: () => { active = false; } };
}

test('opening an account preset is read only and saving a copy leaves selection and original untouched', async () => {
  const { store, studio } = fixture();
  const preset = await addPreset(store, 'nova');
  await store.updateProfile({ activeCharacterId: preset.id });
  const editor = studio(preset);
  const { draft, canUpdate, sourceName } = await editor.load();
  assert.equal(sourceName, preset.name);
  assert.equal(canUpdate, false);
  assert.equal(draft.personality, preset.personality);
  draft.name = 'My Nova';
  await assert.rejects(editor.save(draft, false), /copy/);
  assert.deepEqual(await store.listCharacters(), [preset]);
  const copy = await editor.save(draft, true);
  assert.notEqual(copy.id, preset.id);
  assert.equal(copy.preset, null);
  assert.equal(copy.voice, preset.voice);
  assert.equal(copy.avatar, preset.avatar);
  assert.equal(sheetTold(copy), renderPersona(draft));
  assert.equal((await store.getProfile()).activeCharacterId, preset.id);
  assert.equal((await store.getCharacter(preset.id))?.preset, 'nova');
  await assert.rejects(editor.save(draft, true));
  assert.equal((await store.listCharacters()).length, 2);
});

test('renaming keeps the original structured fields, voice, avatar, expressions and conversation', async () => {
  const { store, studio } = fixture();
  const row = await store.createCharacter(original);
  await store.setExpressionsOff(row.id, ['sleepy']);
  await store.addMessage(row.id, { role: 'user', content: 'Earlier' });
  const editor = studio(row);
  const { draft, canUpdate } = await editor.load();
  assert.equal(canUpdate, true);
  assert.equal(draft.description, row.backstory);
  assert.equal(draft.style, row.speakingStyle);
  assert.match(draft.personality, /warm and encouraging/);
  draft.name = 'Birdie';
  const saved = await editor.save(draft, false);
  assert.deepEqual(saved, { ...row, name: 'Birdie', updatedAt: saved.updatedAt });
  assert.deepEqual(await store.expressionsOff(saved.id), ['sleepy']);
  assert.equal((await store.recentMessages(saved.id, 1))[0].content, 'Earlier');
  assert.equal((await store.listCharacters()).length, 1);
});

test('a manual sheet stays editable without duplicating or dropping the original mobile fields', async () => {
  const { store, studio } = fixture();
  const row = await store.createCharacter({ ...original, sheet: 'The handwritten version.' });
  const editor = studio(row);
  const { draft } = await editor.load();
  assert.equal(draft.personality, row.sheet);
  assert.equal(renderPersona(draft), row.sheet);
  draft.personality = 'Updated handwritten version.';
  draft.scenario = 'By the sea.';
  const saved = await editor.save(draft, false);
  assert.deepEqual(saved, { ...row, sheet: renderPersona(draft), updatedAt: saved.updatedAt });
  assert.equal(renderPersona((await studio(saved).load()).draft), saved.sheet);
});

test('advanced edits retain core fields and a matching cache restores individual controls', async () => {
  const { store, studio } = fixture();
  const row = await store.createCharacter(original);
  let cacheEntry: { id: string; draft: StudioDraft } | undefined;
  const cache = {
    read: (character: Character) => cacheEntry?.id === character.id ? cacheEntry.draft : undefined,
    write(character: Character, draft: StudioDraft) { cacheEntry = { id: character.id, draft }; },
  };
  const editor = studio(row, cache);
  const { draft } = await editor.load();
  draft.description = 'Runs a library.';
  draft.style = 'Gently.';
  draft.firstMessage = 'Welcome!';
  draft.alternateGreetings = ['Hi there.'];
  draft.examples = '{{char}} likes reading.';
  draft.traits = ['Witty'];
  draft.switches.avoidSpoilers = true;
  const saved = await editor.save(draft, false);
  assert.equal(sheetTold(saved), renderPersona(draft));
  assert.match(saved.sheet, /Wren likes reading/);
  assert.equal(saved.backstory, draft.description);
  assert.equal(saved.speakingStyle, draft.style);
  assert.equal(saved.personality, row.personality);
  assert.deepEqual(saved.traits, row.traits);
  assert.equal(saved.tagline, row.tagline);
  const reopened = await studio(saved, cache).load();
  assert.deepEqual(reopened.draft, draft);
  reopened.draft.switches.avoidSpoilers = false;
  assert.equal(cacheEntry?.draft.switches.avoidSpoilers, true);
});

test('new cards use the current voice and avatar and keep long fields in the account sheet without truncation', async () => {
  const { store, studio } = fixture();
  const row = await store.createCharacter(original);
  const editor = studio(row);
  await editor.load();
  const draft = blankDraft('Kit', 'A painter.');
  draft.description = 'A quiet town.';
  draft.style = 'A'.repeat(410);
  draft.scenario = 'Winter.';
  const copy = await editor.save(draft, true);
  assert.equal(copy.name, 'Kit');
  assert.equal(copy.personality, draft.personality);
  assert.equal(copy.backstory, draft.description);
  assert.equal(copy.speakingStyle, '');
  assert.equal(copy.voice, row.voice);
  assert.equal(copy.avatar, row.avatar);
  assert.equal(copy.sheet, renderPersona(draft));
  assert.equal(copy.tagline, '');
  assert.deepEqual(copy.traits, []);
  assert.equal((await store.getProfile()).activeCharacterId, null);
});

test('invalid input, missing characters and stale account rows cannot create or overwrite a character', async () => {
  const { store, studio } = fixture();
  const row = await store.createCharacter(original);
  const editor = studio(row);
  await assert.rejects(editor.save(blankDraft('Wren', 'Hello.'), true));
  const { draft } = await editor.load();
  await assert.rejects(editor.save({ ...draft, traits: ['unknown'] }, false));
  await assert.rejects(editor.save(blankDraft('A'.repeat(MAX_CHARACTER_NAME_CHARS + 1), 'Hi'), true), /name/);
  await assert.rejects(editor.save(blankDraft('New', ''), true), /Describe/);
  await assert.rejects(editor.save({ ...draft, personality: 'a'.repeat(MAX_SHEET_CHARS) }, true), /Shorten/);
  const changed = await store.updateCharacter(row.id, { ...original, name: 'Edited on phone' });
  await assert.rejects(editor.save(draft, false), /changed elsewhere/);
  await assert.rejects(editor.save(draft, true), /changed elsewhere/);
  assert.deepEqual(await store.listCharacters(), [changed]);
  await store.archiveCharacter(row.id);
  await assert.rejects(studio(row).load(), /no longer available/);
  assert.deepEqual(await store.listCharacters(), []);
});

test('an exact database timestamp change blocks the save even within one millisecond', async () => {
  const { store, studio } = fixture();
  const row = await store.createCharacter(original);
  row.updatedAtRaw = '2026-01-01T02:00:00.000001Z';
  const editor = studio(row);
  const { draft } = await editor.load();
  row.updatedAtRaw = '2026-01-01T02:00:00.000002Z';
  await assert.rejects(editor.save(draft, false), /changed elsewhere/);
});

test('a duplicate click or account change during the final read prevents a write', async () => {
  const { store, studio, leave } = fixture();
  const row = await store.createCharacter(original);
  const editor = studio(row);
  const { draft } = await editor.load();
  const first = editor.save(draft, true);
  const second = editor.save(draft, true);
  leave();
  await assert.rejects(second, /already in progress/);
  await assert.rejects(first, /current account/);
  await assert.rejects(editor.load(), /current account/);
  assert.deepEqual(await store.listCharacters(), [row]);
});

test('a mismatched owner or ID never reaches the editor or its cache', async () => {
  const { store, studio } = fixture();
  const row = await store.createCharacter(original);
  let reads = 0;
  const editor = studio(row, { read() { reads++; return undefined; }, write() {} });
  store.getCharacter = async () => ({ ...row, userId: 'different-account' });
  await assert.rejects(editor.load(), /no longer available/);
  store.getCharacter = async () => ({ ...row, id: 'different-character' });
  await assert.rejects(editor.load(), /no longer available/);
  assert.equal(reads, 0);
});

test('an account change while saving prevents a late result from updating the editor or cache', async () => {
  const { store, studio, leave } = fixture();
  const row = await store.createCharacter(original);
  let writes = 0;
  const editor = studio(row, { read: () => undefined, write() { writes++; } });
  const { draft } = await editor.load();
  const update = store.updateCharacter.bind(store);
  store.updateCharacter = async (id, changes) => {
    const result = await update(id, changes);
    leave();
    return result;
  };
  await assert.rejects(editor.save(draft, false), /current account/);
  assert.equal(writes, 0);
  await assert.rejects(editor.load(), /current account/);
});

test('cache failures leave an account save usable and storage errors never expose raw details', async () => {
  const { store, studio } = fixture();
  const row = await store.createCharacter(original);
  const marker = randomUUID();
  const unavailable = (): never => { throw Error(marker); };
  const editor = studio(row, { read: unavailable, write: unavailable });
  const { draft } = await editor.load();
  const saved = await editor.save({ ...draft, name: 'Updated' }, false);
  assert.equal(saved.name, 'Updated');
  store.updateCharacter = unavailable;
  const sanitized = (error: unknown) => error instanceof Error && !error.message.includes(marker);
  await assert.rejects(editor.save(draft, false), sanitized);
  store.getCharacter = unavailable;
  await assert.rejects(studio(row).load(), sanitized);
});

test('a full character list explains how to make room and keeps the existing character', async () => {
  const { store, studio } = fixture();
  const row = await store.createCharacter(original);
  for (let i = 1; i < MAX_CHARACTERS_PER_USER; i++) await store.createCharacter(original);
  const editor = studio(row);
  const { draft } = await editor.load();
  await assert.rejects(editor.save(draft, true), /Archive/);
  assert.equal((await store.listCharacters()).length, MAX_CHARACTERS_PER_USER);
  assert.deepEqual(await store.getCharacter(row.id), row);
});
