import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  DEFAULT_POCKET_NUM_STEPS,
  DEFAULT_POCKET_VOICES,
  encodeWavPcm16,
  MAX_SYNTHESIS_REF_SECONDS,
  optimalPocketThreads,
  parseWavMono,
  PocketTts,
  trimReferenceWave,
  type PocketTtsEngine,
  type PocketTtsRequest,
} from '../src/main/pocketTts';

const INT8_MODEL_FILES = [
  'lm_flow.int8.onnx',
  'lm_main.int8.onnx',
  'encoder.onnx',
  'decoder.int8.onnx',
  'text_conditioner.onnx',
  'vocab.json',
  'token_scores.json',
] as const;

const UNQUANTIZED_MODEL_FILES = [
  'lm_flow.onnx',
  'lm_main.onnx',
  'encoder.onnx',
  'decoder.onnx',
  'text_conditioner.onnx',
  'vocab.json',
  'token_scores.json',
] as const;

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'pocket-tts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sineWave(seconds: number, sampleRate = 24_000, freq = 440, amplitude = 0.5): Float32Array {
  const count = Math.round(seconds * sampleRate);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = Math.sin((2 * Math.PI * freq * i) / sampleRate) * amplitude;
  }
  return samples;
}

function writeStubModelFiles(dir: string, files: readonly string[] = INT8_MODEL_FILES): void {
  mkdirSync(dir, { recursive: true });
  for (const name of files) {
    writeFileSync(join(dir, name), `stub:${name}`);
  }
}

function encodeStereoPcm16Wav(left: Float32Array, right: Float32Array, sampleRate: number): Buffer {
  assert.equal(left.length, right.length);
  const frameCount = left.length;
  const dataBytes = frameCount * 4;
  const buf = Buffer.allocUnsafe(44 + dataBytes);
  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 4, 'ascii');
  buf.write('fmt ', 12, 4, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 4, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < frameCount; i++) {
    const l = Math.max(-32768, Math.min(32767, Math.round((left[i] ?? 0) * 32767)));
    const r = Math.max(-32768, Math.min(32767, Math.round((right[i] ?? 0) * 32767)));
    buf.writeInt16LE(l, 44 + i * 4);
    buf.writeInt16LE(r, 44 + i * 4 + 2);
  }
  return buf;
}

function encodeFloat32Wav(
  channels: readonly Float32Array[],
  sampleRate: number,
  extraOddJunkChunk = false,
): Buffer {
  const numChannels = channels.length;
  const first = channels[0];
  assert.ok(first);
  const frameCount = first.length;
  const blockAlign = numChannels * 4;
  const dataBytes = frameCount * blockAlign;
  const junkChunk = extraOddJunkChunk
    ? Buffer.concat([Buffer.from('JUNK'), Buffer.from([5, 0, 0, 0]), Buffer.from('hello'), Buffer.from([0])])
    : Buffer.alloc(0);

  const fmt = Buffer.allocUnsafe(24);
  fmt.write('fmt ', 0, 4, 'ascii');
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(3, 8); // IEEE float
  fmt.writeUInt16LE(numChannels, 10);
  fmt.writeUInt32LE(sampleRate, 12);
  fmt.writeUInt32LE(sampleRate * blockAlign, 16);
  fmt.writeUInt16LE(blockAlign, 20);
  fmt.writeUInt16LE(32, 22);

  const dataHeader = Buffer.allocUnsafe(8);
  dataHeader.write('data', 0, 4, 'ascii');
  dataHeader.writeUInt32LE(dataBytes, 4);

  const payload = Buffer.allocUnsafe(dataBytes);
  for (let i = 0; i < frameCount; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = channels[ch]?.[i] ?? 0;
      payload.writeFloatLE(sample, i * blockAlign + ch * 4);
    }
  }

  const riff = Buffer.allocUnsafe(12);
  riff.write('RIFF', 0, 4, 'ascii');
  riff.writeUInt32LE(4 + junkChunk.byteLength + fmt.byteLength + dataHeader.byteLength + payload.byteLength, 4);
  riff.write('WAVE', 8, 4, 'ascii');

  return Buffer.concat([riff, junkChunk, fmt, dataHeader, payload]);
}

// -----------------------------------------------------------------------------
// 1. encodeWavPcm16 + parseWavMono
// -----------------------------------------------------------------------------

