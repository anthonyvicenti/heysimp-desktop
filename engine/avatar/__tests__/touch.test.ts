import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { wearing } from '../emotions.ts';
import {
  DRAG_PIXELS,
  GLANCE_SECONDS,
  HOLD_SECONDS,
  PokeCounter,
  PointerGesture,
  type PointerSample,
  reactionFace,
  reactionFor,
  regionAt,
  regionsFor,
  screenToModel,
  type Spring,
  stepSpring,
  STILL,
  TOUCH_LIMITS,
  Toucher,
  withReaction,
  withTouch,
} from '../touch.ts';

// Maomao's landmarks (the starter on the Worker), in model pixels.
const MAOMAO = {
  eyeR: { eye_center: [886.5, 765.0] },
  eyeL: { eye_center: [1165.5, 761.5] },
  mouth: { lip_cx: 1030.0, lip_cy: 947.0 },
};
const FRAMED = { centerX: 1024, top: 300, height: 2048 };
const regions = regionsFor(MAOMAO, FRAMED);

// --- where a touch lands -----------------------------------------------------------------

test('regions come from the model\'s eyes and mouth', () => {
  assert.equal(Math.round(regions.scale), 279);
  assert.equal(regions.face.x, 1030);
  assert.equal(regionAt(regions, { x: 1026, y: 600 }), 'head'); // forehead
  assert.equal(regionAt(regions, { x: 1026, y: 300 }), 'head'); // top of the hair
  assert.equal(regionAt(regions, { x: 890, y: 880 }), 'cheek');
  assert.equal(regionAt(regions, { x: 1170, y: 880 }), 'cheek');
  assert.equal(regionAt(regions, { x: 1026, y: 1700 }), 'body'); // chest
  assert.equal(regionAt(regions, { x: 400, y: 1600 }), 'body'); // shoulder
  assert.equal(regionAt(regions, { x: 40, y: 300 }), null); // beside her head
  assert.equal(regionAt(regions, { x: 1026, y: 5000 }), null); // below the frame
});

test('without landmarks the regions come from the framing, and still find her', () => {
  const guessed = regionsFor(undefined, FRAMED);
  assert.ok(guessed.scale > 0);
  assert.equal(regionAt(guessed, guessed.face), 'head');
  assert.equal(regionAt(guessed, { x: FRAMED.centerX, y: guessed.body.y0 + guessed.scale }), 'body');
  assert.deepEqual(regionsFor({ eyeR: { eye_center: ['x'] } }, FRAMED), guessed);
});

test('a point on screen maps into the view shown', () => {
  const view = { centerX: 1000, centerY: 1200, width: 1000, height: 2000 };
  assert.deepEqual(screenToModel(0.5, 0.5, view), { x: 1000, y: 1200 });
  assert.deepEqual(screenToModel(0, 0, view), { x: 500, y: 200 });
  assert.deepEqual(screenToModel(1, 1, view), { x: 1500, y: 2200 });
});

// --- how pokes add up --------------------------------------------------------------------

test('one poke startles her (shy on a cheek), two to four make her giggle, five make her pout', () => {
  const counter = new PokeCounter();
  assert.equal(counter.poke(0, 'head').reaction, 'surprised');
  assert.equal(counter.poke(0.5, 'head').reaction, 'giggle');
  assert.equal(counter.poke(1.0, 'body').reaction, 'giggle');
  assert.equal(counter.poke(1.5, 'head').reaction, 'giggle');
  const fifth = counter.poke(2.0, 'head');
  assert.deepEqual(fifth, { count: 5, reaction: 'pout' });
  assert.equal(new PokeCounter().poke(0, 'cheek').reaction, 'shy');
  assert.equal(reactionFor(9, 'cheek'), 'pout');
});

test('pokes more than 3 s apart do not add up, and the pout calms down', () => {
  const counter = new PokeCounter();
  counter.poke(0, 'head');
  assert.equal(counter.poke(3.1, 'head').reaction, 'surprised');
  for (let i = 0; i < 5; i++) counter.poke(10 + i * 0.2, 'head');
  assert.equal(counter.count(11), 5);
  assert.equal(counter.count(14), 0);
  assert.equal(counter.poke(14, 'cheek').reaction, 'shy');
});

