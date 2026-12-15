import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  customChat, customSpeak, listOllama, validateUrl, type Endpoint, type Message,
} from '../src/main/customProvider.ts';

const local = 'http://127.0.0.1:11434';
const compatible: Endpoint = { url: 'https://provider.invalid/v1/', model: 'test-model' };
const messages: Message[] = [
  { role: 'system', content: 'Be warm.' },
  { role: 'user', content: 'Hi' },
  { role: 'assistant', content: 'Hello!' },
  { role: 'user', content: 'How are you?' },
];

test('endpoint normalization keeps the base path and restricts HTTP and Ollama to loopback', () => {
  assert.equal(validateUrl(local + '/', true), local);
  assert.equal(validateUrl('http://127.0.0.1:8880/v1///'), 'http://127.0.0.1:8880/v1');
  assert.equal(validateUrl('  HTTPS://Provider.Invalid:443/custom/v1/ '), 'https://provider.invalid/custom/v1');
  for (const base of ['http://localhost:9000', 'http://[::1]:9000', 'https://127.0.0.1:9000']) {
    assert.equal(validateUrl(base, true), base);
  }
  assert.throws(() => validateUrl(compatible.url, true), /local Ollama/);
  for (const bad of [
    'file:///v1', 'ftp://localhost', 'http://localhost.invalid', 'http://127.0.0.1.invalid',
    'http://192.168.0.1:9000', 'http://0.0.0.0', 'http://127.0.0.1:70000',
    'https://user@provider.invalid', 'https://@localhost/', 'https://name:password@localhost/',
    local + '?', local + '#', local + '/api?query=anything', local + '/#tag', local + '\\v1',
    'https:///provider.invalid', 'http:/localhost', 'localhost:8000', 'not a url',
  ]) assert.throws(() => validateUrl(bad), /base URL/);
});

test('compatible chat sends only the requested dialogue and keeps the key in the authorization header', async () => {
  const key = randomUUID();
  const config = { ...compatible, key, voice: 'ignored' };
  const observed: Request[] = [];
  const request: typeof fetch = async (url, init) => {
    observed.push(new Request(url, init));
    return Response.json({ choices: [{ message: { role: 'assistant', content: '  Very well.  ' } }] });
  };
  const answer = await customChat('compatible', config, messages, undefined, request);
  assert.equal(answer, 'Very well.');
  assert.equal(observed.length, 1);
  const call = observed[0]!;
  assert.equal(call.url, 'https://provider.invalid/v1/chat/completions');
  assert.equal(call.method, 'POST');
  assert.equal(call.credentials, 'omit');
  assert.equal(call.redirect, 'error');
  assert.equal(call.cache, 'no-store');
  assert.equal(call.headers.get('Content-Type'), 'application/json');
  assert.equal(call.headers.get('Authorization'), 'Bearer ' + key);
  assert.deepEqual(await call.json(), { model: config.model, messages, stream: false });
});

test('Ollama lists distinct local chat models and accepts a single non-streaming native turn without a key', async () => {
  const calls: Request[] = [];
  const model = 'fixture/model:latest';
  const request: typeof fetch = async (url, init) => {
    const call = new Request(url, init);
    calls.push(call);
    if (call.method === 'GET') return Response.json({
      models: [
        { name: model, model, size: 100, capabilities: ['completion'], details: { format: 'gguf' } },
        { name: model }, { name: 'chat' }, { name: 'unused', capabilities: ['embedding'] },
        { name: 'online:cloud' }, { name: 'a-Cloud-variant' }, { name: 'remote', remote_model: 'm' },
        { name: 'remote2', details: { remote_host: 'elsewhere' } }, { name: 'other', model: 'changed' },
        { name: 'empty', size: 0 }, { name: ' ' }, null,
      ],
    });
    return Response.json({ done: true, message: { role: 'assistant', content: 'Hello.' } });
  };
  assert.deepEqual(await listOllama(local, undefined, request), [model, 'chat']);
  const config = { url: local, model, key: randomUUID() };
  assert.equal(await customChat('ollama', config, messages, undefined, request), 'Hello.');
  assert.deepEqual(calls.map(c => [c.method, c.url]), [['GET', local + '/api/tags'], ['POST', local + '/api/chat']]);
  for (const call of calls) {
    assert.equal(call.headers.has('authorization'), false);
    assert.equal(call.redirect, 'error');
  }
  assert.deepEqual(await calls[1]!.json(), { model, messages, stream: false });
  await assert.rejects(customChat('ollama', { ...config, model: 'abc:cloud' }, messages, undefined, request));
  await assert.rejects(customChat('ollama', compatible, messages, undefined, request));
  await assert.rejects(listOllama(compatible.url, undefined, request));
  assert.equal(calls.length, 2);
});