test('encodeWavPcm16 and parseWavMono round-trip mono PCM16 and clamp extreme/non-finite samples', () => {
  const sampleRate = 16_000;
  const original = sineWave(1.0, sampleRate, 300, 0.75);
  original[0] = 1.8;
  original[1] = -2.4;
  original[2] = Number.NaN;
  original[3] = Number.POSITIVE_INFINITY;

  const wav = encodeWavPcm16(original, sampleRate);
  assert.equal(wav.byteLength, 44 + original.length * 2);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt16LE(20), 1); // PCM
  assert.equal(wav.readUInt16LE(22), 1); // mono
  assert.equal(wav.readUInt32LE(24), sampleRate);
  assert.equal(wav.readUInt16LE(34), 16);

  // Verify clamped int16 samples directly.
  assert.equal(wav.readInt16LE(44), 32767);
  assert.equal(wav.readInt16LE(46), -32768);
  assert.equal(wav.readInt16LE(48), 0);
  assert.equal(wav.readInt16LE(50), 0);

  const decoded = parseWavMono(wav);
  assert.equal(decoded.sampleRate, sampleRate);
  assert.equal(decoded.samples.length, original.length);
  assert.ok(Math.abs((decoded.samples[0] ?? 0) - 1) < 1e-4);
  assert.equal(decoded.samples[1], -1);
  assert.equal(decoded.samples[2], 0);
  assert.equal(decoded.samples[3], 0);

  for (let i = 4; i < 200; i++) {
    assert.ok(Math.abs((decoded.samples[i] ?? 0) - (original[i] ?? 0)) < 1e-3);
  }

  assert.throws(() => encodeWavPcm16(new Float32Array(10), 0), /sample rate/i);
  assert.throws(() => encodeWavPcm16(new Float32Array(10), Number.NaN), /sample rate/i);
});

test('parseWavMono downmixes stereo PCM16 and supports 32-bit float WAV with odd-sized extra chunks', () => {
  const sampleRate = 16_000;
  const count = 16_000; // 1.0s
  const left = new Float32Array(count).fill(0.6);
  const right = new Float32Array(count).fill(-0.2);

  const stereoPcm = encodeStereoPcm16Wav(left, right, sampleRate);
  const downmixed = parseWavMono(stereoPcm);
  assert.equal(downmixed.sampleRate, sampleRate);
  assert.equal(downmixed.samples.length, count);
  assert.ok(Math.abs((downmixed.samples[0] ?? 0) - 0.2) < 1e-3);

  const stereoFloat = encodeFloat32Wav([left, right], 24_000, true);
  const floatMono = parseWavMono(stereoFloat);
  assert.equal(floatMono.sampleRate, 24_000);
  assert.equal(floatMono.samples.length, count);
  assert.ok(Math.abs((floatMono.samples[10] ?? 0) - 0.2) < 1e-5);
});

test('parseWavMono rejects malformed headers, unsupported formats, oversized buffers, and out-of-range durations', () => {
  assert.throws(() => parseWavMono(Buffer.from('too short')), /truncated/i);
  assert.throws(() => parseWavMono(Buffer.alloc(100)), /RIFF\/WAVE/i);

  // Too short (< 0.5s): 0.2s at 16 kHz.
  const tooShort = encodeWavPcm16(sineWave(0.2, 16_000), 16_000);
  assert.throws(() => parseWavMono(tooShort), /too short/i);

  // Too long (> 30s): 30.5s at 8 kHz (fits under 15 MB so duration check triggers).
  const tooLong = encodeWavPcm16(new Float32Array(8_000 * 30.5), 8_000);
  assert.throws(() => parseWavMono(tooLong), /too long/i);

  // Oversized (> 15 MB).
  const oversized = Buffer.alloc(15 * 1024 * 1024 + 16);
  oversized.write('RIFF', 0, 4, 'ascii');
  oversized.write('WAVE', 8, 4, 'ascii');
  assert.throws(() => parseWavMono(oversized), /too large/i);

  // Unsupported format tag (2 = ADPCM).
  const badFormat = encodeWavPcm16(sineWave(1.0, 16_000), 16_000);
  badFormat.writeUInt16LE(2, 20);
  assert.throws(() => parseWavMono(badFormat), /Unsupported WAV format/i);

  // Truncated data chunk.
  const truncated = encodeWavPcm16(sineWave(1.0, 16_000), 16_000);
  truncated.writeUInt32LE(truncated.byteLength + 100, 40);
  assert.throws(() => parseWavMono(truncated), /truncated/i);
});

// -----------------------------------------------------------------------------
// 2. Voice management: presets, custom import, list, delete & security refusals
// -----------------------------------------------------------------------------

