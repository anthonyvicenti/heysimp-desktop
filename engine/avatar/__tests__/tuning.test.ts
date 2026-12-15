import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { EMOTIONS } from '../../lib/voiceProtocol.ts';
import { wearing } from '../emotions.ts';
import { attitudeFor, expressionFor, faceOf, poseFor } from '../pro2dPose.ts';
import {
  clampTuning,
  cleanTuning,
  mergeTuning,
  TUNING_KEYS,
  TUNING_RANGES,
  tuningKey,
  withEmotionTuning,
} from '../tuning.ts';

const HEAD = { yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0 };

test('the tunable parts and their ranges are the contract\'s', () => {
  assert.deepEqual(TUNING_RANGES, {
    mouthForm: [-1, 1],
    mouthOpen: [0, 1],
    eyeOpen: [0, 1.3],
    eyeSmile: [0, 1],
    browY: [-1, 1],
    browAngle: [-1, 1],
    browSkew: [-1, 1],
    cheek: [0, 1],
    funnel: [0, 1],
    wink: [0, 1],
    tilt: [-15, 15],
  });
  assert.equal(EMOTIONS.length, 11);
});

test('values are clamped to their range and rounded to 3 decimals', () => {
  assert.equal(clampTuning('mouthForm', 2), 1);
  assert.equal(clampTuning('mouthForm', -2), -1);
  assert.equal(clampTuning('eyeOpen', 9), 1.3);
  assert.equal(clampTuning('tilt', -40), -15);
  assert.equal(clampTuning('cheek', -0.2), 0);
  assert.equal(clampTuning('eyeSmile', 0.123456), 0.123);
});

test('cleaning keeps known emotions and keys with finite numbers, and drops empty emotions', () => {
  assert.deepEqual(
    cleanTuning({
      happy: { mouthForm: 1.5, nose: 1, eyeOpen: 'wide', tilt: Number.NaN, cheek: 0.4 },
      bored: { mouthForm: 1 },
      sad: {},
      angry: [1, 2],
      shy: { wink: Number.POSITIVE_INFINITY },
    }),
    { happy: { mouthForm: 1, cheek: 0.4 } },
  );
  assert.deepEqual(cleanTuning(null), {});
  assert.deepEqual(cleanTuning([]), {});
  assert.deepEqual(cleanTuning('happy'), {});
});

test('merging puts unsaved changes over what is kept, part by part, clamped', () => {
  const kept = { happy: { mouthForm: 0.5, cheek: 0.2 }, sad: { browAngle: -0.5 } };
  const drafts = { happy: { mouthForm: 3 }, excited: { mouthOpen: 0.9 } };
  assert.deepEqual(mergeTuning(kept, drafts), {
    happy: { mouthForm: 1, cheek: 0.2 },
    excited: { mouthOpen: 0.9 },
    sad: { browAngle: -0.5 },
  });
  assert.deepEqual(mergeTuning(null, null), {});
  assert.deepEqual(mergeTuning(kept, {}), kept);
});

test('one emotion can be set or reset alone', () => {
  const kept = { happy: { mouthForm: 0.5 }, sad: { browAngle: -0.5 } };
  assert.deepEqual(withEmotionTuning(kept, 'happy', null), { sad: { browAngle: -0.5 } });
  assert.deepEqual(withEmotionTuning(kept, 'shy', { cheek: 2 }), { ...kept, shy: { cheek: 1 } });
  assert.deepEqual(withEmotionTuning(kept, 'happy', {}), { sad: { browAngle: -0.5 } });
  // The original is untouched.
  assert.deepEqual(kept, { happy: { mouthForm: 0.5 }, sad: { browAngle: -0.5 } });
});

test('the same tuning reads the same whatever order it was built in', () => {
  const a = { sad: { browAngle: -0.5 }, happy: { cheek: 0.2, mouthForm: 0.5 } };
  const b = { happy: { mouthForm: 0.5, cheek: 0.2 }, sad: { browAngle: -0.5 } };
  assert.equal(tuningKey(a), tuningKey(b));
  assert.notEqual(tuningKey(a), tuningKey({ happy: { mouthForm: 0.6 } }));
  assert.equal(tuningKey(null), '');
});

test('a tuned part replaces the table\'s for that emotion only; the rest is the table\'s', () => {
  const tuning = { happy: { mouthForm: -0.4, tilt: 12 } };
  const table = faceOf('happy');
  const tuned = faceOf('happy', tuning);
  assert.equal(tuned.mouthForm, -0.4);
  assert.equal(tuned.tilt, 12);
  assert.equal(tuned.eyeSmile, table.eyeSmile);
  assert.equal(tuned.cheek, table.cheek);
  assert.deepEqual(faceOf('sad', tuning), faceOf('sad'));
  // A mix weighs the tuned value like the table's.
  const mixed = expressionFor({ ...wearing('neutral'), neutral: 1, happy: 1 }, tuning);
  assert.ok(Math.abs(mixed.mouthForm - (faceOf('neutral').mouthForm + -0.4) / 2) < 1e-9);
  // No tuning is the table, as before.
  assert.deepEqual(faceOf('happy', null), table);
  assert.deepEqual(faceOf('happy', {}), table);
});

test('the tuned face reaches the pose and the head\'s tilt', () => {
  const emotions = { ...wearing('happy') };
  const tuning = { happy: { mouthForm: -1, tilt: -15 } };
  const plain = poseFor({ time: 1, mouth: 0, blink: 0, emotions, head: HEAD });
  const tuned = poseFor({ time: 1, mouth: 0, blink: 0, emotions, head: HEAD, tuning });
  assert.ok(tuned.ParamMouthForm! < plain.ParamMouthForm!);
  assert.equal(attitudeFor(HEAD, emotions, tuning).roll, -15);
  assert.equal(attitudeFor(HEAD, emotions).roll, faceOf('happy').tilt);
});

test('every tunable key is a part of the face', () => {
  const face = faceOf('neutral');
  for (const key of TUNING_KEYS) assert.equal(typeof face[key], 'number', key);
});

test('the stage keeps a tuning for every avatar it loads, and the renderer uses it', () => {
  const stage = readFileSync(new URL('../stage.ts', import.meta.url), 'utf8');
  assert.match(stage, /case 'tuning': \{\s*const tuning = cleanTuning\(command\.emotions\);/);
  assert.equal((stage.match(/avatar\.setTuning\?\.\(this\.tuning\);/g) ?? []).length, 2);
  const pro2d = readFileSync(new URL('../pro2d.ts', import.meta.url), 'utf8');
  assert.match(pro2d, /expressionFor\(this\.emotions, this\.tuning\)/);
  assert.match(pro2d, /attitudeFor\(headFor\(state, time, this\.mouth\), this\.emotions, this\.tuning, face\)/);
  assert.match(pro2d, /tuning: this\.tuning,/);
  // The person's body values are kept for every avatar loaded too.
  assert.match(stage, /const body = cleanBody\(command\.body\);/);
  assert.match(stage, /avatar\.setBody\?\.\(this\.body\);/);
});