test('a reaction\'s face comes and goes in its time; while she talks there is none', () => {
  const start = reactionFace('surprised', 0.05, false);
  assert.equal(start.emotion, 'surprised');
  assert.ok(start.squeeze > 0.5, 'eyes squeezed as it lands');
  const middle = reactionFace('surprised', 0.8, false);
  assert.equal(middle.weight, 1);
  assert.equal(middle.squeeze, 0);
  assert.deepEqual(reactionFace('surprised', 1.6, false).emotion, null);
  const giggle = reactionFace('giggle', 0.5, false);
  assert.equal(giggle.emotion, 'happy');
  assert.ok(giggle.squeeze > 0.8, 'eyes closed');
  assert.ok(giggle.laugh > 0.3, 'laughing');
  assert.equal(reactionFace('pout', 3, false).emotion, 'angry');
  for (const kind of ['surprised', 'shy', 'giggle', 'pout'] as const) {
    assert.deepEqual(reactionFace(kind, 0.5, true), { emotion: null, weight: 0, squeeze: 0, laugh: 0 }, kind);
  }
});

test('a reaction\'s feeling shows over hers by its weight, and hers are left alone', () => {
  const hers = wearing('sad');
  const over = withReaction(hers, { emotion: 'surprised', weight: 0.5, squeeze: 0, laugh: 0 });
  assert.equal(over.surprised, 0.5 + hers.surprised * 0.5);
  assert.equal(over.sad, hers.sad * 0.5);
  assert.equal(hers.sad, wearing('sad').sad);
  assert.equal(withReaction(hers, STILL.face), hers);
});

// --- springs -----------------------------------------------------------------------------

test('a kicked spring overshoots, then settles where it is pulled', () => {
  let spring: Spring = { value: 0, velocity: 200 };
  let crossedBack = false;
  let peak = 0;
  for (let i = 0; i < 300; i++) {
    spring = stepSpring(spring, 0, 1 / 60, 100);
    peak = Math.max(peak, spring.value);
    if (spring.value < -0.5) crossedBack = true;
  }
  assert.ok(peak > 5, `it moved (${peak})`);
  assert.ok(crossedBack, 'it sprang back past where it was');
  assert.ok(Math.abs(spring.value) < 0.05 && Math.abs(spring.velocity) < 0.5, JSON.stringify(spring));
});

test('a spring never goes past its limit, however hard it is kicked or however long the frame', () => {
  let spring: Spring = { value: 0, velocity: 1e6 };
  for (let i = 0; i < 50; i++) {
    spring = stepSpring(spring, 50, i === 10 ? 5 : 1 / 60, 14);
    assert.ok(Math.abs(spring.value) <= 14, String(spring.value));
  }
  assert.equal(spring.value, 14);
});

// --- all of it ---------------------------------------------------------------------------

function run(toucher: Toucher, from: number, seconds: number, talking = false) {
  const poses = [];
  for (let t = from; t < from + seconds; t += 1 / 60) poses.push(toucher.step(1 / 60, t, talking));
  return poses;
}

test('a poke on the right of her face turns her head away from it, and she comes back', () => {
  const toucher = new Toucher(regions);
  toucher.poke({ x: 1200, y: 700 }, 'head', 0, false);
  const poses = run(toucher, 0, 3);
  const turned = Math.min(...poses.slice(0, 30).map((p) => p.yaw));
  assert.ok(turned < -5, `turned away (${turned})`);
  for (const pose of poses) {
    for (const axis of Object.keys(TOUCH_LIMITS) as (keyof typeof TOUCH_LIMITS)[]) {
      assert.ok(Math.abs(pose[axis]) <= TOUCH_LIMITS[axis], axis);
    }
  }
  assert.equal(poses[20]!.face.emotion, 'surprised');
  const last = poses[poses.length - 1]!;
  assert.ok(Math.abs(last.yaw) < 0.5, `settled (${last.yaw})`);
  assert.equal(last.face.emotion, null);
  assert.ok(toucher.settled);
});