test('PocketTts manages starter presets, custom voice import/list/delete, and blocks preset deletion & path traversal', async (t) => {
  const root = tempDir(t);
  const modelsRoot = join(root, 'models');
  const voicesDir = join(root, 'voices');
  const bundledDir = join(root, 'bundled');

  // Verify DEFAULT_POCKET_VOICES exposes official Kyutai Pocket TTS voices (female + male), with Fantine first as default.
  const presetIds = DEFAULT_POCKET_VOICES.map((v) => v.id);
  assert.equal(presetIds[0], 'fantine');
  assert.ok(presetIds.includes('alba'));
  assert.ok(presetIds.includes('eve'));
  assert.ok(presetIds.includes('marius'));
  assert.ok(presetIds.includes('javert'));
  assert.equal(DEFAULT_POCKET_VOICES[0]?.name, 'Fantine');
  assert.equal(DEFAULT_POCKET_VOICES[0]?.gender, 'female');
  assert.equal(DEFAULT_POCKET_VOICES.find((v) => v.id === 'marius')?.gender, 'male');

  // Place one preset WAV in voicesDir/presets and another in bundledDir.
  const validWav = encodeWavPcm16(sineWave(1.2, 24_000), 24_000);
  mkdirSync(join(voicesDir, 'presets'), { recursive: true });
  writeFileSync(join(voicesDir, 'presets', 'alba.wav'), validWav);
  mkdirSync(bundledDir, { recursive: true });
  writeFileSync(join(bundledDir, 'fantine.wav'), validWav);

  const tts = new PocketTts(modelsRoot, voicesDir, bundledDir);
  const initialVoices = tts.listVoices();
  assert.equal(initialVoices.length, DEFAULT_POCKET_VOICES.length);
  assert.equal(initialVoices.find((v) => v.id === 'alba')?.filePath, join(voicesDir, 'presets', 'alba.wav'));
  assert.equal(initialVoices.find((v) => v.id === 'fantine')?.filePath, join(bundledDir, 'fantine.wav'));
  assert.equal(initialVoices.find((v) => v.id === 'marius')?.filePath, undefined);

  // Import a custom voice from an external valid WAV file.
  const sourceWav = join(root, 'sample-clip.wav');
  writeFileSync(sourceWav, validWav);
  const imported = await tts.importVoice('  My   Custom Voice  ', sourceWav);
  assert.equal(imported.kind, 'custom');
  assert.equal(imported.name, 'My Custom Voice');
  assert.ok(imported.id.startsWith('custom-'));
  const importedFile = imported.filePath;
  assert.ok(importedFile && existsSync(importedFile));
  assert.equal(readFileSync(importedFile).equals(validWav), true);

  // Validation errors on importVoice.
  await assert.rejects(tts.importVoice('   ', sourceWav), /1 and 40/);
  await assert.rejects(tts.importVoice('a'.repeat(41), sourceWav), /1 and 40/);
  await assert.rejects(tts.importVoice('Bad\nName', sourceWav), /plain-text/i);
  const shortWav = join(root, 'short.wav');
  writeFileSync(shortWav, encodeWavPcm16(sineWave(0.1, 16_000), 16_000));
  await assert.rejects(tts.importVoice('Too Short', shortWav), /too short/i);

  // New PocketTts instance sees persisted custom voice metadata + file.
  const reloaded = new PocketTts(modelsRoot, voicesDir, bundledDir);
  const listed = reloaded.listVoices();
  const foundCustom = listed.find((v) => v.id === imported.id);
  assert.ok(foundCustom);
  assert.equal(foundCustom.name, 'My Custom Voice');
  assert.equal(foundCustom.kind, 'custom');
  assert.equal(foundCustom.filePath, imported.filePath);

  // Refuse deleting built-in presets (including case variations) and path traversal attempts.
  const outsideFile = join(voicesDir, 'outside.wav');
  writeFileSync(outsideFile, validWav);

  await assert.rejects(tts.deleteVoice('alba'), /built-in preset/i);
  await assert.rejects(tts.deleteVoice('default'), /built-in preset/i);
  await assert.rejects(tts.deleteVoice('Alba'), /built-in preset/i);
  await assert.rejects(tts.deleteVoice('../outside'), /Invalid voice ID/i);
  await assert.rejects(tts.deleteVoice('../../etc/passwd'), /Invalid voice ID/i);
  await assert.rejects(tts.deleteVoice('nested/voice'), /Invalid voice ID/i);
  await assert.rejects(tts.deleteVoice('nested\\voice'), /Invalid voice ID/i);
  assert.equal(existsSync(outsideFile), true);

  // Deleting non-existent safe ID returns false.
  assert.equal(await tts.deleteVoice('custom-missing-1234'), false);

  // Deleting imported custom voice succeeds and cleans up file + metadata.
  assert.equal(await tts.deleteVoice(imported.id), true);
  assert.equal(existsSync(importedFile), false);
  assert.equal(await tts.deleteVoice(imported.id), false);
  assert.equal(tts.listVoices().some((v) => v.id === imported.id), false);
});

// -----------------------------------------------------------------------------
// 3. prepare() deduplication, status transitions, and isInstalled() detection
// -----------------------------------------------------------------------------

