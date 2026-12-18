import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ProviderView } from '../../src/lib/providers';
import { Connections } from '../../src/main/connections';
import type { Message } from '../../src/main/customProvider';
import { Welcome } from '../../src/main/welcome';

const dialogue: Message[] = [
  { role: 'system', content: 'You are Kai. Be friendly.' },
  { role: 'user', content: 'Earlier question' },
  { role: 'assistant', content: 'Earlier answer' },
  { role: 'user', content: 'Latest question' },
];

// Real profile storage and agent mailboxes, with every external boundary replaced.
function fixture(t: TestContext, respond?: (request: Request) => Promise<Response>) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const root = mkdtempSync(join(tmpdir(), 'HeySimp connections '));
  const cleanup: (() => void)[] = [];
  const records = new Map<string, string>();
  const clips: string[] = [];
  const notices: string[] = [];
  const requests: Request[] = [];
  const actions = { speech: 0, hosted: 0, canChange: true, clipboard: true };
  const vault = {
    available: () => true,
    seal(plain: string) {
      const reference = randomUUID();
      records.set(reference, plain);
      return Buffer.from(reference);
    },
    open: (bytes: Buffer) => records.get(bytes.toString())!,
  };
  const speech = {
    async prepare() { actions.speech++; },
    async voices() { return ['Mock voice']; },
    async speak() { return 'Y2xpcA=='; },
    async transcribe() { return 'heard'; },
    close() {},
  };
  const copy = (text: string) => {
    if (!actions.clipboard) return false;
    clips.push(text);
    return true;
  };
  function create(user: string | null) {
    let welcome: Welcome;
    const connections = new Connections(root, user, vault, {
      speech, copy, welcome: () => welcome, character: () => 'Kai',
      notice: text => notices.push(text), modules() {}, canChange: () => actions.canChange,
      request: async (url, init) => {
        const request = new Request(url, init);
        requests.push(request);
        if (respond) return respond(request);
        if (request.url.endsWith('/api/tags')) {
          return Response.json({ models: [{ name: 'remote:cloud' }, { name: 'fixture:latest', size: 100 }] });
        }
        if (request.url.endsWith('/api/chat')) return Response.json({ done: true, message: { content: 'Local.' } });
        return Response.json({ choices: [{ message: { role: 'assistant', content: 'Compatible.' } }] });
      },
    });
    welcome = new Welcome({
      folder: join(root, 'local'), speech, copy,
      push() {}, back() {}, modules() {}, connect: async () => assert.fail('Unexpected sign-in'),
      profile: connections.profile, ollama: () => connections.quickOllama(),
    });
    const act = (action: string, input?: unknown, signal = new AbortController().signal) =>
      connections.act(action, input, signal);
    const view = async () => await act('view') as ProviderView;
    const worker = connections.worker({
      baseUrl: 'https://worker.invalid',
      getToken: async () => { actions.hosted++; return null; },
      fetch: async () => assert.fail('Unexpected Worker request'),
    });
    async function chat(signal?: AbortSignal) {
      const result = await worker.chat({ feature: 'chat', model: 'hosted', messages: dialogue }, signal);
      const chunks: string[] = [];
      for await (const chunk of result) chunks.push(chunk);
      return chunks;
    }
    const close = (quit = false) => { welcome.close(); connections.close(quit); };
    cleanup.push(close);
    return { welcome, connections, act, view, chat, close };
  }
  function mailbox() {
    const name = clips.at(-1)?.match(/room-[a-f0-9-]{36}/)?.[0];
    assert.ok(name);
    const relative = readdirSync(root, { recursive: true, encoding: 'utf8' }).find(file => basename(file) === name);
    assert.ok(relative);
    const room = join(root, relative);
    const request = join(room, 'request.json');
    const read = (): Record<string, unknown> => JSON.parse(readFileSync(request, 'utf8'));
    function send(data: object) {
      writeFileSync(join(room, 'reply.json'), JSON.stringify(data));
      t.mock.timers.tick(200);
    }
    const setup = read();
    assert.equal(setup.type, 'setup');
    send({ id: setup.id, speech: true });
    return { room, request, read, send, setup };
  }
  t.after(() => {
    for (const close of cleanup) close();
    rmSync(root, { recursive: true, force: true });
    assert.equal(actions.hosted, 0);
  });
  return { create, mailbox, actions, requests, clips, notices };
}

