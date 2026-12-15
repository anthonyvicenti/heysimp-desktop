import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  bytesOfBase64,
  firstSoundAt,
  loudness,
  MAX_OUTPUT_DELAY_SECONDS,
  outputDelay,
} from '../clipAudio.ts';

const RATE = 24000;

/** `silence` seconds of a model's near-silent lead-in, then a tone. */
function clip(silence: number, tone = 0.5): Float32Array {
  const samples = new Float32Array(RATE * (silence + tone));
  const start = Math.round(RATE * silence);
  for (let i = 0; i < start; i += 1) samples[i] = 0.0005 * Math.sin(i);
  for (let i = start; i < samples.length; i += 1) samples[i] = 0.4 * Math.sin((i - start) * 0.2 + 1);
  return samples;
}

test('base64 becomes the bytes it stands for', () => {
  assert.deepEqual([...bytesOfBase64('AAECAwT/')], [0, 1, 2, 3, 4, 255]);
});

test('something that is not base64 is an error, not garbage', () => {
  assert.throws(() => bytesOfBase64('not base64!'));
});

test('the silence in front of a clip is skipped', () => {
  const start = firstSoundAt(clip(0.4), RATE);
  // Just before the first sound, by the short run-in.
  assert.ok(start > 0.37 && start < 0.4, `started at ${start}`);
});

test('a clip that starts at once is played from the start', () => {
  assert.equal(firstSoundAt(clip(0), RATE), 0);
});

test('a clip that never gets loud is played from the start', () => {
  assert.equal(firstSoundAt(new Float32Array(RATE), RATE), 0);
  assert.equal(firstSoundAt(new Float32Array(0), RATE), 0);
});

test('a clip with no sample rate is played from the start', () => {
  assert.equal(firstSoundAt(clip(0.4), 0), 0);
  assert.equal(firstSoundAt(clip(0.4), Number.NaN), 0);
});

test('silence has no loudness', () => {
  assert.equal(loudness(new Float32Array(1024)), 0);
  assert.equal(loudness(new Float32Array(0)), 0);
});

test('a louder sound measures louder', () => {
  const quiet = new Float32Array(1024).fill(0.1);
  const loud = new Float32Array(1024).fill(0.5);
  assert.ok(Math.abs(loudness(quiet) - 0.1) < 1e-6);
  assert.ok(loudness(loud) > loudness(quiet));
});

test('loudness is the same for a wave and its mirror image', () => {
  const up = new Float32Array(1024).fill(0.3);
  const down = new Float32Array(1024).fill(-0.3);
  assert.equal(loudness(up), loudness(down));
});

test('her mouth is held back by as long as the phone says sound takes to be heard', () => {
  assert.ok(Math.abs(outputDelay(0.01, 0.15) - 0.16) < 1e-9);
  assert.ok(Math.abs(outputDelay(undefined, 0.2) - 0.2) < 1e-9);
});

test('a phone that does not say how long sound takes gets the usual allowance', () => {
  const usual = outputDelay(undefined, undefined);
  assert.ok(usual > 0.05 && usual < 0.25);
  assert.equal(outputDelay(0.01, 0), usual);
  assert.equal(outputDelay(Number.NaN, Number.NaN), usual);
  assert.equal(outputDelay('fast', -1), usual);
});

test('an unbelievable delay is not believed', () => {
  assert.equal(outputDelay(0, 4), MAX_OUTPUT_DELAY_SECONDS);
});