test('three quick pokes are a giggle: happy, eyes shut, laughing and bouncing', () => {
  const toucher = new Toucher(regions);
  toucher.poke({ x: 1030, y: 1500 }, 'body', 0, false);
  toucher.poke({ x: 1030, y: 1500 }, 'body', 0.3, false);
  toucher.poke({ x: 1030, y: 1500 }, 'body', 0.6, false);
  const poses = run(toucher, 0.6, 0.6);
  assert.ok(poses.some((p) => p.face.emotion === 'happy' && p.face.squeeze > 0.8 && p.face.laugh > 0.3));
  assert.ok(poses.some((p) => Math.abs(p.bounce) > 0.3), 'bobbing');
  assert.ok(poses.some((p) => p.shoulders > 0.3), 'shoulders');
});

test('while she talks a poke moves her less and never changes her face', () => {
  const quiet = new Toucher(regions);
  const talking = new Toucher(regions);
  quiet.poke({ x: 1200, y: 700 }, 'head', 0, false);
  talking.poke({ x: 1200, y: 700 }, 'head', 0, true);
  const a = run(quiet, 0, 1);
  const b = run(talking, 0, 1, true);
  const most = (poses: { yaw: number }[]) => Math.max(...poses.map((p) => Math.abs(p.yaw)));
  assert.ok(most(b) < most(a) * 0.7, `${most(b)} < ${most(a)}`);
  assert.ok(most(b) > 1, 'but it still moves her');
  for (const pose of b) assert.deepEqual(pose.face, STILL.face);
});

test('a drag turns her eyes and head to the finger; on the body it sways her, and she springs back', () => {
  const toucher = new Toucher(regions);
  const start = { x: 1030, y: 1500 };
  toucher.dragTo(start, { x: 1600, y: 1500 }, 'body');
  const held = run(toucher, 0, 1.5);
  const leaning = held[held.length - 1]!;
  assert.ok(leaning.gaze === 1 && leaning.gazeX > 0.5, 'looking at the finger');
  assert.ok(leaning.yaw > 3, 'head towards it');
  assert.ok(Math.abs(leaning.bodyZ) > 3, 'swayed');
  for (const pose of held) assert.ok(Math.abs(pose.bodyZ) <= TOUCH_LIMITS.bodyZ);
  // Dragged absurdly far: still within limits.
  toucher.dragTo(start, { x: 90000, y: -90000 }, 'body');
  for (const pose of run(toucher, 1.5, 1)) {
    assert.ok(Math.abs(pose.bodyZ) <= TOUCH_LIMITS.bodyZ && Math.abs(pose.roll) <= TOUCH_LIMITS.roll);
  }
  toucher.release();
  const after = run(toucher, 2.5, 3);
  assert.ok(after.some((p) => Math.sign(p.bodyZ) !== Math.sign(leaning.bodyZ) && Math.abs(p.bodyZ) > 0.2), 'a wobble past rest');
  const rest = after[after.length - 1]!;
  assert.ok(Math.abs(rest.bodyZ) < 0.3 && rest.gaze === 0, 'back at rest');
});

test('a press off her turns her eyes and head fully to it; let go, she glances a moment, then looks back', () => {
  const toucher = new Toucher(regions);
  toucher.lookAt({ x: 1900, y: 400 });
  const held = run(toucher, 0, 1.5).pop()!;
  assert.ok(held.gaze === 1 && held.gazeX > 0.5 && held.gazeY > 0, 'eyes on it, up and to the side');
  assert.ok(held.yaw > 5, `head towards it (${held.yaw})`);
  assert.equal(held.bodyZ, 0, 'no sway: it is not a drag on her body');
  assert.equal(toucher.settled, false);
  // A quick click: pressed and let go at once, she still looks there a moment.
  toucher.lookEnd(1.5);
  assert.equal(run(toucher, 1.5, GLANCE_SECONDS - 0.1).pop()!.gaze, 1);
  const after = run(toucher, 1.5 + GLANCE_SECONDS + 0.05, 3);
  assert.equal(after[0]!.gaze, 0, 'then looks back');
  assert.ok(Math.abs(after[after.length - 1]!.yaw) < 0.3, 'head back at rest');
  assert.equal(toucher.settled, true);
});

