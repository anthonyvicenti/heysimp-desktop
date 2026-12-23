import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

import type { ModelPart } from '../src/main/hearing';
import type { FromLightWorker, LightWorkerData, ToLightWorker } from '../src/main/lightVoiceWorker';
import { LIGHT_VOICES, LightVoices, plainForVoice, trimQuiet } from '../src/main/lightVoices';
import { DEFAULT_POCKET_VOICES, parseWavMono, PocketTts, type PocketTtsRequest } from '../src/main/pocketTts';

const RATE = 24_000;

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'light-voices-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tone(seconds: number, level = 0.5): Float32Array {
  return Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => level * Math.sin(i / 5));
}

function joined(...parts: Float32Array[]): Float32Array {
  return Float32Array.from(parts.flatMap((part) => [...part]));
}

/** Files of the right size, so nothing is downloaded. */
async function pretendDownload(_base: string, parts: readonly ModelPart[], folder: string, name: string): Promise<void> {
  mkdirSync(path.join(folder, name), { recursive: true });
  for (const part of parts) writeFileSync(path.join(folder, name, part.name), Buffer.alloc(part.bytes));
}

/** Answers as the thread does, and keeps what it was told. */
class StandIn {
  static all: StandIn[] = [];
  readonly told: ToLightWorker[] = [];
  ended = false;
  private readonly heard = new Map<string, (value: never) => void>();

  constructor(readonly data: LightWorkerData, private readonly answers: boolean) {
    StandIn.all.push(this);
    setImmediate(() => this.say({ type: 'ready', sampleRate: RATE }));
  }

  on(event: string, listener: (value: never) => void): void { this.heard.set(event, listener); }
  say(message: FromLightWorker): void { this.heard.get('message')?.(message as never); }
  crash(): void { this.heard.get('error')?.(new Error('out of memory') as never); }
  terminate(): void { this.ended = true; }
  postMessage(message: ToLightWorker): void {
    this.told.push(message);
    if (message.type === 'speak' && this.answers) setImmediate(() => this.say({ type: 'spoken', id: message.id, samples: tone(0.5) }));
  }
}

function lightVoices(folder: string, answers = true, download = pretendDownload): LightVoices {
  StandIn.all = [];
  return new LightVoices(folder, { thread: (data) => new StandIn(data, answers), download });
}

test('a light voice is downloaded once, and voices of one model share its thread', async (t) => {
  const folder = tempDir(t);
  const downloads: string[] = [];
  const light = lightVoices(folder, true, async (...args) => { downloads.push(args[3]); await pretendDownload(...args); });
  assert.equal(light.isInstalled('pocket18m-eve'), false);
  await assert.rejects(light.speak('Hi.', 'pocket18m-eve'), /not downloaded/);

  await Promise.all([light.install('pocket18m-eve'), light.install('pocket18m-eve')]);
  await light.install('pocket18m-jane');
  assert.deepEqual(downloads, ['pocket-tts-18m', 'pocket-tts-18m-eve', 'pocket-tts-18m-jane']);

  await light.speak('Wait — what?', 'pocket18m-eve');
  await light.speak('Hi.', 'pocket18m-jane');
  assert.equal(StandIn.all.length, 1);
  assert.deepEqual(StandIn.all[0]!.told.map((m) => m.type === 'speak' && m.text), ['Wait, what?', 'Hi.']);
  assert.equal(JSON.parse(StandIn.all[0]!.data.config!).flow_lm.flow_type, 'drifting');

  await light.install('phonon');
  await light.speak('Hi.', 'phonon');
  assert.equal(StandIn.all.length, 2);
  assert.equal(StandIn.all[0]!.ended, true, 'only the model in use stays in memory');
  assert.ok(existsSync(StandIn.all[1]!.data.config!));
});

