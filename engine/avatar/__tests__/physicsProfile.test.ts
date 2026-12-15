import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  applyPhysicsProfile,
  BOUNCE_RESPONSE_MAX,
  bounceEffects,
  BREAST_BOUNCE_MAX,
  BREAST_TRAVEL_MAX,
  breastBounceOf,
  breastTravelBindings,
  bounceScaleFor,
  setBreastTravel,
} from '../pro2dPose.ts';
import { regionAt, regionsFor, Toucher, withTouch } from '../touch.ts';

test('the chest bounce is the model file\'s own, clamped to 0..10', () => {
  assert.equal(breastBounceOf({ physicsProfile: { breastBounce: 1.8 } }), 1.8);
  assert.equal(breastBounceOf({ physicsProfile: { breastBounce: 7.5 } }), 7.5);
  assert.equal(breastBounceOf({ physicsProfile: { breastBounce: 40 } }), BREAST_BOUNCE_MAX);
  assert.equal(BREAST_BOUNCE_MAX, 10);
  assert.equal(breastBounceOf({ physicsProfile: { breastBounce: -1 } }), 0);
  assert.equal(breastBounceOf({ physicsProfile: { breastBounce: 0 } }), 0);
});

test('without a readable profile it is 1, as the engine has it', () => {
  for (const model of [
    {},
    null,
    undefined,
    'model',
    { physicsProfile: null },
    { physicsProfile: [] },
    { physicsProfile: {} },
    { physicsProfile: { breastBounce: '2' } },
    { physicsProfile: { breastBounce: Number.NaN } },
    { physicsProfile: { breastBounce: Number.POSITIVE_INFINITY } },
  ]) {
    assert.equal(breastBounceOf(model), 1, JSON.stringify(model));
  }
});

test('it is set on every load, so the next model without one is back to 1', () => {
  const engine = { breastBounceScale: 1 };
  applyPhysicsProfile(engine, { physicsProfile: { breastBounce: 2 } });
  assert.equal(engine.breastBounceScale, 2);
  applyPhysicsProfile(engine, { name: 'another' });
  assert.equal(engine.breastBounceScale, 1);
  const renderer = readFileSync(new URL('../pro2d.ts', import.meta.url), 'utf8');
  const constructor = renderer.slice(renderer.indexOf('private constructor('), renderer.indexOf('static async load'));
  assert.match(constructor, /applyPhysicsProfile\(engine, model\);/);
  // From the model file only: no avatar's value is written into the app.
  assert.ok(!/breastBounceScale\s*=/.test(renderer));
});

test('her bounce: the person\'s own over the model file\'s, over 1', () => {
  const tohru = { physicsProfile: { breastBounce: 2.09 } };
  assert.equal(bounceScaleFor(1.2, tohru), 1.2);
  assert.equal(bounceScaleFor(0, tohru), 0, 'a person may turn it off');
  assert.equal(bounceScaleFor(null, tohru), 2.09);
  assert.equal(bounceScaleFor(undefined, tohru), 2.09);
  assert.equal(bounceScaleFor(Number.NaN, tohru), 2.09);
  assert.equal(bounceScaleFor(null, {}), 1);
  assert.equal(bounceScaleFor(2, {}), 2);
  assert.equal(bounceScaleFor(9, tohru), 9);
  assert.equal(bounceScaleFor(12, tohru), 10);
  assert.equal(bounceScaleFor(-1, tohru), 0);
  const engine = { breastBounceScale: 1 };
  applyPhysicsProfile(engine, tohru, 1.2);
  assert.equal(engine.breastBounceScale, 1.2);
  applyPhysicsProfile(engine, tohru, null);
  assert.equal(engine.breastBounceScale, 2.09, 'reset: the model\'s again');
});

test('up to 2.5 Bounce is spring strength; past it, travel that eases into its ceiling', () => {
  for (const s of [0, 1, 2.09, 2.5]) assert.deepEqual(bounceEffects(s), { response: s, travel: 1 });
  let last = 1;
  for (let s = 2.55; s <= 10.001; s += 0.05) {
    const { response, travel } = bounceEffects(s);
    assert.equal(response, BOUNCE_RESPONSE_MAX);
    assert.ok(travel > last && travel < BREAST_TRAVEL_MAX, `${s}: ${travel}`);
    last = travel;
  }
  assert.ok(bounceEffects(10).travel > BREAST_TRAVEL_MAX - 0.3, 'most of the ceiling is reached by 10');
  assert.deepEqual(bounceEffects(40), bounceEffects(10));
  assert.deepEqual(bounceEffects(-3), bounceEffects(0));
});

test('the feel is smooth across 2.5: overall strength (response times travel) keeps its value and slope', () => {
  const gain = (s: number) => {
    const { response, travel } = bounceEffects(s);
    return response * travel;
  };
  const h = 1e-4;
  assert.ok(Math.abs(gain(2.5 + h) - gain(2.5 - h)) < 1e-3);
  const below = (gain(2.5) - gain(2.5 - h)) / h;
  const above = (gain(2.5 + h) - gain(2.5)) / h;
  assert.ok(Math.abs(below - 1) < 1e-3 && Math.abs(above - 1) < 1e-2, `${below} ${above}`);
});