test('a mouse over her draws her eyes gently; not while she is dragged', () => {
  const toucher = new Toucher(regions);
  toucher.hover({ x: 1600, y: 700 });
  const hovered = run(toucher, 0, 1.5).pop()!;
  assert.ok(hovered.gaze > 0 && hovered.gaze < 0.5, 'gently');
  assert.ok(hovered.yaw > 0 && hovered.yaw < 6, `small angle (${hovered.yaw})`);
  toucher.hover(null);
  assert.equal(run(toucher, 1.5, 0.1).pop()!.gaze, 0);
});

test('touch moves the head, body and eyes in the pose, and squeezes the eyes shut', () => {
  const pose = { ParamAngleX: 2, ParamEyeLOpen: 1, ParamEyeROpen: 0.8, ParamEyeBallX: 0.2 };
  const touched = withTouch(pose, {
    ...STILL,
    yaw: -10,
    bodyZ: 4,
    bounce: 0.5,
    shoulders: 0.3,
    gaze: 1,
    gazeX: -0.6,
    gazeY: 0.1,
    face: { emotion: 'surprised', weight: 1, squeeze: 0.5, laugh: 0 },
  });
  assert.equal(touched.ParamAngleX, -8);
  assert.equal(touched.ParamBodyAngleZ, 4);
  assert.equal(touched.ParamBodyBounce, 0.5);
  assert.equal(touched.ParamShoulderLift, 0.3);
  assert.equal(touched.ParamEyeBallX, -0.6);
  assert.equal(touched.ParamEyeLOpen, 0.5);
  assert.equal(touched.ParamEyeROpen, 0.4);
  assert.equal(pose.ParamAngleX, 2, 'the pose given is untouched');
  assert.deepEqual(withTouch(pose, STILL), { ...pose, ParamAngleX: 2, ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleX: 0, ParamBodyAngleZ: 0 });
});

// --- pointers: a finger and a mouse ---------------------------------------------------------

const at = (kind: PointerSample['kind'], x: number, y: number, t: number, buttons = 0, id = 1): PointerSample => ({
  id,
  kind,
  x,
  y,
  t,
  buttons,
});

for (const kind of ['touch', 'mouse'] as const) {
  test(`${kind}: a short press on her that hardly moves is a poke where it went down`, () => {
    const gesture = new PointerGesture();
    assert.deepEqual(gesture.down(at(kind, 100, 200, 0, 1), 'head'), { type: 'capture' });
    assert.deepEqual(gesture.move(at(kind, 104, 203, 0.05, 1), null), { type: 'none' });
    assert.deepEqual(gesture.up(at(kind, 104, 203, 0.12)), { type: 'poke', x: 100, y: 200, region: 'head' });
  });

  test(`${kind}: pressed on her and moved is a drag, and letting go releases her`, () => {
    const gesture = new PointerGesture();
    gesture.down(at(kind, 100, 200, 0, 1), 'body');
    const drag = gesture.move(at(kind, 100 + DRAG_PIXELS + 1, 200, 0.1, 1), null);
    assert.deepEqual(drag, { type: 'drag', startX: 100, startY: 200, x: 113, y: 200, region: 'body' });
    // Once a drag, always a drag, even back near where it began.
    assert.equal(gesture.move(at(kind, 101, 200, 0.2, 1), null).type, 'drag');
    assert.deepEqual(gesture.up(at(kind, 101, 200, 0.3)), { type: 'release' });
  });

  test(`${kind}: a press that misses her makes her look there, never a poke, drag or long-press`, () => {
    // 9 Dec 2026: only a press on her face turned her to the pointer; anywhere on the stage should.
    const gesture = new PointerGesture();
    assert.deepEqual(gesture.down(at(kind, 5, 5, 0, 1), null), { type: 'look', x: 5, y: 5 });
    assert.equal(gesture.active, true);
    // Held and moved (even a little), she follows it.
    assert.deepEqual(gesture.move(at(kind, 7, 6, 0.05, 1), 'head'), { type: 'look', x: 7, y: 6 });
    assert.deepEqual(gesture.move(at(kind, 400, 300, 0.2, 1), 'body'), { type: 'look', x: 400, y: 300 });
    assert.deepEqual(gesture.hold(1, 5), { type: 'none' });
    assert.deepEqual(gesture.up(at(kind, 400, 300, 0.3)), { type: 'lookEnd' });
    assert.equal(gesture.active, false);
    assert.deepEqual(gesture.up(at(kind, 400, 300, 0.4)), { type: 'none' });
  });
}

