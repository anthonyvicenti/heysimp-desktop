import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { hasSpeech, LocalSpeech, LocalUtterances } from '../src/main/localSpeech';

const text = 'example model';
const part = {
  name: 'words.txt',
  bytes: text.length,
  sha256: createHash('sha256').update(text).digest('hex'),
};
const voice = (length = 3200) => Float32Array.from({ length },
  (_, i) => Math.sin(i * Math.PI / 40) * (0.08 + 0.04 * Math.sin(i / 300)));
function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'local-speech-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function engine(answer: () => Promise<string> = async () => '  hello   world ') {
  return {
    createStream: () => ({
      acceptWaveform({ sampleRate }: { sampleRate: number }) { assert.equal(sampleRate, 16000); },
    }),
    async decodeAsync() { return { text: await answer() }; },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const pending = new Promise<T>(done => { resolve = done; });
  return { pending, resolve };
}

test('a verified portable model opens directly, once, without a cache or a network request', async t => {
  const bundled = temp(t);
  writeFileSync(join(bundled, part.name), text);
  const cache = join(bundled, 'not created');
  let loads = 0;
  const speech = new LocalSpeech(cache, bundled, {
    parts: [part],
    request: async () => assert.fail('Unexpected download'),
    load: async dir => { loads++; assert.equal(dir, bundled); return engine(); },
  });
  const progress: number[] = [];
  await Promise.all([speech.prepare(n => progress.push(n)), speech.prepare()]);
  assert.equal(speech.ready, true);
  assert.deepEqual(progress, [0, 0.99, 1]);
  assert.equal(await speech.transcribe(voice()), 'hello world');
  assert.equal(loads, 1);
  assert.equal(existsSync(cache), false);
  speech.close();
  assert.equal(speech.ready, false);
  writeFileSync(join(bundled, part.name), 'x'.repeat(text.length));
  await assert.rejects(speech.prepare(), /damaged/);
  assert.equal(loads, 1);
});

test('a configured but missing portable model folder cannot trigger a download', async t => {
  const dir = temp(t);
  const speech = new LocalSpeech(dir, join(dir, 'missing'), {
    request: async () => assert.fail('Unexpected network fallback'),
    load: async () => assert.fail('Unexpected native model load'),
  });
  await assert.rejects(speech.prepare(), /missing/);
  assert.equal(speech.ready, false);
});

test('interrupted Whisper downloads resume at the saved byte and reopen offline after verification', async t => {
  const dir = temp(t);
  let requests = 0;
  const speech = new LocalSpeech(dir, undefined, {
    parts: [part], load: async path => {
      assert.equal(readFileSync(join(path, part.name), 'utf8'), text);
      return engine();
    },
    request: async (url, options) => {
      assert.match(String(url), /^https:\/\/huggingface.co\/csukuangfj\/sherpa-onnx-whisper-tiny.en\/resolve\/[a-f0-9]{40}\/words.txt$/);
      assert.equal(options?.credentials, 'omit');
      const range = new Headers(options?.headers).get('range');
      if (++requests === 1) {
        assert.equal(range, null);
        return new Response(text.slice(0, 5));
      }
      assert.equal(range, 'bytes=5-');
      return new Response(text.slice(5), { status: 206, headers: { 'Content-Range': 'bytes 5-12/13' } });
    },
  });
  const positions: number[] = [];
  await assert.rejects(speech.prepare(n => positions.push(n)), /resume/);
  assert.ok(positions.some(n => n > 0 && n < 1));
  assert.equal(speech.ready, false);
  await speech.prepare();
  speech.close();
  await speech.prepare();
  assert.equal(requests, 2);
  speech.close();
});

test('reject a wrong range, tolerate a full restart and repair a corrupt resume prefix', async t => {
  for (const resume of [true, false]) {
    const dir = temp(t);
    const ranges: (string | null)[] = [];
    const speech = new LocalSpeech(dir, undefined, {
      parts: [part], load: async () => engine(),
      request: async (_url, options) => {
        ranges.push(new Headers(options?.headers).get('range'));
        if (ranges.length === 1) return new Response('bad');
        if (ranges.length === 2) return new Response('bad', { status: 206, headers: { 'Content-Range': 'bytes 4-12/13' } });
        if (resume && ranges.length === 3) {
          return new Response(text.slice(3), { status: 206, headers: { 'Content-Range': 'bytes 3-12/13' } });
        }
        return new Response(text);
      },
    });
    await assert.rejects(speech.prepare(), /resume/);
    await assert.rejects(speech.prepare(), /download/);
    await speech.prepare();
    assert.deepEqual(ranges, resume ? [null, 'bytes=3-', 'bytes=3-', null] : [null, 'bytes=3-', 'bytes=3-']);
    speech.close();
  }
});