test('a light voice can be cut off, and starts again after its thread fails', async (t) => {
  const light = lightVoices(tempDir(t), false);
  await light.install('phonon');
  const cut = new AbortController();
  const stopped = light.speak('A long line.', 'phonon', cut.signal);
  cut.abort();
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.deepEqual(StandIn.all[0]!.told.map((m) => m.type), ['speak', 'cancel']);

  const failed = light.speak('Another.', 'phonon');
  StandIn.all[0]!.crash();
  await assert.rejects(failed, /out of memory/);
  const next = light.speak('Again.', 'phonon');
  assert.equal(StandIn.all.length, 2);
  light.close();
  await assert.rejects(next, { name: 'AbortError' });
});

test('trimQuiet cuts the wait before a line and overlong pauses, and leaves normal ones', () => {
  const quiet = (seconds: number): Float32Array => tone(seconds, 0.001);
  const seconds = (samples: Float32Array): number => Math.round((samples.length / RATE) * 100) / 100;
  assert.equal(seconds(trimQuiet(joined(quiet(0.6), tone(1), quiet(0.3), tone(1), quiet(0.6)), RATE)), 2.5);
  assert.equal(seconds(trimQuiet(joined(tone(1), quiet(2.1), tone(1)), RATE)), 2.44);
  assert.equal(trimQuiet(new Float32Array(100), RATE).length, 100);
  assert.equal(plainForVoice('“It’s late” – go'), '"It\'s late", go');
});

test('PocketTts lists the light voices, uses a stand-in until one is there, and then does without the full model', async (t) => {
  const root = tempDir(t);
  const models = path.join(root, 'models');
  const full = path.join(models, 'pocket-tts-int8');
  mkdirSync(full, { recursive: true });
  for (const name of ['lm_flow.int8.onnx', 'lm_main.int8.onnx', 'encoder.onnx', 'decoder.int8.onnx', 'text_conditioner.onnx', 'vocab.json', 'token_scores.json']) {
    writeFileSync(path.join(full, name), 'stub');
  }
  let loads = 0;
  const asked: PocketTtsRequest[] = [];
  let finish = (): void => {};
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const light = lightVoices(models, true, async (...args) => { await gate; await pretendDownload(...args); });
  const ports = {
    light,
    downloadPresets: true,
    request: (async () => new Response(null, { status: 404 })) as typeof fetch,
    loadTts: async () => {
      loads += 1;
      return { sampleRate: RATE, generateAsync: async (r: PocketTtsRequest) => { asked.push(r); return { samples: tone(1), sampleRate: RATE }; } };
    },
  };
  const tts = new PocketTts(models, path.join(root, 'voices'), undefined, ports);
  t.after(() => tts.close());
  for (const { id } of LIGHT_VOICES) {
    assert.ok(tts.listVoices().some((v) => v.id === id));
    await assert.rejects(tts.deleteVoice(id), /built-in/);
  }
  assert.ok(LIGHT_VOICES.every((v) => DEFAULT_POCKET_VOICES.some((p) => p.id === v.standIn)));

  assert.equal(tts.usesLight('phonon'), false);
  await tts.speak('Hello.', { voiceId: 'phonon' });
  assert.equal(asked.length, 1, 'the full model spoke meanwhile');
  assert.equal(asked[0]!.generationConfig?.silenceScale, 1, 'pauses are not shortened');

  finish();
  await tts.ensurePresetVoice('phonon');
  assert.equal(tts.usesLight('phonon'), true);
  const { samples } = parseWavMono(Buffer.from(await tts.speak('Hello.', { voiceId: 'phonon' }), 'base64'));
  assert.equal(samples.length, 0.5 * RATE);
  assert.equal(asked.length, 1);

  // The light voice stops working: the full model says the line in the closest voice.
  t.mock.method(light, 'speak', async () => { throw new Error('out of memory'); });
  await tts.speak('Hello.', { voiceId: 'phonon' });
  assert.equal(asked.length, 2);
  t.mock.restoreAll();
  asked.length = 0;
  loads = 0;

  const fresh = new PocketTts(models, path.join(root, 'voices'), undefined, ports);
  await fresh.warmup('phonon');
  await fresh.speak('Hello.', { voiceId: 'phonon' });
  assert.equal(loads, 0, 'a light voice never loads the full model');
});