test('a long press without moving is not a poke', () => {
  const gesture = new PointerGesture();
  gesture.down(at('touch', 100, 200, 0, 1), 'head');
  assert.deepEqual(gesture.up(at('touch', 100, 200, 1.2)), { type: 'none' });
});

test('held still on her past HOLD_SECONDS is a long-press, once, and no poke or drag follows', () => {
  const gesture = new PointerGesture();
  gesture.down(at('touch', 100, 200, 0, 1), 'head');
  // Too soon, or another finger: nothing.
  assert.deepEqual(gesture.hold(1, HOLD_SECONDS - 0.1), { type: 'none' });
  assert.deepEqual(gesture.hold(2, HOLD_SECONDS + 0.1), { type: 'none' });
  assert.deepEqual(gesture.hold(1, HOLD_SECONDS + 0.01), { type: 'hold', region: 'head' });
  assert.deepEqual(gesture.hold(1, HOLD_SECONDS + 0.5), { type: 'none' });
  assert.deepEqual(gesture.move(at('touch', 100 + DRAG_PIXELS + 5, 200, 0.8, 1), null), { type: 'none' });
  assert.deepEqual(gesture.up(at('touch', 100, 200, 0.9)), { type: 'none' });
  assert.equal(gesture.active, false);
});

test('a drag, or a press already let go, never becomes a long-press', () => {
  const gesture = new PointerGesture();
  gesture.down(at('touch', 100, 200, 0, 1), 'body');
  gesture.move(at('touch', 100 + DRAG_PIXELS + 1, 200, 0.1, 1), null);
  assert.deepEqual(gesture.hold(1, HOLD_SECONDS + 0.1), { type: 'none' });
  gesture.up(at('touch', 120, 200, 0.2));
  gesture.down(at('touch', 100, 200, 1, 1), 'head');
  assert.equal(gesture.up(at('touch', 100, 200, 1.1)).type, 'poke');
  assert.deepEqual(gesture.hold(1, 1 + HOLD_SECONDS + 0.1), { type: 'none' });
});

