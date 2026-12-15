import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EMOTIONS } from '../../lib/voiceProtocol.ts';
import { wearing } from '../emotions.ts';
import {
  attitudeFor,
  ease,
  expressionFor,
  type Frame,
  frameOf,
  type Head,
  headFor,
  poseFor,
  SPRITE_TALK_OPEN,
  viewFor,
  zoomFrames,
} from '../pro2dPose.ts';

const NEUTRAL = wearing('neutral');
const NONE = { ...NEUTRAL, neutral: 0 };
const STILL: Head = { yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0 };
const FRAME: Frame = { centerX: 1024, top: 50, height: 2000, minWidth: 1000 };

test('a full-body rig fits from crown to boots on phone and desktop', () => {
  const upper = { x: 1024, y: 1024, zoom: 1 };
  const full = { x: 1100, y: 3500, zoom: 0.3 };
  const frame = frameOf({ upper, full }, 2048, 2048);
  for (const aspect of [0.35, 0.5, 1.78]) {
    const view = viewFor(frame, aspect);
    assert.equal(view.centerX, full.x);
    assert.ok(view.centerY - view.height / 2 <= 90);
    assert.ok(view.centerY + view.height / 2 >= 6900);
  }
  assert.equal(frameOf({ upper }, 2048, 2048).top, -2048 * 0.09);
});

function pose(overrides: Partial<Parameters<typeof poseFor>[0]> = {}) {
  return poseFor({ time: 3, mouth: 0, blink: 0, emotions: NEUTRAL, head: STILL, ...overrides });
}

test('the three Ryuko views frame boots, waist and face at phone and desktop sizes', () => {
  const cameras = {
    full: { x: 1028, y: 3180, zoom: 0.282 },
    upper: { x: 1029, y: 1120, zoom: 0.96 },
    face: { x: 1029, y: 730, zoom: 1.68 },
  };
  const focus = { face: { x: 1028, y: 1258 }, scale: 310 };
  const frames = zoomFrames(frameOf(cameras, 2048, 2048), cameras, 2048, focus);
  for (const aspect of [390 / 740, 1100 / 740]) {
    const [full, half, face] = [frames.full, frames.half, frames.face].map((frame) => viewFor(frame, aspect));
    assert.ok(full.centerY + full.height / 2 > 6400);
    const halfBottom = half.centerY + half.height / 2;
    assert.ok(halfBottom > 3150 && halfBottom < 4100);
    assert.ok(face.centerY - face.height / 2 < 1154 && face.centerY + face.height / 2 > 1486);
    assert.ok(face.height < half.height && half.height < full.height);
  }
});

test('older rigs without camera presets can zoom to their own face', () => {
  const focus = { face: { x: 882, y: 410 }, scale: 120 };
  const frames = zoomFrames(frameOf(undefined, 2048, 2048), undefined, 2048, focus);
  assert.ok(frames.face.height < frames.half.height && frames.half.height < frames.full.height);
  assert.equal(frames.face.centerX, focus.face.x);
  assert.equal(frames.face.top + frames.face.height / 2, focus.face.y);
});

test('a wide screen shows the frame as it is', () => {
  const view = viewFor(FRAME, 1);
  assert.equal(view.height, 2000);
  assert.equal(view.width, 2000);
  assert.equal(view.centerX, 1024);
  assert.equal(view.centerY, 1050);
});

test('a narrow screen shows more below, so the shoulders stay in', () => {
  const view = viewFor(FRAME, 0.4);
  assert.equal(view.width, 1000);
  assert.equal(view.height, 2500);
  // The top of the head has not moved.
  assert.equal(view.centerY - view.height / 2, FRAME.top);
});

test('the view always has the shape of the screen', () => {
  for (const aspect of [0.4, 0.46, 0.75, 1, 1.78]) {
    const view = viewFor(FRAME, aspect);
    assert.ok(Math.abs(view.width / view.height - aspect) < 1e-9);
    assert.ok(view.width >= FRAME.minWidth - 1e-9);
    assert.ok(view.height >= FRAME.height);
  }
});

test('a screen with no size yet is treated as square', () => {
  for (const aspect of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(viewFor(FRAME, aspect), viewFor(FRAME, 1));
  }
});

