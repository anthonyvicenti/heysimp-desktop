import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import type { ChatRequest, ChatStream, SpeechRequest } from '../../../engine/core/worker/client.ts';
import type { ProviderOptions } from '../../src/lib/providers';
import type { Message } from '../../src/main/customProvider';
import { ProviderProfile } from '../../src/main/providerProfile';
import { ProviderWorker } from '../../src/main/providerWorker';

const messages: Message[] = [
  { role: 'system', content: 'Speak as a helpful friend.' },
  { role: 'user', content: 'Hello!' },
];
const chat: ChatRequest = { model: 'hosted-chat', messages, feature: 'chat', maxTokens: 200, temperature: 0.6 };
const speech: SpeechRequest = { voice: 'hosted-voice', text: 'Good morning.', feature: 'voice', emotion: 'happy' };
const mp3 = Uint8Array.of(0xff, 0xfb, 0x90, 0x64, 0, 1, 2, 3, 4, 5, 6, 7);
const wav = new Uint8Array(48);
wav.set(Buffer.from('RIFF'));
wav.set(Buffer.from('WAVE'), 8);

async function consume(result: Promise<ChatStream>) {
  const stream = await result;
  const chunks: string[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return { chunks, usage: stream.usage };
}

function fixture(t: TestContext) {
  const account = randomUUID();
  const llmKey = randomUUID();
  const ttsKey = randomUUID();
  const hosted: Request[] = [];
  const providers: Request[] = [];
  const agent: Message[][] = [];
  const system: { text: string; voice?: string }[] = [];
  const notices: string[] = [];
  let tokenReads = 0;
  let fail = false;
  const profile = new ProviderProfile('unused', true, {
    available: () => false,
    seal: () => assert.fail('Test profile is in memory only'),
    open: () => assert.fail('Test profile is in memory only'),
  }, {
    async speak(text, signal, voice) {
      signal?.throwIfAborted();
      system.push({ text, voice });
      if (fail) throw Error('System voice unavailable');
      return Buffer.from(wav).toString('base64');
    },
  }, async (url, init) => {
    const request = new Request(url, init);
    providers.push(request);
    if (fail) return new Response(llmKey + ttsKey, { status: 403 });
    if (request.url.endsWith('/audio/speech')) return new Response(mp3, { headers: { 'Content-Type': 'audio/mpeg' } });
    if (request.url.endsWith('/api/chat')) return Response.json({ done: true, message: { content: 'Local answer.' } });
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'Custom answer.' } }] });
  });
  function choose(chat: ProviderOptions['chat'], voice: ProviderOptions['voice']) {
    profile.save({
      chat, voice, systemVoice: 'System voice',
      ollama: { url: 'http://127.0.0.1:11434', model: 'local:latest' },
      llm: { url: 'https://chat.invalid/v1', model: 'custom-chat', hasKey: false },
      tts: { url: 'https://voice.invalid/v1', model: 'custom-speech', voice: 'custom-voice', hasKey: false },
      llmKey, ttsKey,
    });
  }
  const worker = new ProviderWorker({
    baseUrl: 'https://worker.invalid',
    getToken: async () => { tokenReads++; return account; },
    timezone: () => 'Etc/UTC',
    fetch: async (url, init) => {
      hosted.push(new Request(url, init));
      if (url.endsWith('/speech')) return new Response(mp3, { headers: { 'Content-Type': 'audio/mpeg' } });
      if (url.endsWith('/embed')) return Response.json({ vectors: [[1, 2, 3]] });
      return new Response([
        'data: {"choices":[{"delta":{"content":"Hosted "}}]}',
        'data: {"choices":[{"delta":{"content":"answer."}}]}',
        'data: {"usage":{"prompt_tokens":7,"completion_tokens":2}}',
        'data: [DONE]', '',
      ].join('\n\n'), { headers: { 'Content-Type': 'text/event-stream' } });
    },
  }, {
    profile,
    agent: async (input, signal) => {
      signal?.throwIfAborted();
      agent.push(input);
      if (fail) throw Error('Agent unavailable');
      return 'Agent answer.';
    },
    notice: text => notices.push(text),
  });
  function checkIsolation() {
    assert.equal(tokenReads, hosted.length);
    for (const request of hosted) {
      assert.equal(request.headers.get('authorization'), 'Bearer ' + account);
      assert.equal(request.headers.get('x-timezone'), 'Etc/UTC');
    }
    for (const request of providers) {
      const expected = request.url.startsWith('https://chat.invalid/') ? llmKey
        : request.url.startsWith('https://voice.invalid/') ? ttsKey : undefined;
      assert.equal(request.headers.get('authorization'), expected ? 'Bearer ' + expected : null);
      assert.equal(request.headers.has('x-timezone'), false);
    }
    const visible = JSON.stringify({ notices, agent, profile: profile.view(false) });
    for (const marker of [account, llmKey, ttsKey]) assert.equal(visible.includes(marker), false);
  }
  t.after(() => {
    try { checkIsolation(); } finally { profile.close(); }
  });
  return { worker, choose, hosted, providers, agent, system, notices, profile, fail: () => { fail = true; } };
}