test('PocketTts.prepare() deduplicates concurrent downloads, tracks status transitions, and detects installation', async (t) => {
  const root = tempDir(t);
  const modelsRoot = join(root, 'models');
  const voicesDir = join(root, 'voices');

  const fetchStarted = deferred<void>();
  const releaseFetch = deferred<void>();
  let fetchCalls = 0;
  let extractCalls = 0;
  let loadCalls = 0;
  let receivedConfig: unknown;

  const mockEngine: PocketTtsEngine = {
    sampleRate: 24_000,
    async generateAsync() {
      return { samples: sineWave(0.6, 24_000), sampleRate: 24_000 };
    },
  };

  const tts = new PocketTts(modelsRoot, voicesDir, undefined, {
    downloadPresets: false,
    request: async (url, init) => {
      fetchCalls += 1;
      assert.match(String(url), /sherpa-onnx-pocket-tts-int8-2026-01-26\.tar\.bz2$/);
      assert.equal(init?.credentials, 'omit');
      fetchStarted.resolve();
      await releaseFetch.promise;
      const body = Buffer.from('fake-tar-bz2-payload');
      return new Response(body, {
        status: 200,
        headers: { 'content-length': String(body.byteLength) },
      });
    },
    extractTarBz2: async (archive, dest) => {
      extractCalls += 1;
      assert.equal(existsSync(archive), true);
      writeStubModelFiles(join(dest, 'sherpa-onnx-pocket-tts-int8-2026-01-26'));
    },
    loadTts: async (config) => {
      loadCalls += 1;
      receivedConfig = config;
      return mockEngine;
    },
  });

  // Initial state: not installed, native addon not loaded.
  assert.equal(tts.isInstalled(), false);
  assert.equal(tts.ready, false);
  assert.equal(tts.statusView().status, 'not_installed');
  assert.equal(tts.statusView().progress, 0);
  assert.equal(tts.statusView().modelDir, join(modelsRoot, 'pocket-tts-int8'));

  const progressA: number[] = [];
  const progressB: number[] = [];
  const callerA = tts.prepare((p) => progressA.push(p));
  await fetchStarted.promise;

  // Mid-flight status must be 'downloading'.
  assert.equal(tts.statusView().status, 'downloading');

  // Second concurrent caller joins the exact same download/load.
  const callerB = tts.prepare((p) => progressB.push(p));
  releaseFetch.resolve();
  await Promise.all([callerA, callerB]);

  assert.equal(fetchCalls, 1);
  assert.equal(extractCalls, 1);
  assert.equal(loadCalls, 1);
  assert.equal(tts.isInstalled(), true);
  assert.equal(tts.ready, true);
  assert.equal(tts.statusView().status, 'ready');
  assert.equal(tts.statusView().progress, 1);
  assert.equal(progressA[progressA.length - 1], 1);
  assert.equal(progressB[progressB.length - 1], 1);

  // Verify OfflineTts config shape passed to loadTts.
  const cfg = receivedConfig as {
    model: {
      pocket: Record<string, unknown>;
      numThreads: number;
      provider: string;
    };
  };
  assert.equal(cfg.model.numThreads, optimalPocketThreads());
  assert.equal(cfg.model.provider, 'cpu');
  assert.equal(cfg.model.pocket.voiceEmbeddingCacheCapacity, 16);
  assert.equal(cfg.model.pocket.lmFlow, join(modelsRoot, 'pocket-tts-int8', 'lm_flow.int8.onnx'));
  assert.equal(cfg.model.pocket.vocabJson, join(modelsRoot, 'pocket-tts-int8', 'vocab.json'));

  // Subsequent prepare() is a no-op and does not re-download or reload.
  let lateProgress = -1;
  await tts.prepare((p) => {
    lateProgress = p;
  });
  assert.equal(lateProgress, 1);
  assert.equal(fetchCalls, 1);
  assert.equal(loadCalls, 1);

  // Fresh instance detects installation on disk without invoking loadTts or fetch.
  const second = new PocketTts(modelsRoot, voicesDir, undefined, {
    request: async () => assert.fail('Should not download when already installed'),
    loadTts: async () => assert.fail('isInstalled() must not load native addon'),
  });
  assert.equal(second.isInstalled(), true);
  assert.equal(second.ready, false);
  assert.equal(second.statusView().status, 'ready');
});