test('speech returns bare avatar-ready MP3 or WAV bytes and rejects non-audio responses', async () => {
  const wav = new Uint8Array(48);
  wav.set(Buffer.from('RIFF'));
  wav.set(Buffer.from('WAVE'), 8);
  const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 1, 2, 3, 4, 5, 6, 7]);
  const config = { ...compatible, key: randomUUID(), voice: 'example' };
  const calls: Request[] = [];
  for (const audio of [mp3, wav]) {
    const result = await customSpeak(config, 'Good morning.', undefined, async (url, init) => {
      calls.push(new Request(url, init));
      return new Response(audio);
    });
    assert.deepEqual(Buffer.from(atob(result), 'binary'), Buffer.from(audio));
  }
  for (const call of calls) {
    assert.equal(call.url, 'https://provider.invalid/v1/audio/speech');
    assert.equal(call.method, 'POST');
    assert.equal(call.redirect, 'error');
    assert.equal(call.headers.get('Authorization'), 'Bearer ' + config.key);
    assert.deepEqual(await call.json(), {
      model: config.model, input: 'Good morning.', voice: 'example', response_format: 'mp3',
    });
  }
  await assert.rejects(customSpeak(config, 'Hi', undefined, async () => Response.json({ message: 'oops' })), /MP3 or WAV/);
});

test('bad input, malformed replies, redirects and service failures never expose provider credentials', async () => {
  const marker = randomUUID();
  const config = { ...compatible, key: marker };
  const safe = (error: unknown) => error instanceof Error && !String(error.stack).includes(marker);
  assert.throws(() => validateUrl('https://user:' + marker + '@provider.invalid'), safe);
  for (const request of [
    async () => { throw Error('diagnostic ' + marker); },
    async () => new Response(marker, { status: 401, statusText: marker }),
    async () => new Response(marker, { status: 307, headers: { Location: compatible.url + marker } }),
    async () => new Response('{"broken":' + marker),
    async () => Response.json({ error: marker }),
    async () => Response.json({ choices: [{ message: { content: 'x'.repeat(4001) } }] }),
    async () => Response.json({ choices: [{ message: { role: 'system', content: marker } }] }),
    async () => Response.json({ choices: [{ message: { content: ' ' } }] }),
  ]) await assert.rejects(customChat('compatible', config, messages, undefined, request), safe);
  let contacted = false;
  const forbidden: typeof fetch = async () => { contacted = true; throw Error(); };
  await assert.rejects(customChat('compatible', { ...config, key: marker + '\n' }, messages, undefined, forbidden), safe);
  await assert.rejects(customChat('compatible', config, [], undefined, forbidden), safe);
  await assert.rejects(customSpeak(config, 'a'.repeat(4001), undefined, forbidden), safe);
  await assert.rejects(customChat('compatible', config, messages, AbortSignal.abort(Error(marker)), forbidden), safe);
  assert.equal(contacted, false);
});

test('size limits apply to both advertised and streamed bytes, cancelling an oversized body', async () => {
  let cancelled = 0;
  const oversized = (advertise: boolean) => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(512 * 1024)); },
    cancel() { cancelled++; },
  }), { headers: advertise ? { 'Content-Length': String(13 * 1024 * 1024) } : {} });
  await assert.rejects(customChat('compatible', compatible, messages, undefined, async () => oversized(false)));
  await assert.rejects(customSpeak(compatible, 'Hi', undefined, async () => oversized(true)));
  assert.equal(cancelled, 2);
});

test('the deadline and user cancellation release a stalled provider even when it ignores the signal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let active: AbortSignal | undefined;
  const stalled: typeof fetch = async (_url, init) => {
    active = init?.signal ?? undefined;
    return new Promise<Response>(() => {});
  };
  const list = listOllama(local, undefined, stalled);
  t.mock.timers.tick(8_000);
  await assert.rejects(list, /timed out/);
  assert.equal(active?.aborted, true);
  const controller = new AbortController();
  const chat = customChat('compatible', compatible, messages, controller.signal, stalled);
  controller.abort(new Error('private reason'));
  await assert.rejects(chat, /^Error: Request cancelled\.$/);
  assert.equal(active?.aborted, true);
  let cancelled = false;
  const waitingForAudio = customSpeak(compatible, 'Hello', undefined, async () =>
    new Response(new ReadableStream({ cancel() { cancelled = true; } })));
  await Promise.resolve();
  t.mock.timers.tick(60_000);
  await assert.rejects(waitingForAudio, /timed out/);
  assert.equal(cancelled, true);
});