test('signed-in defaults preserve the hosted stream, token accounting and speech clip', async t => {
  const { worker, hosted, providers, agent, system } = fixture(t);
  assert.deepEqual(await consume(worker.chat(chat)), {
    chunks: ['Hosted ', 'answer.'], usage: { promptTokens: 7, completionTokens: 2, cost: null },
  });
  const clip = await worker.speech(speech);
  assert.equal(clip.mime, 'audio/mpeg');
  assert.deepEqual([...clip.audio], [...mp3]);
  assert.deepEqual(hosted.map(r => r.url), ['https://worker.invalid/v1/chat', 'https://worker.invalid/v1/speech']);
  assert.deepEqual(await hosted[0].json(), { model: chat.model, messages, feature: 'chat', temperature: 0.6, max_tokens: 200 });
  assert.deepEqual(await hosted[1].json(), speech);
  assert.equal(providers.length + agent.length + system.length, 0);
});

test('chat and call use a chosen compatible model and voice without passing account fields', async t => {
  const { worker, choose, hosted, providers } = fixture(t);
  choose('compatible', 'compatible');
  for (const feature of ['chat', 'call'] as const) {
    assert.deepEqual(await consume(worker.chat({ ...chat, feature })), { chunks: ['Custom answer.'], usage: null });
    const clip = await worker.speech({ ...speech, feature: feature === 'call' ? 'call' : 'voice' });
    assert.equal(clip.mime, 'audio/mpeg');
    assert.deepEqual([...clip.audio], [...mp3]);
  }
  assert.equal(hosted.length, 0);
  assert.equal(providers.length, 4);
  for (const request of providers) {
    if (request.url === 'https://chat.invalid/v1/chat/completions') {
      assert.deepEqual(await request.json(), { model: 'custom-chat', stream: false, messages });
    } else {
      assert.equal(request.url, 'https://voice.invalid/v1/audio/speech');
      assert.deepEqual(await request.json(), {
        input: speech.text, model: 'custom-speech', voice: 'custom-voice', response_format: 'mp3',
      });
    }
  }
});

test('chat and voice selections work independently across hosted, Ollama, agent and system voice', async t => {
  const { worker, choose, hosted, providers, agent, system } = fixture(t);
  choose('ollama', 'heysimp');
  assert.deepEqual(await consume(worker.chat({ ...chat, feature: 'call' })), { chunks: ['Local answer.'], usage: null });
  assert.equal(providers[0].url, 'http://127.0.0.1:11434/api/chat');
  assert.deepEqual(await providers[0].json(), { model: 'local:latest', messages, stream: false });
  assert.equal((await worker.speech(speech)).mime, 'audio/mpeg');
  choose('heysimp', 'system');
  assert.deepEqual((await consume(worker.chat(chat))).chunks, ['Hosted ', 'answer.']);
  const clip = await worker.speech({ ...speech, feature: 'call' });
  assert.equal(clip.mime, 'audio/wav');
  assert.deepEqual([...clip.audio], [...wav]);
  assert.deepEqual(system, [{ text: speech.text, voice: 'System voice' }]);
  choose('agent', 'system');
  for (const feature of ['chat', 'call'] as const) {
    assert.deepEqual(await consume(worker.chat({ ...chat, feature })), { chunks: ['Agent answer.'], usage: null });
  }
  assert.deepEqual(agent, [messages, messages]);
  assert.equal(providers.length, 1);
  assert.deepEqual(hosted.map(r => r.url), ['https://worker.invalid/v1/speech', 'https://worker.invalid/v1/chat']);
});

test('memory, character work and embeddings stay hosted with custom chat and speech selected', async t => {
  const { worker, choose, hosted, providers, agent } = fixture(t);
  choose('compatible', 'compatible');
  for (const feature of ['memory', 'character'] as const) {
    const result = await consume(worker.chat({ ...chat, feature }));
    assert.deepEqual(result.chunks, ['Hosted ', 'answer.']);
  }
  assert.deepEqual(await worker.embed(['A private memory.']), [[1, 2, 3]]);
  assert.deepEqual(await Promise.all(hosted.map(async request => (await request.json()).feature)),
    ['memory', 'character', 'memory']);
  assert.equal(hosted[2].url, 'https://worker.invalid/v1/embed');
  assert.equal(providers.length + agent.length, 0);
});

test('an unavailable or cancelled provider never falls back to hosted chat or speech', async t => {
  const { worker, choose, hosted, providers, agent, notices, fail } = fixture(t);
  choose('compatible', 'compatible');
  const aborted = AbortSignal.abort();
  await assert.rejects(consume(worker.chat(chat, aborted)));
  await assert.rejects(worker.speech(speech, aborted));
  assert.equal(providers.length, 0);
  assert.deepEqual(notices, []);
  fail();
  await assert.rejects(consume(worker.chat(chat)));
  await assert.rejects(worker.speech(speech));
  choose('agent', 'system');
  await assert.rejects(consume(worker.chat({ ...chat, feature: 'call' })));
  await assert.rejects(worker.speech({ ...speech, feature: 'call' }));
  assert.equal(providers.length, 2);
  assert.equal(agent.length, 1);
  assert.equal(hosted.length, 0);
  assert.equal(notices.length, 4);
});

test('cancelling before reading the custom stream suppresses the answer, and a closed profile cannot switch to hosted', async t => {
  const { worker, choose, hosted, providers, agent, notices, profile } = fixture(t);
  choose('agent', 'compatible');
  const turn = new AbortController();
  const result = await worker.chat(chat, turn.signal);
  turn.abort();
  await assert.rejects(consume(Promise.resolve(result)), { name: 'AbortError' });
  profile.close();
  await assert.rejects(consume(worker.chat(chat)));
  await assert.rejects(worker.speech(speech));
  assert.equal(agent.length, 1);
  assert.equal(hosted.length + providers.length, 0);
  assert.deepEqual(notices, []);
});
