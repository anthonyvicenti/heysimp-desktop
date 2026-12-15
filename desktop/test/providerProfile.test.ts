import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ProviderUpdate } from '../src/lib/providers.ts';
import type { Message } from '../src/main/customProvider.ts';
import { ProviderProfile } from '../src/main/providerProfile.ts';

const persona = { name: 'June', personality: 'Enjoys hiking.' };
const messages: Message[] = [{ role: 'user', content: 'Hello' }];
const audio = 'ID3 audio fixture';
const signal = new AbortController().signal;

function setup(t: TestContext, respond?: (call: Request) => Promise<Response>) {
  const root = mkdtempSync(join(tmpdir(), 'heysimp-providers-'));
  const calls: Request[] = [];
  const spoken: { text: string; name?: string; signal?: AbortSignal }[] = [];
  const request: typeof fetch = async (url, init) => {
    const call = new Request(url, init);
    calls.push(call);
    if (respond) return respond(call);
    if (call.url.endsWith('/audio/speech')) return new Response(audio);
    const message = { role: 'assistant', content: 'Hello back' };
    return Response.json(call.url.endsWith('/api/chat') ? { message } : { choices: [{ message }] });
  };
  const speech = {
    async speak(text: string, signal?: AbortSignal, name?: string) {
      spoken.push({ text, name, signal });
      return 'system clip';
    },
  };
  // A reversible stand-in for safeStorage that needs no OS credentials.
  const vault = {
    available: () => true,
    seal: (plain: string) => Buffer.from(plain).reverse(),
    open: (bytes: Buffer) => Buffer.from(bytes).reverse().toString(),
  };
  const instances: ProviderProfile[] = [];
  function open(folder = 'local') {
    const profile = new ProviderProfile(join(root, folder), folder !== 'local', vault, speech, request);
    instances.push(profile);
    return profile;
  }
  t.after(() => {
    for (const instance of instances) instance.close();
    rmSync(root, { recursive: true, force: true });
  });
  const options = {
    chat: 'compatible', voice: 'compatible', systemVoice: 'Fixture voice',
    llm: { url: 'https://chat.invalid/custom/v1', model: 'chat-model', hasKey: false },
    tts: { url: 'https://speech.invalid/v1', model: 'synth', voice: 'calm', hasKey: false },
    ollama: { url: 'http://localhost:11434', model: 'local:latest' },
    llmKey: randomUUID(), ttsKey: randomUUID(),
  } satisfies ProviderUpdate;
  return { root, file: join(root, 'local', 'providers.sealed'), open, options, vault, calls, spoken };
}

async function dialogue(call: Request): Promise<Message[]> {
  const body = await call.json() as { messages: Message[] };
  return body.messages;
}

test('signed-out and account profiles keep independent choices and reject unavailable services', async t => {
  const { open, options, calls, spoken } = setup(t);
  const local = open();
  assert.equal(local.chat, 'agent');
  assert.equal(local.voice, 'system');
  assert.equal(local.view(true).paired, true);
  assert.equal(local.view(false).paired, false);
  assert.throws(() => local.save({ ...options, voice: 'heysimp' }));
  assert.throws(() => local.save({ ...options, chat: 'heysimp' }));
  await assert.rejects(local.complete(messages));
  local.save(options);
  const account = open('account-a');
  assert.equal(account.chat, 'heysimp');
  assert.equal(account.voice, 'heysimp');
  await assert.rejects(account.complete(messages));
  await assert.rejects(account.speak('Preview'));
  account.save({ ...account.view(false), chat: 'ollama', ollama: options.ollama });
  assert.equal(open('account-a').chat, 'ollama');
  assert.equal(open('account-b').chat, 'heysimp');
  assert.equal(open().chat, 'compatible');
  assert.equal(calls.length + spoken.length, 0);
});

test('only sealed settings persist and renderer snapshots expose flags without credentials', async t => {
  const { open, options, file, vault, calls } = setup(t);
  const profile = open();
  profile.save(options);
  const view = profile.view(false);
  assert.equal(view.persistent && view.llm.hasKey && view.tts.hasKey, true);
  assert.equal('llmKey' in view || 'ttsKey' in view, false);
  const stored = readFileSync(file);
  for (const marker of [options.llmKey, options.ttsKey]) {
    assert.equal(stored.includes(marker), false);
    assert.equal(vault.open(stored).includes(marker), true);
    assert.equal(JSON.stringify(view).includes(marker), false);
  }
  view.llm.url = 'https://other.invalid/v1';
  assert.equal(profile.view(false).llm.url, options.llm.url);
  profile.close();
  const reopened = open();
  assert.equal(await reopened.complete(messages), 'Hello back');
  assert.equal(await reopened.speak('Hello'), Buffer.from(audio).toString('base64'));
  assert.deepEqual(calls.map(call => call.url), [
    options.llm.url + '/chat/completions', options.tts.url + '/audio/speech',
  ]);
  assert.equal(calls[0]!.headers.get('authorization'), 'Bearer ' + options.llmKey);
  assert.equal(calls[1]!.headers.get('authorization'), 'Bearer ' + options.ttsKey);
});