/** An engine as far as travel reads it: a breast spring2d chain, meshes and deformers. */
function fakeEngine() {
  const binding = (params: string[], scale?: number) => (scale === undefined ? { params } : { params, scale });
  const breastY = binding(['ParamBreastY']);
  const breastX = binding(['ParamBreastX'], 0.5);
  const squash = binding(['ParamBreastSquash']);
  const mixed = binding(['ParamBreastY', 'ParamAngleX']);
  const hair = binding(['ParamHairFront']);
  const onDeformer = binding(['ParamBreastX']);
  const opacity = binding(['ParamBreastY']);
  const engine = {
    breastBounceScale: 1,
    physicsChains: [
      {
        group: 'breast',
        omegaSq: 16.5,
        outputs: [
          { param: 'ParamBreastX', type: 'x' },
          { param: 'ParamBreastY', type: 'y' },
          { param: 'ParamBreastSquash', type: 'squash' },
        ],
      },
      // A pendulum chain is not scaled by breastBounceScale, so nothing of it is travel either.
      { group: 'breast', outputs: [{ param: 'ParamHairFront' }] },
    ],
    meshes: [
      { vertexBindings: [breastY, breastX, squash, mixed], opacityBindings: [opacity] },
      { vertexBindings: [hair], pathDeformer: null },
    ],
    deformers: new Map([['Chest', { bindings: [onDeformer] }]]),
  };
  return { engine, breastY, breastX, squash, mixed, hair, onDeformer, opacity };
}

test('travel scales only the bindings read from the breast springs\' movement, from their own scale', () => {
  const { engine, breastY, breastX, squash, mixed, hair, onDeformer, opacity } = fakeEngine();
  assert.deepEqual(
    breastTravelBindings(engine).map((t) => t.binding),
    [breastY, breastX, onDeformer],
  );
  setBreastTravel(engine, 2);
  assert.equal(breastY.scale, 2);
  assert.equal(breastX.scale, 1, 'its own 0.5, doubled');
  assert.equal(onDeformer.scale, 2);
  // Squash (shape, it tears), bindings that read anything else, and fades are left as modelled.
  for (const b of [squash, mixed, hair, opacity]) assert.equal('scale' in b, false);
  setBreastTravel(engine, 1);
  assert.equal(breastX.scale, 0.5, 'back to the model\'s own');
});

test('applying a profile sets strength and travel together; a model without breast springs is untouched', () => {
  const { engine, breastY } = fakeEngine();
  applyPhysicsProfile(engine, {}, 10);
  assert.equal(engine.breastBounceScale, BOUNCE_RESPONSE_MAX);
  assert.equal(breastY.scale, bounceEffects(10).travel);
  applyPhysicsProfile(engine, { physicsProfile: { breastBounce: 2.09 } });
  assert.equal(engine.breastBounceScale, 2.09);
  assert.equal(breastY.scale, 1);
  const plain = { breastBounceScale: 1 };
  applyPhysicsProfile(plain, {}, 8);
  assert.deepEqual(breastTravelBindings(plain), []);
});

test('the renderer sets the person\'s value over its model\'s, and the stage reports the model\'s', () => {
  const renderer = readFileSync(new URL('../pro2d.ts', import.meta.url), 'utf8');
  assert.match(renderer, /setBody\(body: BodyTuning \| null\): void \{\s*applyPhysicsProfile\(this\.engine, this\.profile, body\?\.breastBounce \?\? null\);/);
  const stage = readFileSync(new URL('../stage.ts', import.meta.url), 'utf8');
  assert.equal((stage.match(/breastBounce: avatar\.breastBounce,/g) ?? []).length, 2);
  assert.match(stage, /case 'bounce':\s*this\.toucher\?\.bounce\(this\.timer\.getElapsed\(\)\);/);
});

test('a preview bounce is a body bob with no face, and a slider dragged does not keep restarting it', () => {
  const toucher = new Toucher(
    regionsFor(undefined, { centerX: 1024, top: 300, height: 2048 }),
  );
  toucher.bounce(0);
  toucher.bounce(0.1); // ignored: still bobbing
  let most = 0;
  for (let t = 0; t < 0.5; t += 1 / 60) {
    const pose = toucher.step(1 / 60, t, false);
    assert.equal(pose.face.emotion, null);
    most = Math.max(most, Math.abs(pose.bounce));
  }
  assert.ok(most > 0.4, String(most));
});

test('a poke on her chest is a body poke, and the bounce it gives is the same size as before', () => {
  const regions = regionsFor(
    { eyeR: { eye_center: [886, 765] }, eyeL: { eye_center: [1165, 761] }, mouth: { lip_cx: 1030, lip_cy: 947 } },
    { centerX: 1024, top: 300, height: 2048 },
  );
  assert.equal(regionAt(regions, { x: 1030, y: 1600 }), 'body');
  const toucher = new Toucher(regions);
  toucher.poke({ x: 1030, y: 1600 }, 'body', 0, false);
  let most = 0;
  for (let t = 0; t < 0.8; t += 1 / 60) {
    const pose = withTouch({}, toucher.step(1 / 60, t, false));
    most = Math.max(most, Math.abs(pose.ParamBodyBounce ?? 0));
  }
  assert.ok(most > 0.4 && most <= 0.7, String(most));
});