test('PocketTts supports bundled unquantized model files and transitions to failed on download errors', async (t) => {
  const root = tempDir(t);
  const bundledDir = join(root, 'bundled-fp32');
  writeStubModelFiles(bundledDir, UNQUANTIZED_MODEL_FILES);

  let loadedConfig: unknown;
  const bundled = new PocketTts(join(root, 'models'), join(root, 'voices'), bundledDir, {
    request: async () => assert.fail('Bundled model should never download'),
    loadTts: async (cfg) => {
      loadedConfig = cfg;
      return {
        sampleRate: 24_000,
        async generateAsync() {
          return { samples: sineWave(0.5, 24_000), sampleRate: 24_000 };
        },
      };
    },
  });
  assert.equal(bundled.isInstalled(), true);
  assert.equal(bundled.statusView().modelDir, bundledDir);
  await bundled.prepare();
  const cfg = loadedConfig as { model: { pocket: Record<string, string> } };
  assert.equal(cfg.model.pocket.lmFlow, join(bundledDir, 'lm_flow.onnx'));
  assert.equal(cfg.model.pocket.decoder, join(bundledDir, 'decoder.onnx'));

  // Failed download sets statusView().status === 'failed' and allows retry.
  const failing = new PocketTts(join(root, 'empty-models'), join(root, 'voices'), undefined, {
    request: async () => new Response('unavailable', { status: 503 }),
    loadTts: async () => assert.fail('Should not load after failed download'),
  });
  await assert.rejects(failing.prepare(), /HTTP 503/);
  assert.equal(failing.ready, false);
  assert.equal(failing.statusView().status, 'failed');
  assert.match(failing.statusView().note, /HTTP 503/);
});

test('PocketTts.prepare() enforces URL security, download size limit, and isolated caller abort', async (t) => {
  const prevUrl = process.env.HEYSIMP_POCKET_TTS_URL;
  t.after(() => {
    if (prevUrl === undefined) delete process.env.HEYSIMP_POCKET_TTS_URL;
    else process.env.HEYSIMP_POCKET_TTS_URL = prevUrl;
  });

  // Non-loopback HTTP URL override is rejected before any fetch.
  process.env.HEYSIMP_POCKET_TTS_URL = 'http://example.com/pocket.tar.bz2';
  const badUrlTts = new PocketTts(join(tempDir(t), 'models'), join(tempDir(t), 'voices'), undefined, {
    request: async () => assert.fail('Insecure URL should be blocked before fetch'),
  });
  await assert.rejects(badUrlTts.prepare(), /HTTPS/i);

  // Oversized Content-Length (> 300 MB) is rejected.
  process.env.HEYSIMP_POCKET_TTS_URL = 'http://127.0.0.1:9999/pocket.tar.bz2';
  const oversizedTts = new PocketTts(join(tempDir(t), 'models'), join(tempDir(t), 'voices'), undefined, {
    request: async (url) => {
      assert.equal(String(url), 'http://127.0.0.1:9999/pocket.tar.bz2');
      return new Response('tiny', {
        status: 200,
        headers: { 'content-length': String(301 * 1024 * 1024) },
      });
    },
  });
  await assert.rejects(oversizedTts.prepare(), /300 MB/i);

  // Caller A aborting does not cancel Caller B sharing the same prepare().
  const started = deferred<void>();
  const gate = deferred<void>();
  const sharedRoot = tempDir(t);
  const shared = new PocketTts(join(sharedRoot, 'models'), join(sharedRoot, 'voices'), undefined, {
    downloadPresets: false,
    request: async () => {
      started.resolve();
      await gate.promise;
      return new Response(Buffer.from('archive'), { status: 200 });
    },
    extractTarBz2: async (_archive, dest) => {
      writeStubModelFiles(dest);
    },
    loadTts: async () => ({
      sampleRate: 24_000,
      async generateAsync() {
        return { samples: sineWave(0.6, 24_000), sampleRate: 24_000 };
      },
    }),
  });

  const abortA = new AbortController();
  const pA = shared.prepare(undefined, abortA.signal);
  await started.promise;
  const pB = shared.prepare();
  abortA.abort();
  await assert.rejects(pA, { name: 'AbortError' });
  gate.resolve();
  await pB;
  assert.equal(shared.ready, true);
});

// -----------------------------------------------------------------------------
// 4. speak() serial queueing, generationConfig, onChunk streaming, abort & close
// -----------------------------------------------------------------------------