test('the page says when she is held', () => {
  const stage = readFileSync(new URL('../stage.ts', import.meta.url), 'utf8');
  assert.match(stage, /case 'hold':\s*post\(\{ type: 'held', region: action\.region \}\);/);
  assert.match(stage, /act\(gesture\.hold\(event\.pointerId, this\.timer\.getElapsed\(\)\), event\);/);
  // The timer goes when the press ends, is cancelled, or turns into a drag.
  assert.match(stage, /if \(action\.type === 'drag'\) stopHold\(\);/);
  assert.match(stage, /const finish = \(event: PointerEvent\) => \{\s*stopHold\(\);/);
});

test('a stage back in front is redrawn: fitted afresh in the page', () => {
  const stage = readFileSync(new URL('../stage.ts', import.meta.url), 'utf8');
  assert.match(stage, /if \(shouldRun && this\.frame === 0\) \{[^}]*this\.resize\(\);/);
});

test('only a mouse with no button held hovers; a finger never does', () => {
  const gesture = new PointerGesture();
  assert.deepEqual(gesture.move(at('mouse', 50, 60, 0), 'head'), { type: 'hover', x: 50, y: 60 });
  assert.deepEqual(gesture.move(at('mouse', 5, 6, 0.1), null), { type: 'hover', x: null, y: null });
  assert.deepEqual(gesture.move(at('touch', 50, 60, 0.2), 'head'), { type: 'none' });
  assert.deepEqual(gesture.move(at('mouse', 50, 60, 0.3, 1), 'head'), { type: 'none' });
  assert.deepEqual(gesture.leave({ kind: 'mouse' }), { type: 'hover', x: null, y: null });
  assert.deepEqual(gesture.leave({ kind: 'touch' }), { type: 'none' });
});

test('a look ends only with its own pointer: another press meanwhile does nothing; a cancel ends it', () => {
  const gesture = new PointerGesture();
  gesture.down(at('touch', 5, 5, 0, 1, 1), null);
  assert.deepEqual(gesture.down(at('touch', 100, 200, 0.01, 1, 2), 'head'), { type: 'none' });
  assert.deepEqual(gesture.move(at('touch', 120, 200, 0.02, 1, 2), null), { type: 'none' });
  assert.deepEqual(gesture.up(at('touch', 120, 200, 0.05, 0, 2)), { type: 'none' });
  assert.deepEqual(gesture.leave({ kind: 'mouse' }), { type: 'none' });
  assert.deepEqual(gesture.cancel({ id: 1 }), { type: 'lookEnd' });
  // Free again: a press on her is a poke as before.
  assert.deepEqual(gesture.down(at('touch', 100, 200, 1, 1), 'head'), { type: 'capture' });
});

test('a second finger or a cancelled press does not poke; a cancelled drag releases her', () => {
  const gesture = new PointerGesture();
  gesture.down(at('touch', 100, 200, 0, 1, 1), 'head');
  assert.deepEqual(gesture.down(at('touch', 300, 200, 0.01, 1, 2), 'head'), { type: 'none' });
  assert.deepEqual(gesture.up(at('touch', 300, 200, 0.05, 0, 2)), { type: 'none' });
  assert.deepEqual(gesture.cancel({ id: 1 }), { type: 'none' });
  gesture.down(at('touch', 100, 200, 1, 1), 'body');
  gesture.move(at('touch', 160, 200, 1.1, 1), null);
  assert.deepEqual(gesture.cancel({ id: 1 }), { type: 'release' });
});

// --- in the page ---------------------------------------------------------------------------

test('the stage listens on her canvas only, with touch-action none there, and never cancels events', () => {
  const stage = readFileSync(new URL('../stage.ts', import.meta.url), 'utf8');
  const touchPart = stage.slice(stage.indexOf('private attachTouch'), stage.indexOf('private isTalking'));
  assert.match(touchPart, /canvas\.style\.touchAction = 'none';/);
  assert.ok(!/document\.(body\.)?style\.touchAction|document\.addEventListener\('pointer/.test(stage));
  assert.ok(!/preventDefault/.test(touchPart));
  assert.match(touchPart, /canvas\.setPointerCapture\(event\.pointerId\)/);
  assert.match(touchPart, /canvas\.releasePointerCapture\(event\.pointerId\)/);
  for (const name of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerleave']) {
    assert.match(touchPart, new RegExp(`canvas\\.addEventListener\\('${name}'`), name);
  }
  assert.match(touchPart, /post\(\{ type: 'poked', region: action\.region, count \}\)/);
  assert.match(touchPart, /case 'look':[\s\S]{0,240}toucher\.lookAt\(pointAt\(action\.x, action\.y\)\);/);
  assert.match(touchPart, /case 'lookEnd':\s*toucher\.lookEnd\(this\.timer\.getElapsed\(\)\);/);
});

test('a tuning bounce wakes a settled toucher and settles again once finished', () => {
  const toucher = new Toucher(regions);
  assert.equal(toucher.settled, true);
  toucher.bounce(10);
  assert.equal(toucher.settled, false);
  const mid = toucher.step(1 / 60, 10.06, false);
  assert.ok(Math.abs(mid.bounce) > 0.1, 'bounce should animate while active');
  assert.equal(toucher.settled, false);
  const done = toucher.step(1 / 60, 10.8, false);
  assert.equal(done.bounce, 0);
  assert.equal(toucher.settled, true);
});

test('the stage message listener checks inherited window.origin for srcdoc iframes', () => {
  const stage = readFileSync(new URL('../stage.ts', import.meta.url), 'utf8');
  const listener = stage.slice(stage.indexOf("window.addEventListener('message'"));
  assert.match(listener, /event\.source !== window\.parent/);
  assert.match(listener, /event\.origin !== window\.origin/);
  assert.doesNotMatch(listener, /window\.location\.origin/);
});