test('oversized data, changed bytes and failed requests cannot reach the native recognizer', async t => {
  const replies = [new Response(text + '!'), new Response('x'.repeat(text.length)), new Response('', { status: 503 })];
  const speech = new LocalSpeech(temp(t), undefined, {
    parts: [part], request: async () => replies.shift()!, load: async () => assert.fail('Unverified model loaded'),
  });
  await assert.rejects(speech.prepare(), /size/);
  await assert.rejects(speech.prepare(), /verification/);
  await assert.rejects(speech.prepare(), /download/);
  assert.equal(speech.ready, false);
});

test('canceling model preparation drops a late result and allows a clean retry', async t => {
  const started = deferred<void>();
  const release = deferred<void>();
  const speech = new LocalSpeech(temp(t), undefined, {
    parts: [part], request: async () => new Response(text),
    load: async () => { started.resolve(); await release.pending; return engine(); },
  });
  const preparing = speech.prepare();
  await started.pending;
  speech.close();
  release.resolve();
  await assert.rejects(preparing, { name: 'AbortError' });
  assert.equal(speech.ready, false);
  await speech.prepare();
  assert.equal(speech.ready, true);
  speech.close();
});

test('ignore silence, bound the decode queue and discard any words arriving after close', async t => {
  const started = deferred<void>();
  const reply = deferred<string>();
  let count = 0;
  const speech = new LocalSpeech(temp(t), undefined, {
    parts: [], load: async () => engine(async () => { count++; started.resolve(); return reply.pending; }),
  });
  assert.equal(await speech.transcribe(new Float32Array(16000)), '');
  assert.equal(speech.ready, false);
  await assert.rejects(speech.transcribe(voice(30 * 16000 + 1)), /30 seconds/);
  await assert.rejects(speech.transcribe(voice().fill(NaN, 0, 1)), /Invalid/);
  const first = speech.transcribe(voice());
  await started.pending;
  const next = speech.transcribe(voice());
  await assert.rejects(speech.transcribe(voice()), /still listening/);
  speech.close();
  reply.resolve('obsolete');
  await Promise.all([first, next].map(line => assert.rejects(line, { name: 'AbortError' })));
  assert.equal(count, 1);
});

test('voice activity ignores short noise, detects pauses across chunk boundaries and limits long speech', () => {
  const lines: Float32Array[] = [];
  const mic = new LocalUtterances(line => lines.push(line));
  mic.accept(new Float32Array(32000));
  mic.accept(voice(320));
  mic.accept(new Float32Array(16000));
  assert.equal(lines.length, 0);
  const line = voice();
  for (let n = 0; n < 25; n++) mic.accept(line.subarray(n * 128, (n + 1) * 128));
  assert.equal(mic.active, true);
  mic.accept(new Float32Array(22 * 320));
  assert.equal(lines.length, 0);
  mic.accept(new Float32Array(320));
  assert.equal(lines.length, 1);
  assert.ok(hasSpeech(lines[0]!));
  assert.equal(lines[0]!.length, (10 + 10 + 23) * 320);
  mic.accept(voice());
  mic.reset();
  mic.flush();
  assert.equal(lines.length, 1);
  mic.accept(voice(31 * 16000));
  mic.flush();
  assert.deepEqual(lines.map(line => line.length).slice(1), [30 * 16000, 16000]);
});

const zira = { name: 'Microsoft Zira Desktop', female: true, english: true };
const david = { name: 'Microsoft David Desktop', female: false, english: true, current: true };

function wave() {
  const bytes = Buffer.alloc(100);
  bytes.write('RIFF');
  bytes.write('WAVE', 8);
  return bytes;
}