test('PocketTts.speak() queues serially, passes reference audio into generationConfig, streams chunks, and returns valid WAV base64', async (t) => {
  const root = tempDir(t);
  const modelsRoot = join(root, 'models');
  const voicesDir = join(root, 'voices');
  const bundledDir = join(root, 'bundled');
  writeStubModelFiles(bundledDir);

  // Put a preset WAV for Fantine (default) and import a custom voice.
  const fantineSamples = sineWave(1.0, 24_000, 350, 0.4);
  const customSamples = sineWave(0.8, 16_000, 500, 0.5);
  mkdirSync(join(voicesDir, 'presets'), { recursive: true });
  writeFileSync(join(voicesDir, 'presets', 'fantine.wav'), encodeWavPcm16(fantineSamples, 24_000));

  const customSource = join(root, 'custom.wav');
  writeFileSync(customSource, encodeWavPcm16(customSamples, 16_000));

  let activeCalls = 0;
  let maxConcurrent = 0;
  const order: string[] = [];
  const requests: PocketTtsRequest[] = [];
  const firstGate = deferred<void>();
  const firstEntered = deferred<void>();

  const tts = new PocketTts(modelsRoot, voicesDir, bundledDir, {
    loadTts: async () => ({
      sampleRate: 24_000,
      async generateAsync(req) {
        activeCalls += 1;
        maxConcurrent = Math.max(maxConcurrent, activeCalls);
        order.push(req.text);
        requests.push(req);

        try {
          if (req.text === 'first') {
            firstEntered.resolve();
            await firstGate.promise;
          }
          const chunk1 = sineWave(0.25, 24_000, 440, 0.3);
          const chunk2 = sineWave(0.25, 24_000, 660, 0.3);
          req.onProgress?.({ samples: chunk1, progress: 0.5 });
          req.onProgress?.({ samples: chunk2, progress: 1.0 });

          const full = sineWave(0.6, 24_000, 440, 0.35);
          return { samples: full, sampleRate: 24_000 };
        } finally {
          activeCalls -= 1;
        }
      },
    }),
  });

  const customVoice = await tts.importVoice('Narrator', customSource);

  const streamedChunks: { base64: string; progress: number }[] = [];
  const firstPromise = tts.speak('first', {
    voiceId: 'fantine',
    speed: 1.1,
    onChunk: (wavBase64, progress) => streamedChunks.push({ base64: wavBase64, progress }),
  });
  await firstEntered.promise;

  // Queue two more calls while the first is in flight.
  const secondPromise = tts.speak('second', { voiceId: customVoice.id, speed: 0.9 });
  const thirdPromise = tts.speak('third');

  firstGate.resolve();
  const [firstB64, secondB64, thirdB64] = await Promise.all([firstPromise, secondPromise, thirdPromise]);

  // Verify strict serial execution and FIFO ordering.
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(order, ['first', 'second', 'third']);

  // Verify referenceAudio / referenceSampleRate / speed passed to generationConfig.
  const req1 = requests[0];
  const req2 = requests[1];
  const req3 = requests[2];
  assert.ok(req1 && req2 && req3);
  assert.equal(req1.enableExternalBuffer, false);
  assert.equal(req1.generationConfig?.referenceSampleRate, 24_000);
  assert.equal(req1.generationConfig?.referenceAudio?.length, fantineSamples.length);
  assert.equal(req1.generationConfig?.speed, 1.1);
  assert.equal(req1.generationConfig?.numSteps, DEFAULT_POCKET_NUM_STEPS);
  assert.equal(req1.generationConfig?.extra?.max_reference_audio_len, MAX_SYNTHESIS_REF_SECONDS);

  assert.equal(req2.generationConfig?.referenceSampleRate, 16_000);
  assert.equal(req2.generationConfig?.referenceAudio?.length, customSamples.length);
  assert.equal(req2.generationConfig?.speed, 0.9);

  // Third call had no explicit voiceId and used the default Fantine preset WAV.
  assert.equal(req3.generationConfig?.referenceSampleRate, 24_000);
  assert.equal(req3.generationConfig?.referenceAudio?.length, fantineSamples.length);

  // Verify streamed chunks are valid RIFF/WAVE base64 with progress values.
  assert.equal(streamedChunks.length, 2);
  assert.equal(streamedChunks[0]?.progress, 0.5);
  assert.equal(streamedChunks[1]?.progress, 1.0);
  for (const chunk of streamedChunks) {
    const raw = Buffer.from(chunk.base64, 'base64');
    assert.equal(raw.toString('ascii', 0, 4), 'RIFF');
    assert.equal(raw.toString('ascii', 8, 12), 'WAVE');
  }

  // Verify final returned base64 strings decode to valid RIFF/WAVE buffers.
  for (const b64 of [firstB64, secondB64, thirdB64]) {
    const decoded = parseWavMono(Buffer.from(b64, 'base64'));
    assert.equal(decoded.sampleRate, 24_000);
    assert.equal(decoded.samples.length, Math.round(0.6 * 24_000));
  }
});

