import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { MAX_CHARACTER_NAME_CHARS, MAX_SHEET_CHARS } from '../../../engine/core/limits.ts';
import type { Character } from '../../../engine/core/types.ts';
import type { ChatRequest } from '../../../engine/core/worker/client.ts';
import {
  blankDraft, LIMITS, LOCAL_BUDGET, renderPersona, type Imported, type StudioDraft, type StudioView,
} from '../../src/lib/studio';
import { ProviderProfile } from '../../src/main/providerProfile';
import { Studio, studioCache } from '../../src/main/studio';

function folder(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'HeySimp Studio test '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function character(): Character {
  return {
    id: randomUUID(), userId: randomUUID(), preset: null, name: 'Kai', personality: 'An old friend.',
    tagline: '', traits: [], backstory: '', speakingStyle: '', sheet: '', voice: 'fixture', avatar: 'alya',
    archivedAt: null, createdAt: new Date(0), updatedAt: new Date(0),
  };
}

function fixture(t: TestContext, connected = false) {
  const root = folder(t);
  const row = character();
  const original = blankDraft(connected ? row.name : 'Luna', connected ? row.personality : 'A patient listener.');
  const state = {
    active: true, busy: false, canUpdate: true, loads: 0, selected: null as string | null,
    destination: null as string | null, agentAnswer: 'Agent suggestion.' as string | Promise<string>,
  };
  const edits: StudioDraft[] = [];
  const saves: { draft: StudioDraft; createNew: boolean }[] = [];
  const activated: Character[] = [];
  const hosted: ChatRequest[] = [];
  const requests: Request[] = [];
  const agent: { prompt: string; signal: AbortSignal }[] = [];
  const profile = new ProviderProfile(root, connected, {
    available: () => false,
    seal: () => assert.fail('No keychain writes'),
    open: () => assert.fail('No saved credentials'),
  }, { speak: async () => assert.fail('Studio should never synthesize speech') }, async (url, init) => {
    requests.push(new Request(url, init));
    if (requests.at(-1)?.url === 'http://127.0.0.1:11434/api/chat') {
      return Response.json({ message: { content: 'Local suggestion.' }, done: true });
    }
    return Response.json({ choices: [{ message: { content: 'Custom suggestion.' } }] });
  });
  const studio = new Studio({
    active: () => state.active,
    busy: () => state.busy,
    pick: async () => state.selected,
    destination: async () => state.destination,
    welcome: {
      draft: () => { assert.equal(connected, false); return structuredClone(original); },
      edit: draft => edits.push(draft),
    },
    account: connected ? {
      editor: {
        async load() {
          state.loads++;
          return { draft: structuredClone(original), sourceName: row.name, canUpdate: state.canUpdate };
        },
        async save(draft, createNew) {
          saves.push({ draft, createNew });
          return row;
        },
      },
      async saved(saved) { activated.push(saved); },
      worker: {
        async chat(request) {
          hosted.push(request);
          return {
            usage: null,
            async *[Symbol.asyncIterator]() { yield 'Hosted '; yield 'suggestion.'; },
          };
        },
      },
    } : undefined,
    connections: {
      profile,
      async assistAgent(prompt: string, signal: AbortSignal) {
        agent.push({ prompt, signal });
        return state.agentAnswer;
      },
    },
  });
  t.after(() => { studio.close(); profile.close(); });
  const view = async () => await studio.act('view') as StudioView;
  const writes = () => edits.length + saves.length + activated.length;
  const disclosures = () => hosted.length + requests.length + agent.length;
  return { root, row, original, state, studio, profile, view, writes, disclosures, edits, saves, activated, hosted, requests, agent };
}

test('local import is a preview until Save and export writes only an explicitly chosen portable card', async t => {
  const { root, studio, state, original, view, edits, writes, disclosures } = fixture(t);
  await assert.rejects(studio.act('importCard'), /load/);
  const initial = await view();
  assert.equal(initial.connected, false);
  assert.equal(initial.maxName, LIMITS.name);
  assert.equal(initial.maxChars, LOCAL_BUDGET);
  assert.equal(await studio.act('importCard'), null);
  state.selected = join(root, 'shared card.json');
  writeFileSync(state.selected, JSON.stringify({
    name: 'Mara', personality: 'Curious.', first_mes: 'Hello, {{user}}.', system_prompt: 'Excluded prompt',
    alternate_greetings: ['Welcome!'], extensions: { ignored: true },
  }));
  const preview = await studio.act('importCard') as Imported;
  assert.equal(preview.draft.name, 'Mara');
  assert.equal(preview.draft.look, original.look);
  assert.match(preview.warnings.join(' '), /instruction/i);
  assert.doesNotMatch(JSON.stringify(preview), /Excluded prompt/);
  assert.deepEqual((await view()).draft, original);
  const draft = { ...preview.draft, style: 'Speak gently.', traits: ['Warm'], privateHistory: 'Do not export' };
  assert.equal(await studio.act('exportCard', draft), false);
  state.destination = join(root, 'export.txt');
  await assert.rejects(studio.act('exportCard', draft), /JSON/);
  assert.equal(existsSync(state.destination), false);
  state.destination = join(root, 'export.json');
  assert.equal(await studio.act('exportCard', draft), true);
  const output = readFileSync(state.destination, 'utf8');
  assert.doesNotMatch(output, /Excluded prompt|Do not export/);
  const portable = JSON.parse(output);
  assert.equal(portable.spec, 'chara_card_v2');
  assert.match(portable.data.personality, /Speak gently/);
  assert.deepEqual(portable.data.alternate_greetings, ['Welcome!']);
  assert.equal(portable.data.first_mes, 'Hello, {{user}}.');
  await assert.rejects(studio.act('save', draft, true), /Local Only/);
  assert.equal(writes() + disclosures(), 0);
  await studio.act('save', draft, false);
  assert.equal(edits.length, 1);
  assert.match(renderPersona(edits[0]), /Hello, you\./);
  assert.equal('privateHistory' in edits[0], false);
  assert.equal(disclosures(), 0);
  await assert.rejects(studio.act('save', draft, false), /Reopen/);
});

test('the local budget counts the rendered prompt and busy or malformed drafts cannot be saved or sent', async t => {
  const { studio, view, state, writes, disclosures } = fixture(t);
  const { draft } = await view();
  state.busy = true;
  await assert.rejects(studio.act('save', draft, false), /Finish/);
  await assert.rejects(studio.act('assist', draft), /Finish/);
  state.busy = false;
  await assert.rejects(studio.act('save', { ...draft, traits: ['unknown'] }, false));
  await assert.rejects(studio.act('assist', blankDraft('Luna', '')), /trait/);
  const long = { ...draft, personality: 'a'.repeat(8000), description: 'b'.repeat(12000), examples: 'c'.repeat(4000) };
  assert.ok(renderPersona(long).length > LOCAL_BUDGET);
  await assert.rejects(studio.act('save', long, false), /Shorten/);
  assert.equal(writes() + disclosures(), 0);
  const excess = renderPersona(long).length - LOCAL_BUDGET;
  long.examples = long.examples.slice(excess);
  assert.equal(renderPersona(long).length, LOCAL_BUDGET);
  await studio.act('save', long, false);
  assert.equal(writes(), 1);
});

test('account import respects preset ownership, connected limits and explicit save-as-new', async t => {
  const { root, studio, state, view, row, writes, disclosures, saves, activated, edits } = fixture(t, true);
  state.canUpdate = false;
  const initial = await view();
  assert.equal(initial.connected, true);
  assert.equal(initial.maxName, MAX_CHARACTER_NAME_CHARS);
  assert.equal(initial.maxChars, MAX_SHEET_CHARS);
  assert.equal(initial.canUpdate, false);
  state.selected = join(root, 'character.txt');
  writeFileSync(state.selected, 'Name: Ren\nAlways kind.');
  const { draft } = await studio.act('importCard') as Imported;
  assert.equal(draft.name, 'Ren');
  assert.deepEqual(await view(), initial);
  assert.equal(state.loads, 1);
  await assert.rejects(studio.act('save', draft, false), /preset/);
  await assert.rejects(studio.act('save', { ...draft, name: 'n'.repeat(initial.maxName + 1) }, true), /Shorten/);
  await assert.rejects(studio.act('save', { ...draft, description: 'x'.repeat(initial.maxChars) }, true), /Shorten/);
  assert.equal(writes() + disclosures(), 0);
  await studio.act('save', draft, true);
  assert.deepEqual(saves, [{ draft, createNew: true }]);
  assert.deepEqual(activated, [row]);
  assert.equal(edits.length + disclosures(), 0);
});

for (const source of ['agent', 'compatible', 'ollama', 'heysimp'] as const) {
  test('AI Assist sends only the reviewed fields to ' + source + ' and returns an unsaved suggestion', async t => {
    const { studio, profile, view, agent, requests, hosted, disclosures, writes, original, row } = fixture(t, source !== 'agent');
    if (source === 'compatible') profile.save({
      ...profile.view(false), chat: 'compatible', llm: { url: 'https://model.invalid/v1', model: 'fixture', hasKey: false },
    });
    if (source === 'ollama') profile.save({
      ...profile.view(false), chat: 'ollama', ollama: { url: 'http://127.0.0.1:11434', model: 'fixture' },
    });
    const opened = await view();
    const names = { agent: 'Your agent', compatible: 'fixture', ollama: 'Ollama · fixture', heysimp: 'HeySimp' };
    assert.equal(opened.provider, names[source]);
    const draft = { ...opened.draft, traits: ['Curious'], description: 'A slow gardener.',
      privateHistory: 'Private conversation', alternateGreetings: ['Other greeting'] };
    assert.equal(disclosures(), 0);
    const answer = await studio.act('assist', draft);
    assert.equal(disclosures(), 1);
    let prompt: string;
    if (source === 'agent') {
      assert.equal(answer, 'Agent suggestion.');
      prompt = agent[0].prompt;
    } else if (source === 'ollama') {
      assert.equal(answer, 'Local suggestion.');
      assert.equal(requests[0].url, 'http://127.0.0.1:11434/api/chat');
      prompt = await requests[0].text();
    } else if (source === 'compatible') {
      assert.equal(answer, 'Custom suggestion.');
      assert.equal(requests[0].url, 'https://model.invalid/v1/chat/completions');
      prompt = await requests[0].text();
    } else {
      assert.equal(answer, 'Hosted suggestion.');
      assert.equal(hosted[0].feature, 'character');
      assert.deepEqual(hosted[0].messages.map(m => m.role), ['system', 'user']);
      prompt = JSON.stringify(hosted[0].messages);
    }
    assert.match(prompt, /A slow gardener/);
    assert.match(prompt, /Curious/);
    assert.doesNotMatch(prompt, /Other greeting|Private conversation/);
    assert.equal(prompt.includes(row.userId), false);
    assert.deepEqual((await view()).draft, original);
    assert.equal(writes(), 0);
  });
}

test('closing during AI Assist aborts the request and discards a late completion', async t => {
  const { studio, view, state, agent, writes } = fixture(t);
  const { draft } = await view();
  state.agentAnswer = 'x'.repeat(4001);
  await assert.rejects(studio.act('assist', draft), /usable/);
  let finish!: (value: string) => void;
  state.agentAnswer = new Promise<string>(resolve => { finish = resolve; });
  const pending = studio.act('assist', draft);
  await assert.rejects(studio.act('save', draft, false), /previous/);
  studio.close();
  assert.equal(agent.at(-1)?.signal.aborted, true);
  finish('Discard me.');
  await assert.rejects(pending);
  await assert.rejects(view(), /Reopen/);
  assert.equal(writes(), 0);
});

test('failed character-agent assistance cannot send the draft to the signed-in Worker as a fallback', async t => {
  const { profile, state, studio, view, hosted, requests, agent, writes } = fixture(t, true);
  profile.save({ ...profile.view(false), chat: 'agent' });
  const { draft, provider } = await view();
  assert.equal(provider, 'Your agent');
  state.agentAnswer = Promise.reject(Error('Private provider diagnostic'));
  await assert.rejects(studio.act('assist', draft), error =>
    error instanceof Error && /agent/i.test(error.message) && !error.message.includes('Private provider diagnostic'));
  assert.equal(agent.length, 1);
  assert.equal(hosted.length + requests.length + writes(), 0);
});

test('a stale window cannot export to a late dialog choice or activate a completed save for another account', async t => {
  const local = fixture(t);
  const { draft } = await local.view();
  local.state.destination = join(local.root, 'cancelled.json');
  const exporting = local.studio.act('exportCard', draft);
  local.state.active = false;
  await assert.rejects(exporting, /Reopen/);
  assert.equal(existsSync(local.state.destination), false);
  const account = fixture(t, true);
  const opened = await account.view();
  const saving = account.studio.act('save', opened.draft, false);
  account.state.active = false;
  await saving;
  assert.equal(account.saves.length, 1);
  assert.equal(account.activated.length, 0);
  await assert.rejects(account.view(), /Reopen/);
});

test('the sealed draft cache belongs to one account and character, and expires when server text changes', t => {
  const root = folder(t);
  const row = character();
  const draft = { ...blankDraft(row.name, row.personality), alternateGreetings: ['Welcome back!'] };
  let available = false;
  const records = new Map<string, string>();
  const cache = studioCache(root, {
    available: () => available,
    seal(plain) {
      const id = randomUUID();
      records.set(id, plain);
      return Buffer.from(id);
    },
    open: bytes => records.get(bytes.toString())!,
  });
  cache.write(row, draft);
  assert.deepEqual(readdirSync(root), []);
  available = true;
  cache.write(row, draft);
  assert.deepEqual(cache.read(row), draft);
  assert.equal(cache.read({ ...row, userId: randomUUID() }), undefined);
  assert.equal(cache.read({ ...row, id: randomUUID() }), undefined);
  assert.equal(cache.read({ ...row, personality: 'Changed elsewhere.' }), undefined);
  const file = join(root, readdirSync(root)[0]);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /Welcome back/);
  writeFileSync(file, 'unreadable');
  assert.equal(cache.read(row), undefined);
});