test('Local Only checks Ollama on request, skips cloud models and sends a real Welcome turn to the local model', async t => {
  const { create, requests, clips, actions } = fixture(t);
  const { welcome, view, act, connections } = create(null);
  await assert.rejects(act('view'));
  await welcome.choose('local');
  assert.equal(requests.length, 0);
  assert.equal(await welcome.act('ollama'), true);
  assert.equal(welcome.view().agent, 'ready');
  assert.equal((await view()).ollama.model, 'fixture:latest');
  assert.equal(await connections.quickOllama(), false);
  assert.deepEqual(await welcome.act('send', 'Hi there'), { text: 'Local.', audio: 'Y2xpcA==', note: '' });
  assert.deepEqual(requests.map(r => r.url), ['http://127.0.0.1:11434/api/tags', 'http://127.0.0.1:11434/api/chat']);
  const body = await requests[1].json();
  assert.equal(body.model, 'fixture:latest');
  assert.match(body.messages[0].content, /Nova/);
  assert.deepEqual(body.messages[1], { role: 'user', content: 'Hi there' });
  assert.equal(requests[1].headers.has('authorization'), false);
  assert.equal(actions.speech, 1);
  assert.equal(connections.copyCodex(), false);
  await assert.rejects(act('copyCodex'));
  assert.equal(clips.length, 0);
});

test('empty and late Ollama checks leave the local agent choice alone after going back', async t => {
  let resolve!: (response: Response) => void;
  let first = true;
  const { create, actions } = fixture(t, async () => {
    if (first) {
      first = false;
      return Response.json({ models: [] });
    }
    return new Promise<Response>(done => { resolve = done; });
  });
  const { welcome, connections } = create(null);
  await welcome.choose('local');
  assert.equal(await welcome.act('ollama'), false);
  const pending = welcome.act('ollama');
  await welcome.choose('home');
  resolve(Response.json({ models: [{ name: 'too-late' }] }));
  assert.equal(await pending, false);
  assert.equal(welcome.view().mode, 'home');
  assert.equal(connections.profile.chat, 'agent');
  assert.equal(actions.speech, 0);
});

test('local agent setup uses the Welcome mailbox and never includes an account conversation', async t => {
  const { create, mailbox, requests, clips, actions } = fixture(t);
  const { act, view, welcome } = create(null);
  await welcome.choose('local');
  await act('copyAgent');
  assert.equal(clips[0].includes('\n'), false);
  assert.match(clips[0], /Local Only/);
  assert.match(clips[0], /INSTRUCTIONS\.md/);
  const mail = mailbox();
  assert.equal((await view()).paired, true);
  assert.equal(actions.speech, 1);
  const result = welcome.act('send', 'A local question');
  const pending = mail.read();
  assert.equal(pending.text, 'A local question');
  assert.equal('context' in pending, false);
  mail.send({ id: pending.id, text: 'A local reply' });
  assert.deepEqual(await result, { text: 'A local reply', audio: 'Y2xpcA==', note: '' });
  await welcome.choose('home');
  assert.equal(existsSync(mail.room), false);
  await assert.rejects(act('copyAgent'));
  assert.equal(requests.length, 0);
});

test('custom account chat, system voice, modules and the independent Codex work prompt stay separate', async t => {
  const { create, actions, requests, clips, notices } = fixture(t);
  const user = randomUUID();
  const key = randomUUID();
  const first = create(user);
  const defaults = await first.view();
  assert.equal(defaults.chat, 'heysimp');
  assert.equal(await first.connections.quickOllama(), false);
  const settings = {
    ...defaults, chat: 'compatible', voice: 'system', systemVoice: 'Mock voice',
    llm: { url: 'https://provider.invalid/v1', model: 'fixture', hasKey: false }, llmKey: key,
  };
  await first.act('save', settings);
  assert.deepEqual(await first.act('voices'), ['Mock voice']);
  assert.equal(await first.act('preview', settings), 'Y2xpcA==');
  await first.act('copyCodex');
  assert.match(clips[0], /^Connect to HeySimp at /);
  assert.match(clips[0], /Do not restart Codex/);
  assert.match(clips[0], /ask me first/);
  assert.doesNotMatch(clips[0], /request\.json|reply\.json/);
  assert.equal(requests.length, 0);
  assert.deepEqual(await first.chat(), ['Compatible.']);
  assert.equal(requests[0].url, 'https://provider.invalid/v1/chat/completions');
  assert.equal(requests[0].headers.get('authorization'), 'Bearer ' + key);
  assert.equal(JSON.stringify([await first.view(), notices, clips]).includes(key), false);
  first.close();
  const other = create(randomUUID());
  assert.equal((await other.view()).chat, 'heysimp');
  assert.equal((await other.view()).llm.hasKey, false);
  const restored = create(user);
  assert.equal((await restored.view()).llm.hasKey, true);
  assert.deepEqual(await restored.chat(), ['Compatible.']);
  assert.equal(requests[1].headers.get('authorization'), 'Bearer ' + key);
});