test('PocketTts.speak() handles AbortSignal cancellation (queued & in-flight) and close() cleanup', async (t) => {
  const root = tempDir(t);
  const bundledDir = join(root, 'bundled');
  writeStubModelFiles(bundledDir);
  writeFileSync(join(bundledDir, 'default.wav'), encodeWavPcm16(sineWave(0.6, 24_000), 24_000));

  const call1Entered = deferred<void>();
  const call1Release = deferred<void>();
  const call3Entered = deferred<void>();
  const call3Release = deferred<void>();
  const executed: string[] = [];
  let progressReturnAfterAbort: number | boolean | void = undefined;

  const tts = new PocketTts(join(root, 'models'), join(root, 'voices'), bundledDir, {
    loadTts: async () => ({
      sampleRate: 24_000,
      async generateAsync(req) {
        executed.push(req.text);
        if (req.text === 'call-1') {
          call1Entered.resolve();
          await call1Release.promise;
          progressReturnAfterAbort = req.onProgress?.({ samples: sineWave(0.1, 24_000), progress: 0.4 });
          return { samples: sineWave(0.6, 24_000), sampleRate: 24_000 };
        }
        if (req.text === 'call-3') {
          call3Entered.resolve();
          await call3Release.promise;
          return { samples: sineWave(0.6, 24_000), sampleRate: 24_000 };
        }
        return { samples: sineWave(0.6, 24_000), sampleRate: 24_000 };
      },
    }),
  });

  // Abort an in-flight call and a queued call, while letting a third call proceed once slot settles.
  const abortCall1 = new AbortController();
  const abortCall2 = new AbortController();

  const p1 = tts.speak('call-1', { signal: abortCall1.signal });
  await call1Entered.promise;
  const p2 = tts.speak('call-2', { signal: abortCall2.signal });
  const p3 = tts.speak('call-3');

  // Abort queued call-2 immediately before call-1 finishes.
  abortCall2.abort();
  await assert.rejects(p2, { name: 'AbortError' });

  // Abort active call-1; its promise rejects right away, and onProgress returns 0 when native yields.
  abortCall1.abort();
  await assert.rejects(p1, { name: 'AbortError' });

  // Release call-1 native promise so call-3 starts (never overlapping native calls).
  call1Release.resolve();
  await call3Entered.promise;
  assert.equal(progressReturnAfterAbort, 0);
  assert.deepEqual(executed, ['call-1', 'call-3']);

  // Queue call-4 behind call-3, then close() — both must reject with AbortError and drop engine.
  const p4 = tts.speak('call-4');
  tts.close();
  assert.equal(tts.ready, false);
  call3Release.resolve();

  await Promise.all([
    assert.rejects(p3, { name: 'AbortError' }),
    assert.rejects(p4, { name: 'AbortError' }),
  ]);
  assert.deepEqual(executed, ['call-1', 'call-3']);
});

test('PocketTts.speak() gives a clear error when no reference WAV exists and engine requires one', async (t) => {
  const root = tempDir(t);
  const bundledDir = join(root, 'bundled');
  writeStubModelFiles(bundledDir);

  const tts = new PocketTts(join(root, 'models'), join(root, 'voices'), bundledDir, {
    loadTts: async () => ({
      sampleRate: 24_000,
      async generateAsync() {
        throw new Error('reference audio rejected by native engine');
      },
    }),
  });

  await assert.rejects(tts.speak('Hello there'), /requires a reference voice WAV/i);
});

test('PocketTts downloads and caches distinct reference WAV samples per official preset voice', async (t) => {
  const root = tempDir(t);
  const bundledDir = join(root, 'bundled');
  const voicesDir = join(root, 'voices');
  writeStubModelFiles(bundledDir);

  const fantineWav = encodeWavPcm16(sineWave(0.8, 24_000, 300, 0.4), 24_000);
  const javertWav = encodeWavPcm16(sineWave(1.1, 24_000, 140, 0.5), 24_000);
  const fetchedUrls: string[] = [];
  const seenLengths: number[] = [];

  const tts = new PocketTts(join(root, 'models'), voicesDir, bundledDir, {
    presetVoicesBaseUrl: 'http://127.0.0.1:9997/voices/',
    request: async (url) => {
      const href = String(url);
      fetchedUrls.push(href);
      if (href.endsWith('vctk/p244_023_enhanced.wav')) {
        return new Response(fantineWav, { status: 200, headers: { 'content-length': String(fantineWav.byteLength) } });
      }
      if (href.endsWith('voice-donations/Butter.wav')) {
        return new Response(javertWav, { status: 200, headers: { 'content-length': String(javertWav.byteLength) } });
      }
      return new Response('missing', { status: 404 });
    },
    loadTts: async () => ({
      sampleRate: 24_000,
      async generateAsync(req) {
        seenLengths.push(req.generationConfig?.referenceAudio?.length ?? 0);
        return { samples: sineWave(0.5, 24_000), sampleRate: 24_000 };
      },
    }),
  });

  await tts.speak('Hi from Fantine', { voiceId: 'fantine', requirePresetSample: true });
  await tts.speak('Hi from Javert', { voiceId: 'javert', requirePresetSample: true });
  // Second call for Fantine must reuse the local cache with zero extra network fetches.
  await tts.speak('Fantine again', { voiceId: 'fantine', requirePresetSample: true });

  assert.equal(fetchedUrls.length, 2);
  assert.equal(existsSync(join(voicesDir, 'presets', 'fantine.wav')), true);
  assert.equal(existsSync(join(voicesDir, 'presets', 'javert.wav')), true);
  assert.notEqual(seenLengths[0], seenLengths[1]);
  assert.equal(seenLengths[0], seenLengths[2]);

  // Previewing an unreachable preset with requirePresetSample must fail clearly instead of playing another speaker.
  await assert.rejects(
    tts.speak('Hi from Eve', { voiceId: 'eve', requirePresetSample: true }),
    /Could not download the Eve voice sample/i,
  );
});