test('no emotion is the resting face', () => {
  assert.deepEqual(expressionFor(NEUTRAL), expressionFor(NONE));
  assert.equal(expressionFor(NEUTRAL).eyeOpen, 1);
});

test('happy smiles and sad does the opposite', () => {
  const happy = expressionFor({ ...NONE, happy: 1 });
  const sad = expressionFor({ ...NONE, sad: 1 });
  assert.ok(happy.mouthForm > 0.5);
  assert.ok(happy.eyeSmile > 0);
  assert.ok(sad.mouthForm < -0.5);
  assert.ok(sad.eyeOpen < 1);
});

test('angry and sad angle the brows opposite ways', () => {
  const angry = expressionFor({ ...NONE, angry: 1 });
  const sad = expressionFor({ ...NONE, sad: 1 });
  assert.ok(angry.browAngle > 0);
  assert.ok(sad.browAngle < 0);
});

test('every emotion is a face of its own, told by more than the brows', () => {
  const resting = expressionFor(NEUTRAL);
  const keys = Object.keys(resting) as (keyof typeof resting)[];
  const faces = EMOTIONS.map((emotion) => expressionFor(wearing(emotion)));
  const far = (a: typeof resting, b: typeof resting) =>
    keys.filter((key) => !key.startsWith('brow') && Math.abs(a[key] - b[key]) > 0.05).length;
  for (let i = 0; i < faces.length; i += 1) {
    // The brows are barely seen on these characters, so they do not count.
    if (EMOTIONS[i] !== 'neutral') assert.ok(far(faces[i], resting) >= 2, EMOTIONS[i]);
    for (let j = i + 1; j < faces.length; j += 1) {
      assert.ok(far(faces[i], faces[j]) >= 2, `${EMOTIONS[i]} and ${EMOTIONS[j]}`);
    }
  }
});

test('shy looks away with her head down, and blushes', () => {
  const shy = expressionFor(wearing('shy'));
  const head = attitudeFor(STILL, wearing('shy'));
  assert.ok(head.pitch < 0);
  assert.ok(Math.abs(head.gazeX) > 0.3);
  assert.ok(head.gazeY < 0);
  assert.equal(shy.cheek, 1);
});

test('a resting face leaves the head where it was', () => {
  const head: Head = { yaw: 4, pitch: -2, roll: 1, gazeX: 0.2, gazeY: -0.1 };
  assert.deepEqual(attitudeFor(head, NEUTRAL), head);
});

test('an emotion moves the head from wherever it already is', () => {
  const tilted = attitudeFor({ ...STILL, roll: 3 }, wearing('curious'));
  assert.equal(tilted.roll, 3 + expressionFor(wearing('curious')).tilt);
});

test('the eyes stay within their range however far an emotion sends them', () => {
  const head = attitudeFor({ ...STILL, gazeX: 0.9, gazeY: -0.9 }, wearing('shy'));
  assert.equal(head.gazeX, 1);
  assert.equal(head.gazeY, -1);
});

test('playful narrows one eye more than the other', () => {
  const playful = pose({ emotions: wearing('playful') });
  assert.ok(playful.ParamEyeROpen < playful.ParamEyeLOpen);
  assert.equal(pose().ParamEyeROpen, pose().ParamEyeLOpen);
});

test('an open smile shows while she is quiet', () => {
  const excited = pose({ emotions: wearing('excited') });
  assert.ok(excited.ParamMouthOpenY > 0.3);
  assert.ok(excited.ParamJawOpen > 0);
});

test('while she talks only her voice opens her mouth', () => {
  const betweenWords = pose({ emotions: wearing('excited'), talking: 1, mouth: 0 });
  assert.equal(betweenWords.ParamMouthOpenY, 0);
  const loud = pose({ emotions: wearing('excited'), talking: 1, mouth: 0.9 });
  assert.equal(loud.ParamMouthOpenY, 0.9);
});

test('her voice opens the mouth wider than an emotion holds it', () => {
  const happy = pose({ emotions: wearing('happy'), mouth: 0.8 });
  assert.equal(happy.ParamMouthOpenY, 0.8);
});

test('emotions cross-fade', () => {
  const happy = expressionFor({ ...NONE, happy: 1 });
  const half = expressionFor({ ...NONE, neutral: 0.5, happy: 0.5 });
  const resting = expressionFor(NEUTRAL);
  assert.ok(Math.abs(half.mouthForm - (happy.mouthForm + resting.mouthForm) / 2) < 1e-9);
});