test('without a vault settings last only for this session and nothing is written', t => {
  const { open, options, root, vault } = setup(t);
  vault.available = () => false;
  const profile = open();
  profile.save(options);
  assert.equal(profile.view(false).persistent, false);
  assert.equal(profile.view(false).llm.hasKey, true);
  assert.deepEqual(readdirSync(root), []);
  assert.equal(open().view(false).llm.hasKey, false);
});

test('failed sealing preserves the old choices and unreadable storage restores safe defaults', t => {
  const { open, options, file, vault } = setup(t);
  const profile = open();
  profile.save(options);
  const before = profile.view(false);
  vault.seal = () => { throw Error(options.llmKey); };
  assert.throws(() => profile.save({ ...options, chat: 'agent' }),
    (error: unknown) => error instanceof Error && !error.message.includes(options.llmKey));
  assert.deepEqual(profile.view(false), before);
  assert.deepEqual(open().view(false), before);
  writeFileSync(file, 'corrupt');
  const restored = open().view(false);
  assert.equal(restored.chat, 'agent');
  assert.equal(restored.llm.hasKey || restored.tts.hasKey, false);
});

test('keys stay bound to the exact base address until explicitly replaced or cleared', async t => {
  const { open, options, calls } = setup(t);
  const profile = open();
  profile.save(options);
  const saved = profile.view(false);
  const llm = { ...saved.llm, url: saved.llm.url + '/other' };
  const tts = { ...saved.tts, url: 'https://other.invalid/v1' };
  assert.throws(() => profile.save({ ...saved, llm }), /key/);
  assert.throws(() => profile.save({ ...saved, tts }), /key/);
  assert.deepEqual(profile.view(false), saved);
  const replacement = randomUUID();
  profile.save({ ...saved, llm, tts, llmKey: replacement, ttsKey: '' });
  const next = open();
  assert.equal(next.view(false).tts.hasKey, false);
  await next.complete(messages);
  await next.speak('Hi');
  assert.equal(calls[0]!.url, llm.url + '/chat/completions');
  assert.equal(calls[0]!.headers.get('authorization'), 'Bearer ' + replacement);
  assert.equal(calls[1]!.headers.has('authorization'), false);
  next.save({ ...next.view(false), llmKey: '' });
  await open().complete(messages);
  assert.equal(calls[2]!.headers.has('authorization'), false);
});

test('local chat and system speech use their selected models without saved remote credentials', async t => {
  const { open, options, calls, spoken } = setup(t);
  const profile = open();
  profile.save({ ...options, chat: 'ollama', voice: 'system' });
  assert.equal(await profile.complete(messages), 'Hello back');
  assert.equal(await profile.speak('Read me'), 'system clip');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, options.ollama.url + '/api/chat');
  assert.equal(calls[0]!.headers.has('authorization'), false);
  assert.deepEqual(await calls[0]!.json(), { model: options.ollama.model, messages, stream: false });
  assert.deepEqual(spoken.map(s => [s.text, s.name]), [['Read me', options.systemVoice]]);
});

test('preview ignores unfinished chat edits, protects saved keys and leaves both providers untouched', async t => {
  const { open, options, calls } = setup(t);
  const profile = open();
  profile.save(options);
  const saved = profile.view(false);
  const preview = { ...saved, llm: { ...saved.llm, url: '' },
    tts: { ...saved.tts, url: 'https://preview.invalid/v1', voice: 'bright' } };
  await assert.rejects(profile.speak('Hi', undefined, preview), /key/);
  const temporary = randomUUID();
  await profile.speak('Hi', undefined, { ...preview, ttsKey: temporary });
  assert.deepEqual(profile.view(false), saved);
  assert.deepEqual(open().view(false), saved);
  await profile.speak('Saved');
  assert.deepEqual(calls.map(call => call.url), [preview.tts.url + '/audio/speech', saved.tts.url + '/audio/speech']);
  assert.equal(calls[0]!.headers.get('authorization'), 'Bearer ' + temporary);
  assert.equal(calls[1]!.headers.get('authorization'), 'Bearer ' + options.ttsKey);
  assert.deepEqual(await calls[0]!.json(), { model: preview.tts.model, voice: 'bright', input: 'Hi', response_format: 'mp3' });
});