test('Windows voice discovery prefers Zira, keeps every feminine voice first and accepts exact overrides', async t => {
  const other = { name: "Zoë's Desktop", female: true, english: false };
  const installed = [david, other, zira, zira];
  const sent: unknown[] = [];
  let queries = 0;
  const speech = new LocalSpeech(temp(t), undefined, {
    renderWave: async (_program, args, input) => {
      if (!input) {
        queries++;
        return Buffer.from(JSON.stringify(installed));
      }
      assert.ok(!args.join(' ').includes(other.name));
      sent.push(JSON.parse(input));
      return wave();
    },
  });
  const choices = await speech.voices();
  assert.deepEqual(choices, [zira.name, other.name, david.name]);
  choices[0] = 'Changed on the page';
  await speech.speak('automatic');
  await speech.speak('selected', undefined, other.name);
  await speech.speak('selected', undefined, david.name);
  await speech.speak('reset', undefined, '');
  assert.equal(queries, 1);
  assert.deepEqual(sent, [
    { name: zira.name, text: 'automatic' },
    { name: other.name, text: 'selected' },
    { name: david.name, text: 'selected' },
    { name: zira.name, text: 'reset' },
  ]);
  await assert.rejects(speech.speak('no', undefined, other.name.toLowerCase()), /unavailable/);
  installed.splice(1);
  assert.deepEqual(await speech.voices(), [david.name]);
  await assert.rejects(speech.speak('no', undefined, zira.name), /unavailable/);
  assert.equal(sent.length, 4);
});

test('the first reply chooses an installed feminine voice, then falls back to the system default when needed', async t => {
  const other = { name: 'Another installed voice', female: false, english: true };
  const woman = { name: 'Microsoft Hazel Desktop', female: true, english: true };
  const installed = [david, other, woman];
  const names: string[] = [];
  const speech = new LocalSpeech(temp(t), undefined, {
    renderWave: async (_program, _args, input) => {
      if (!input) return Buffer.from(JSON.stringify(installed));
      names.push((JSON.parse(input) as { name: string }).name);
      return wave();
    },
  });
  await speech.speak('Hi', new AbortController().signal);
  installed.pop();
  await speech.voices();
  await speech.speak('Hi again');
  assert.deepEqual(names, [woman.name, david.name]);
});

test('no usable voices, unreadable inventory and shutdown cannot start local speech', async t => {
  const reply = deferred<Buffer>();
  const responses = [Buffer.from('[]'), Buffer.from('not JSON')];
  const speech = new LocalSpeech(temp(t), undefined, {
    renderWave: async (_program, _args, input) => {
      assert.equal(input, '');
      return responses.shift() ?? reply.pending;
    },
  });
  await assert.rejects(speech.speak('hello'), /Install a Windows/);
  await assert.rejects(speech.voices(), /Could not list/);
  const pending = speech.voices();
  speech.close();
  reply.resolve(Buffer.from(JSON.stringify([zira])));
  await assert.rejects(pending, { name: 'AbortError' });
});

test('Windows replies and names travel unchanged as stdin data, with only WAV bytes for the avatar', async t => {
  const wav = wave();
  const text = "A line with 'quotes', $dollars and ☕.";
  let invocation: string[] = [];
  const speech = new LocalSpeech(temp(t), undefined, {
    renderWave: async (program, args, stdin) => {
      assert.match(program, /^[A-Z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
      if (!stdin) return Buffer.from(JSON.stringify([zira]));
      assert.deepEqual(JSON.parse(stdin), { name: zira.name, text });
      assert.ok(!args.join(' ').includes(zira.name));
      assert.ok(!args.join(' ').includes(text));
      invocation = args;
      return wav;
    },
  });
  assert.equal(await speech.speak(text), wav.toString('base64'));
  assert.ok(invocation.includes('-NoProfile'));
  await assert.rejects(speech.speak('  '), /shorter/);
  wav.write('nope');
  await assert.rejects(speech.speak(text), /playable/);
});

test('cancel, replacement and shutdown invalidate in-flight local voice output', async t => {
  const reply = deferred<Buffer>();
  const speech = new LocalSpeech(temp(t), undefined, {
    renderWave: async (_program, _args, input) => input ? reply.pending : Buffer.from(JSON.stringify([zira])),
  });
  await speech.voices();
  const stop = new AbortController();
  const canceled = speech.speak('first', stop.signal);
  stop.abort();
  const replaced = speech.speak('second');
  const closed = speech.speak('third');
  speech.close();
  reply.resolve(Buffer.alloc(100));
  await Promise.all([canceled, replaced, closed].map(line => assert.rejects(line, { name: 'AbortError' })));
});