test('weights that do not add up to one still give a sane face', () => {
  const full = expressionFor({ ...NONE, happy: 1 });
  for (const weights of [
    { ...NONE, happy: 0.2 },
    { ...NONE, happy: 3 },
    { ...NONE, happy: 1, sad: -5 },
  ]) {
    const face = expressionFor(weights);
    for (const key of Object.keys(full) as (keyof typeof full)[]) {
      assert.ok(Math.abs(face[key] - full[key]) < 1e-9, key);
    }
  }
});

test('a silent mouth is closed', () => {
  const closed = pose();
  assert.equal(closed.ParamMouthOpenY, 0);
  assert.equal(closed.ParamJawOpen, 0);
  assert.equal(closed.ParamMouthFunnel, 0);
});

test('a loud voice opens the mouth and drops the jaw', () => {
  const open = pose({ mouth: 1 });
  assert.equal(open.ParamMouthOpenY, 1);
  assert.ok(open.ParamJawOpen > 0.5);
});

test('the mouth level is kept between closed and wide', () => {
  assert.equal(pose({ mouth: 4 }).ParamMouthOpenY, 1);
  assert.equal(pose({ mouth: -2 }).ParamMouthOpenY, 0);
});

test('the mouth shape varies while speaking, so it does not just flap', () => {
  const shapes = new Set<string>();
  for (let time = 0; time < 2; time += 0.1) {
    shapes.add(pose({ time, mouth: 0.8 }).ParamMouthForm.toFixed(2));
  }
  assert.ok(shapes.size > 5);
});

test('a blink closes both eyes, whatever the emotion', () => {
  for (const emotion of EMOTIONS) {
    const blinking = pose({ blink: 1, emotions: wearing(emotion) });
    assert.equal(blinking.ParamEyeLOpen, 0);
    assert.equal(blinking.ParamEyeROpen, 0);
  }
  assert.equal(pose().ParamEyeLOpen, 1);
});

test('the head and eyes go where they are told', () => {
  const turned = pose({ head: { yaw: 10, pitch: -4, roll: 3, gazeX: 0.5, gazeY: -0.2 } });
  assert.equal(turned.ParamAngleX, 10);
  assert.equal(turned.ParamAngleY, -4);
  assert.equal(turned.ParamAngleZ, 3);
  assert.equal(turned.ParamEyeBallX, 0.5);
  assert.equal(turned.ParamEyeBallY, -0.2);
  // The body follows the head a little.
  assert.ok(turned.ParamBodyAngleX > 0 && turned.ParamBodyAngleX < 10);
});

test('every value is a number at any time', () => {
  for (let time = 0; time < 30; time += 0.37) {
    const values = Object.values(pose({ time, mouth: (time * 7) % 1, blink: (time * 3) % 1 }));
    assert.ok(values.every(Number.isFinite));
  }
});

test('thinking looks up and away', () => {
  const thinking = headFor('thinking', 5, 0);
  assert.ok(thinking.yaw < -3);
  assert.ok(thinking.gazeX < 0);
  assert.ok(thinking.gazeY > 0);
});

test('listening tilts the head and keeps eye contact', () => {
  const listening = headFor('listening', 5, 0);
  assert.ok(listening.roll > 2);
  assert.equal(listening.gazeX, 0);
  assert.equal(listening.gazeY, 0);
});

test('the head nods with the voice while speaking', () => {
  assert.ok(headFor('speaking', 5, 1).pitch < headFor('speaking', 5, 0).pitch);
});

test('an idle head only sways a little', () => {
  for (let time = 0; time < 60; time += 0.5) {
    const idle = headFor('idle', time, 0);
    assert.ok(Math.abs(idle.yaw) <= 2 && Math.abs(idle.pitch) <= 2 && Math.abs(idle.roll) <= 2);
  }
});

test('easing approaches the target without passing it', () => {
  let value = 0;
  for (let step = 0; step < 200; step += 1) {
    const next = ease(value, 10, 1 / 60, 0.16);
    assert.ok(next > value && next <= 10);
    value = next;
  }
  assert.ok(value > 9.99);
});

test('easing with no time to take jumps, and a negative step stays put', () => {
  assert.equal(ease(0, 10, 1 / 60, 0), 10);
  assert.equal(ease(4, 10, -1, 0.16), 4);
});