test('local replies keep only the last eight complete pairs within a 20,000 character budget', async t => {
  const { open, options, calls } = setup(t);
  const profile = open();
  profile.save(options);
  for (let i = 0; i <= 9; i++) await profile.localReply(persona, 'turn ' + i, signal);
  const recent = await dialogue(calls[9]!);
  assert.equal(recent.length, 18);
  assert.equal(recent[0]!.role, 'system');
  assert.match(recent[0]!.content, /June.*Enjoys hiking/);
  assert.deepEqual(recent.slice(1, 3), [
    { role: 'user', content: 'turn 1' }, { role: 'assistant', content: 'Hello back' },
  ]);
  await profile.localReply(persona, 'a'.repeat(10_000), signal);
  await profile.localReply(persona, 'b'.repeat(10_000), signal);
  await profile.localReply(persona, 'now', signal);
  const bounded = await dialogue(calls.at(-1)!);
  assert.equal(bounded.length, 4);
  assert.equal(bounded[1]!.content, 'b'.repeat(10_000));
  assert.equal(bounded[2]!.role, 'assistant');
});

test('persona resets discard even late replies and changing the chat model starts fresh', async t => {
  const { open, options, calls } = setup(t);
  const profile = open();
  profile.save(options);
  const pending = profile.localReply(persona, 'old conversation', signal);
  profile.resetTurns();
  await pending;
  const other = { name: 'Rae', personality: 'Loves painting.' };
  await profile.localReply(other, 'new conversation', signal);
  const next = await dialogue(calls[1]!);
  assert.equal(next.length, 2);
  assert.match(next[0]!.content, /Rae.*Loves painting/);
  profile.save({ ...profile.view(false), voice: 'system' });
  await profile.localReply(other, 'cont.', signal);
  assert.equal((await dialogue(calls[2]!)).length, 4);
  profile.save({ ...profile.view(false), llm: { ...options.llm, model: 'other' } });
  await profile.localReply(other, 'fresh', signal);
  profile.save({ ...profile.view(false), llmKey: randomUUID() });
  await profile.localReply(other, 'new key', signal);
  await open().localReply(other, 'reopened', signal);
  assert.equal((await dialogue(calls[3]!)).length, 2);
  assert.equal((await dialogue(calls[4]!)).length, 2);
  assert.equal((await dialogue(calls[5]!)).length, 2);
});

test('provider failures never retry elsewhere, read aloud locally or remember failed turns', async t => {
  const { open, options, calls, spoken } = setup(t, async () => new Response('', { status: 403 }));
  const profile = open('account');
  profile.save(options);
  await assert.rejects(profile.localReply(persona, 'old', signal), /declined/);
  await assert.rejects(profile.speak('speak'), /declined/);
  await assert.rejects(profile.localReply(persona, 'new', signal), /declined/);
  assert.equal(spoken.length, 0);
  assert.equal(calls.length, 3);
  assert.equal((await dialogue(calls[2]!)).length, 2);
});

test('a second Windows voice clip waits for the first clip and a cancelled clip never starts', async t => {
  const { open, spoken } = setup(t);
  const profile = open();
  const first = profile.speak('First.');
  const skip = new AbortController();
  const cancelled = profile.speak('Skipped.', skip.signal);
  const last = profile.speak('Last.');
  assert.deepEqual(spoken.map(item => item.text), ['First.']);
  skip.abort();
  const failed = assert.rejects(cancelled, { name: 'AbortError' });
  await Promise.all([first, failed, last]);
  assert.deepEqual(spoken.map(item => item.text), ['First.', 'Last.']);
});

test('caller cancellation, settings changes and closing stop pending work and discard late speech', async t => {
  const { open, options, calls, spoken } = setup(t, () => new Promise<Response>(() => {}));
  const profile = open();
  profile.save(options);
  await assert.rejects(profile.complete(messages, AbortSignal.abort()));
  assert.equal(calls.length, 0);
  const stop = new AbortController();
  const chat = profile.localReply(persona, 'Hi', stop.signal);
  stop.abort();
  await assert.rejects(chat, /cancelled/);
  const clip = profile.speak('Hi');
  profile.save({ ...profile.view(false), voice: 'system' });
  await assert.rejects(clip, /cancelled/);
  const reply = profile.complete(messages);
  const local = profile.speak('Local');
  profile.close();
  await assert.rejects(reply, /cancelled/);
  await assert.rejects(local, { name: 'AbortError' });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.signal.aborted));
  assert.equal(spoken[0]!.signal?.aborted, true);
  assert.equal(profile.view(false).llm.hasKey, false);
  assert.throws(() => profile.save(options), { name: 'AbortError' });
  await assert.rejects(profile.speak('Closed'), { name: 'AbortError' });
  assert.equal(spoken.length, 1);
});
