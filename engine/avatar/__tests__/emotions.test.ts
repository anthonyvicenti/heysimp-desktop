import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EMOTIONS } from '../../lib/voiceProtocol.ts';
import {
  faceIsDue,
  FULL_SECONDS,
  goalsFor,
  SETTLED,
  VOICE_WAIT_SECONDS,
  wearing,
} from '../emotions.ts';

const total = (weights: Record<string, number>) =>
  Object.values(weights).reduce((sum, weight) => sum + weight, 0);

test('wearing an emotion shows that one and no other', () => {
  const weights = wearing('shy');
  assert.equal(weights.shy, 1);
  assert.equal(total(weights), 1);
  assert.deepEqual(Object.keys(weights), [...EMOTIONS]);
});

test('with nothing said she wears her resting face', () => {
  assert.equal(wearing().neutral, 1);
});

test('a new emotion shows in full', () => {
  for (const seconds of [0, 1, FULL_SECONDS]) {
    assert.deepEqual(goalsFor('surprised', seconds), wearing('surprised'));
  }
});

test('an emotion held for a while eases off towards her resting face', () => {
  const later = goalsFor('surprised', FULL_SECONDS + 60);
  assert.equal(later.surprised, SETTLED);
  assert.ok(Math.abs(later.neutral - (1 - SETTLED)) < 1e-9);
  assert.ok(Math.abs(total(later) - 1) < 1e-9);
});

test('easing off is gradual, not a jump', () => {
  const during = goalsFor('happy', FULL_SECONDS + 1).happy;
  assert.ok(during < 1 && during > SETTLED);
});

test('her resting face has nothing to ease off from', () => {
  assert.deepEqual(goalsFor('neutral', 0), wearing('neutral'));
  assert.deepEqual(goalsFor('neutral', 600), wearing('neutral'));
});

test('a face that comes with her voice shows as soon as the voice is heard', () => {
  assert.equal(faceIsDue(0, true), true);
  assert.equal(faceIsDue(0.4, true), true);
});

test('a face waits for a voice that has not started yet', () => {
  assert.equal(faceIsDue(0, false), false);
  assert.equal(faceIsDue(VOICE_WAIT_SECONDS - 0.1, false), false);
});

test('a face does not wait for ever for a voice that never comes', () => {
  assert.equal(faceIsDue(VOICE_WAIT_SECONDS, false), true);
  assert.equal(faceIsDue(Number.NaN, false), true);
});