// -----------------------------------------------------------------------------
// 5. Performance tuning: threading, reference trimming, numSteps, and warmup()
// -----------------------------------------------------------------------------

test('optimalPocketThreads scales cleanly within [2, 4] and trimReferenceWave caps long clips past leading silence', () => {
  assert.equal(optimalPocketThreads(2), 2);
  assert.equal(optimalPocketThreads(4), 2);
  assert.equal(optimalPocketThreads(6), 3);
  assert.equal(optimalPocketThreads(8), 4);
  assert.equal(optimalPocketThreads(32), 4);

  assert.equal(DEFAULT_POCKET_NUM_STEPS, 5);
  assert.equal(MAX_SYNTHESIS_REF_SECONDS, 10.0);

  // Short clips are returned unchanged.
  const shortWave = { samples: sineWave(3.0, 24_000), sampleRate: 24_000 };
  assert.equal(trimReferenceWave(shortWave), shortWave);

  // Long clips (> 10s) skip leading silence, cap to 10.0s of active speech, and fade cleanly to 0.
  const sr = 24_000;
  const total = Math.round(14.0 * sr);
  const longSamples = new Float32Array(total);
  // First 2.0s silent, followed by 12.0s of speech tone.
  const speechOffset = Math.round(2.0 * sr);
  for (let i = speechOffset; i < total; i++) {
    longSamples[i] = Math.sin((2 * Math.PI * 300 * (i - speechOffset)) / sr) * 0.4;
  }
  const trimmed = trimReferenceWave({ samples: longSamples, sampleRate: sr });
  assert.equal(trimmed.sampleRate, sr);
  assert.equal(trimmed.samples.length, Math.round(MAX_SYNTHESIS_REF_SECONDS * sr));
  // Leading 50ms lead-in stays quiet; window right after lead-in contains active speech; tail fades to 0.
  assert.ok(Math.abs(trimmed.samples[10] ?? 0) < 0.008);
  assert.equal(Math.abs(trimmed.samples[trimmed.samples.length - 1] ?? 1), 0);
  let windowPeak = 0;
  for (let i = Math.round(0.055 * sr); i < Math.round(0.08 * sr); i++) {
    windowPeak = Math.max(windowPeak, Math.abs(trimmed.samples[i] ?? 0));
  }
  assert.ok(windowPeak > 0.3);
});

test('PocketTts.warmup() skips uninstalled models, pre-loads installed models, and respects numThreads/numSteps overrides', async (t) => {
  const root = tempDir(t);
  let emptyLoads = 0;
  const uninstalled = new PocketTts(join(root, 'empty-models'), join(root, 'voices-empty'), undefined, {
    request: async () => assert.fail('warmup() must never trigger unsolicited downloads'),
    loadTts: async () => {
      emptyLoads += 1;
      return {
        sampleRate: 24_000,
        async generateAsync() {
          return { samples: sineWave(0.5, 24_000), sampleRate: 24_000 };
        },
      };
    },
  });
  await uninstalled.warmup('fantine');
  assert.equal(uninstalled.ready, false);
  assert.equal(emptyLoads, 0);

  // Installed model loads eagerly in warmup(), honors numThreads override, and passes trimmed ref + custom numSteps.
  const bundledDir = join(root, 'bundled');
  const voicesDir = join(root, 'voices');
  writeStubModelFiles(bundledDir);
  mkdirSync(join(voicesDir, 'presets'), { recursive: true });
  writeFileSync(join(voicesDir, 'presets', 'alba.wav'), encodeWavPcm16(sineWave(14.0, 24_000, 320, 0.4), 24_000));

  let loadedThreads = 0;
  let capturedReq: PocketTtsRequest | undefined;
  const installed = new PocketTts(join(root, 'models'), voicesDir, bundledDir, {
    numThreads: 3,
    loadTts: async (cfg) => {
      loadedThreads = (cfg as { model: { numThreads: number } }).model.numThreads;
      return {
        sampleRate: 24_000,
        async generateAsync(req) {
          capturedReq = req;
          return { samples: sineWave(0.5, 24_000), sampleRate: 24_000 };
        },
      };
    },
  });

  await installed.warmup('alba');
  assert.equal(installed.ready, true);
  assert.equal(loadedThreads, 3);

  await installed.speak('Testing quick speech.', { voiceId: 'alba', numSteps: 1 });
  assert.equal(capturedReq?.generationConfig?.numSteps, 1);
  assert.equal(
    capturedReq?.generationConfig?.referenceAudio?.length,
    Math.round(MAX_SYNTHESIS_REF_SECONDS * 24_000),
  );
});
