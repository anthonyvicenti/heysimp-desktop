import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { wearing } from '../emotions.ts';
import {
  cueStart,
  customExpressionsOf,
  EXPRESSION_HOLD_SECONDS,
  stepWeights,
  stillHeld,
  toldOf,
  withExpressions,
} from '../expressions.ts';
import { type Head, poseFor } from '../pro2dPose.ts';

/** Two of Tohru's, as her model on the Worker has them. */
const MODEL = {
  customExpressions: [
    {
      id: 'starry_eyes',
      label: 'Starry Eyes',
      param: 'ParamExpr_starry_eyes',
      pose: { eyeOpen: 1.12, eyeSmile: 0.05, browY: 0.64, browAngle: 0.14, eyeHighlightDim: 0.2, mouthOpen: 0.16, mouthFunnel: 0.72, mouthForm: 0.42, cheek: 0.78, pitchBias: 0.08 },
      talkStyle: 'happy',
    },
    {
      id: 'side_eye',
      label: 'Side-Eye',
      param: 'ParamExpr_side_eye',
      pose: { eyeOpen: 0.56, browYL: 0.24, browYR: -0.44, gazeXBias: -0.78, yawBias: 0.22, mouthForm: -0.58, irisShrink: 0.3 },
      talkStyle: 'smug',
    },
    { id: 'Bad Id', label: 'x' },
    { id: 'starry_eyes', label: 'twice' },
  ],
};
const HEAD: Head = { yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0 };
const list = customExpressionsOf(MODEL);
const base = poseFor({ time: 1, mouth: 0, blink: 0, emotions: wearing('neutral'), head: HEAD });

test('a model lists its usable extra expressions once each; the app is told ids, labels and voices', () => {
  assert.deepEqual(list.map((e) => [e.id, e.param]), [
    ['starry_eyes', 'ParamExpr_starry_eyes'],
    ['side_eye', 'ParamExpr_side_eye'],
  ]);
  assert.deepEqual(toldOf(list), [
    { id: 'starry_eyes', label: 'Starry Eyes', talkStyle: 'happy' },
    { id: 'side_eye', label: 'Side-Eye', talkStyle: 'smug' },
  ]);
  assert.deepEqual(customExpressionsOf({}), []);
  assert.deepEqual(customExpressionsOf({ customExpressions: 'nope' }), []);
});

test('weights ease in and out as the booth does, and arrive', () => {
  let weights = stepWeights({}, list, 'starry_eyes', 1 / 60);
  assert.ok(weights.starry_eyes! > 0 && weights.starry_eyes! < 0.3, `${weights.starry_eyes}`);
  assert.equal(weights.side_eye, 0);
  for (let i = 0; i < 60; i += 1) weights = stepWeights(weights, list, 'starry_eyes', 1 / 60);
  assert.equal(weights.starry_eyes, 1);
  // Another takes over: one eases out while the other eases in.
  const crossing = stepWeights(weights, list, 'side_eye', 1 / 30);
  assert.ok(crossing.starry_eyes! < 1 && crossing.starry_eyes! > 0.5);
  assert.ok(crossing.side_eye! > 0 && crossing.side_eye! < 0.5);
  // None, or one the model does not have: all ease out.
  let none = weights;
  for (let i = 0; i < 60; i += 1) none = stepWeights(none, list, 'not_there', 1 / 60);
  assert.deepEqual(none, { starry_eyes: 0, side_eye: 0 });
});

test('an expression is held a few seconds, then let go', () => {
  assert.equal(stillHeld(0), true);
  assert.equal(stillHeld(EXPRESSION_HOLD_SECONDS - 0.01), true);
  assert.equal(stillHeld(EXPRESSION_HOLD_SECONDS), false);
  assert.equal(stillHeld(-1), false);
  assert.ok(EXPRESSION_HOLD_SECONDS >= 3 && EXPRESSION_HOLD_SECONDS <= 8);
});

test('at full weight its pose and its overlay show over the face', () => {
  const pose = withExpressions(base, list, { starry_eyes: 1, side_eye: 0 });
  assert.equal(pose.ParamExpr_starry_eyes, 1);
  assert.equal(pose.ParamExpr_side_eye, 0);
  assert.ok(Math.abs(pose.ParamEyeLOpen! - base.ParamEyeLOpen! * 1.12) < 1e-9);
  assert.equal(pose.ParamMouthForm, 0.42);
  assert.equal(pose.ParamCheek, 0.78);
  assert.ok(Math.abs(pose.ParamEyeHighlightDim! - 0.2) < 1e-9);
  assert.equal(pose.ParamIrisShrink, 0);
  assert.ok(Math.abs(pose.ParamAngleY! - (base.ParamAngleY! + 0.08 * 26)) < 1e-9);
  // An open mouth at rest...
  assert.ok(pose.ParamMouthOpenY! >= 0.16 - 1e-9);
  // ...but never over her voice.
  const talking = withExpressions(base, list, { starry_eyes: 1 }, 1);
  assert.equal(talking.ParamMouthOpenY, base.ParamMouthOpenY);
  assert.equal(talking.ParamMouthFunnel, base.ParamMouthFunnel);
});

test('one side of the face apart from the other, and the eyes looking aside', () => {
  const pose = withExpressions(base, list, { side_eye: 1 });
  assert.equal(pose.ParamBrowLY, 0.24);
  assert.equal(pose.ParamBrowRY, -0.44);
  assert.ok(pose.ParamEyeBallX! < -0.7);
  assert.ok(pose.ParamAngleX! > base.ParamAngleX!);
  assert.ok(Math.abs(pose.ParamIrisShrink! - 0.3) < 1e-9);
});

test('at no weight the face is as it was, with the overlays off', () => {
  const pose = withExpressions(base, list, { starry_eyes: 0, side_eye: 0 });
  for (const key of Object.keys(base)) assert.equal(pose[key], base[key], key);
  assert.equal(pose.ParamExpr_starry_eyes, 0);
  assert.equal(pose.ParamEyeHighlightDim, 0);
  // A model without any is left alone entirely.
  assert.deepEqual(withExpressions(base, [], {}), base);
});

test('half way, half of it', () => {
  const pose = withExpressions(base, list, { starry_eyes: 0.5 });
  assert.equal(pose.ParamExpr_starry_eyes, 0.5);
  assert.ok(Math.abs(pose.ParamCheek! - (base.ParamCheek! + (0.78 - base.ParamCheek!) * 0.5)) < 1e-9);
});

test('the stage waits for her voice, holds, and lets go; the renderer eases', () => {
  const stage = readFileSync(new URL('../stage.ts', import.meta.url), 'utf8');
  assert.ok(stage.includes("case 'expression':"));
  assert.ok(stage.includes('faceIsDue(time - this.awaitedExpression.since, this.mouthTarget > 0)'));
  assert.ok(stage.includes('!stillHeld(time - this.expressionSince)'));
  assert.ok(stage.includes("expressions: [...avatar.expressions]"));
  const renderer = readFileSync(new URL('../pro2d.ts', import.meta.url), 'utf8');
  assert.ok(renderer.includes('stepWeights(this.expressionWeights, this.custom, this.expression, delta)'));
  assert.ok(renderer.includes("this.spriteMouth = model.mouthMode === 'sprite_swap'"));
});

test('a second wink opens the lid briefly before closing again, with no delay on other cues', () => {
  assert.equal(cueStart(5, 'wink', 'wink'), 5.14);
  assert.equal(cueStart(5, 'wink', null), 5);
  assert.equal(cueStart(5, null, 'wink'), 5);
  assert.equal(cueStart(5, 'blush', 'wink'), 5);
});