test('a signed-in character agent receives the selected persona and ordered context, then abort and sign-out revoke pending turns', async t => {
  const { create, clips, mailbox, requests, actions } = fixture(t);
  const user = randomUUID();
  const first = create(user);
  await first.act('save', { ...await first.view(), chat: 'agent' });
  await first.act('copyAgent');
  assert.equal(clips[0].includes('\n'), false);
  assert.match(clips[0], /signed-in/);
  assert.match(clips[0], /INSTRUCTIONS\.md/);
  assert.equal(clips[0].includes(user), false);
  const mail = mailbox();
  assert.equal((await first.view()).paired, true);
  await first.act('copyCodex');
  assert.notEqual(clips[1], clips[0]);
  const answer = first.chat();
  const request = mail.read();
  assert.equal(request.type, 'chat');
  assert.equal(request.name, 'Kai');
  assert.equal(request.text, 'Latest question');
  assert.deepEqual(request.context, dialogue);
  assert.equal(JSON.stringify(request).includes(user), false);
  mail.send({ id: request.id, text: 'Hi, it’s Kai.' });
  assert.deepEqual(await answer, ['Hi, it’s Kai.']);
  const stop = new AbortController();
  const cancelled = first.chat(stop.signal);
  const stale = mail.read();
  stop.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(existsSync(mail.request), false);
  const pending = first.chat();
  first.close();
  await assert.rejects(pending);
  assert.equal(existsSync(mail.room), false);
  await assert.rejects(first.act('view'));
  const second = create(randomUUID());
  await second.act('save', { ...await second.view(), chat: 'agent' });
  assert.equal((await second.view()).paired, false);
  await second.act('copyAgent');
  const other = mailbox();
  assert.notEqual(other.room, mail.room);
  const current = second.chat();
  other.send({ id: stale.id, text: 'Old account' });
  assert.equal(existsSync(other.request), true);
  other.send({ id: other.read().id, text: 'New account' });
  assert.deepEqual(await current, ['New account']);
  assert.equal(requests.length + actions.speech, 0);
});

test('busy, cancelled and failed setup actions cannot change the selection or leave a paired agent', async t => {
  const { create, actions, clips, requests } = fixture(t);
  const account = create(randomUUID());
  const initial = await account.view();
  actions.canChange = false;
  await assert.rejects(account.act('copyAgent'), /Finish/);
  await assert.rejects(account.act('save', { ...initial, chat: 'agent' }), /Finish/);
  actions.canChange = true;
  actions.clipboard = false;
  await assert.rejects(account.act('copyAgent'), /clipboard/);
  await assert.rejects(account.act('models', 'http://localhost', AbortSignal.abort()));
  assert.deepEqual(await account.view(), initial);
  assert.equal(clips.length + requests.length, 0);
});

test('closing a settings session cancels its pending model lookup without changing the next account', async t => {
  const { create, requests } = fixture(t, async () => new Promise<Response>(() => {}));
  const first = create(randomUUID());
  const lookup = first.act('models', 'http://127.0.0.1:11434');
  first.close();
  await assert.rejects(lookup, /cancelled/);
  assert.equal(requests[0].signal.aborted, true);
  const next = create(randomUUID());
  assert.equal((await next.view()).chat, 'heysimp');
  assert.equal((await next.view()).ollama.model, '');
});