// --- a mouth drawn as pictures (mouthMode "sprite_swap": Maomao, Tohru) ---------

/** The engine picks `happy_ee` over `relaxed_eh` at a form of 0.45 or more (pro2d-engine.js). */
const HAPPY_EE_FORM = 0.45;

/** Form and funnel over `seconds` of loud, varying talk, every 1/60 s. */
function talkingRange(emotion: (typeof EMOTIONS)[number], spriteMouth: boolean | undefined, seconds = 4) {
  const forms: number[] = [];
  const funnels: number[] = [];
  for (let time = 0; time < seconds; time += 1 / 60) {
    const mouth = 0.3 + 0.7 * Math.abs(Math.sin(time * 11));
    const p = pose({ time, mouth, emotions: wearing(emotion), talking: 1, spriteMouth });
    forms.push(p.ParamMouthForm!);
    funnels.push(p.ParamMouthFunnel!);
  }
  return {
    form: [Math.min(...forms), Math.max(...forms)],
    funnel: [Math.min(...funnels), Math.max(...funnels)],
  };
}

test('a picture mouth: a happy face keeps its grin while she talks, never flicking across', () => {
  for (const emotion of ['happy', 'excited', 'relaxed', 'playful'] as const) {
    const { form } = talkingRange(emotion, true);
    assert.ok(form[0]! >= HAPPY_EE_FORM, `${emotion} drops to ${form[0]}`);
    assert.equal(form[0], form[1], `${emotion} sways`);
  }
});

test('a picture mouth: a neutral face stays below the grin, and the funnel holds still', () => {
  const neutral = talkingRange('neutral', true);
  assert.ok(neutral.form[1]! < HAPPY_EE_FORM, `neutral reaches ${neutral.form[1]}`);
  assert.deepEqual(neutral.funnel, [0, 0]);
  const surprised = talkingRange('surprised', true);
  assert.equal(surprised.funnel[0], surprised.funnel[1]);
  // Loudness alone still opens and closes it.
  const quiet = pose({ mouth: 0, talking: 1, spriteMouth: true });
  const loud = pose({ mouth: 0.9, talking: 1, spriteMouth: true });
  assert.ok(loud.ParamMouthOpenY! > quiet.ParamMouthOpenY! + 0.5);
});

test('a shaped mouth sways between wide and round as before', () => {
  for (const spriteMouth of [undefined, false]) {
    const happy = talkingRange('happy', spriteMouth);
    assert.ok(happy.form[0]! < HAPPY_EE_FORM && happy.form[1]! > HAPPY_EE_FORM, `${happy.form}`);
    assert.ok(happy.funnel[1]! > happy.funnel[0]!);
  }
  // Exactly as it was: the option off changes nothing.
  for (let time = 0; time < 2; time += 0.1) {
    const args = { time, mouth: 0.6, emotions: wearing('happy'), talking: 1 };
    assert.deepEqual(pose({ ...args, spriteMouth: false }), pose(args));
  }
});

/** The smallest opening at which the engine starts a big drawn mouth while talking (wide_angry, pro2d-engine.js). */
const BIG_MOUTH_OPEN = 0.72;

test('a picture mouth: talking at full loudness stays in the everyday mouths, for every feeling', () => {
  assert.ok(SPRITE_TALK_OPEN < BIG_MOUTH_OPEN);
  for (const emotion of EMOTIONS) {
    for (let time = 0; time < 2; time += 1 / 30) {
      const p = pose({ time, mouth: 1, emotions: wearing(emotion), talking: 1, spriteMouth: true });
      assert.ok(p.ParamMouthOpenY! < BIG_MOUTH_OPEN, `${emotion} opens to ${p.ParamMouthOpenY}`);
    }
  }
});

test('a picture mouth still opens past the engine\'s closed line on an ordinary syllable', () => {
  // The engine opens a closed drawn mouth at 0.18 (pro2d-engine.js).
  const syllable = pose({ mouth: 0.45, talking: 1, spriteMouth: true });
  assert.ok(syllable.ParamMouthOpenY! > 0.18, `${syllable.ParamMouthOpenY}`);
});

test('a shaped mouth still opens fully at full loudness', () => {
  assert.equal(pose({ mouth: 1, talking: 1 }).ParamMouthOpenY, 1);
});
