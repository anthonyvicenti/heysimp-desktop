import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isAvatarMapping, isAvatarRig, type RigControl } from '../../core/contract/avatarMapping.ts';
import { EMOTIONS } from '../../core/voice/emotion.ts';
import { wearing } from '../emotions.ts';
import { customExpressionsOf } from '../expressions.ts';
import { inspectRig, mappedExtras, matchRig, parameterValue, RigDriver } from '../matcher.ts';
import { pro2dRig } from '../pro2dRig.ts';

const expression = (id: string): RigControl => ({ id, min: 0, max: 1, default: 0, kind: 'expression' });

test('complete VRM expressions resolve all eleven feelings, even with custom and multilingual names', () => {
  const ids = ['neutral', '笑顔', 'Excited.02', 'fun', 'curious', 'Playful_０１', 'SHY', 'Surprise', 'Worried', 'Sorrow', 'anger'];
  const rig = inspectRig([...ids, 'blink', 'aa', 'lookLeft'].map(expression));
  const mapping = matchRig(rig);
  assert.ok(isAvatarRig(rig));
  assert.ok(rig.lipSync && rig.blink && rig.gaze);
  assert.ok(isAvatarMapping(mapping));
  assert.deepEqual(EMOTIONS.map((id) => mapping.rows[id]?.targets[0]?.id), ids);
  assert.deepEqual(mappedExtras(mapping), []);
});

test('ambiguous aliases, fixed switches and partial matches are unavailable, with no accessory guesses', () => {
  const rig = inspectRig([expression('Happy_01'), expression('Happy_02'), expression('WinkAccessory'),
    { ...expression('angry'), max: 0 }, expression('sadHat')]);
  const mapping = matchRig(rig);
  assert.equal(rig.lipSync, false);
  assert.equal(rig.blink, false);
  assert.ok(EMOTIONS.every((key) => mapping.rows[key]?.source === 'rest'));
  assert.deepEqual(mappedExtras(mapping), []);
  const pose = matchRig(inspectRig([{ ...expression('ParamAngleZ'), kind: 'pose', min: -30, max: 30 }]));
  assert.equal(pose.rows.playful?.source, 'pose');
});

test('manual assignments outrank presets, which outrank aliases. Lost controls are removed at load', () => {
  const rig = inspectRig([expression('Joy'), { ...expression('happy'), preset: 'happy' }, expression('Face_07')]);
  const defaults = matchRig(rig);
  assert.equal(defaults.rows.happy?.source, 'preset');
  const saved = { ...defaults, matcher: 5, overrides: { happy: { id: 'Face_07', weight: 0.7 }, blush: { id: 'Face_07', weight: 1 } } };
  assert.equal(matchRig(rig, saved).rows.happy?.source, 'override');
  assert.deepEqual(mappedExtras(matchRig(rig, saved)), [{ id: 'blush', label: 'Blush' }]);
  const edited = matchRig(inspectRig(rig.controls.slice(0, 2)), saved);
  assert.deepEqual(edited.overrides, {});
  assert.equal(edited.rows.happy?.source, 'preset');
  assert.ok(!isAvatarMapping({ ...saved, overrides: { blush: { id: 'any', weight: 1.1 } } }));
  assert.ok(!isAvatarMapping({ ...saved, overrides: { hidden: { id: 'any', weight: 1 } } }));
  assert.ok(!isAvatarMapping({ ...saved, rows: { blush: { source: 'alias', targets: [{ id: 'Face_07', weight: NaN }] } } }));
});

test('VRM keeps a 60/40 playful blend. A wink owns its lid, releases it, and a mouth lock yields to speech', () => {
  const rig = inspectRig([{ ...expression('happy'), locksMouth: true },
    ...['relaxed', 'blinkLeft', 'blinkRight', 'aa'].map(expression)]);
  const face = new RigDriver(rig);
  assert.deepEqual(face.mapping.rows.playful?.targets, [{ id: 'happy', weight: 0.6 }, { id: 'relaxed', weight: 0.4 }]);
  const talking = face.step(1, wearing('playful'), 'wink', true, 0.9, 1);
  assert.equal(talking.get('aa'), 0.9);
  assert.equal(talking.get('relaxed'), 0.4);
  assert.ok(!talking.has('happy'));
  assert.ok(!talking.has('blinkLeft'));
  assert.ok(talking.get('blinkRight')! > 0.99);
  const rest = face.step(1, wearing('neutral'), null, false, 0, 0.75);
  assert.equal(rest.get('blinkLeft'), 0.75);
  assert.equal(rest.get('blinkRight'), 0.75);
  assert.equal(parameterValue({ ...expression('Face_07'), binary: true }, 0.49), 0);
  assert.equal(parameterValue({ ...expression('Face_07'), binary: true }, 0.9), 1);
});

test('Pro2D matches only bound controls, preserving the playful pose and a working custom cue', () => {
  const ids = ['ParamAngleZ', 'ParamMouthForm', 'ParamEyeLOpen', 'ParamEyeROpen', 'ParamMouthOpenY'];
  const model = {
    deformers: [{ bindings: ids.map((id) => ({ params: [id], values: [0, 1] })) }],
    customExpressions: [{ id: 'Face_07', pose: { mouthForm: 0.5 } }, { id: 'Glare' }],
  };
  const params = [...ids, 'ParamCheek'].map((id) => ({
    id, min: id.includes('Open') ? 0 : -1, default: id.includes('Eye') ? 1 : 0, max: 1,
  }));
  const rig = pro2dRig(model, params, customExpressionsOf(model, true));
  assert.equal(rig.controls.some((c) => c.id === 'Face_07'), true);
  assert.equal(rig.controls.some((c) => c.id === 'Glare' || c.id === 'ParamCheek'), false);
  const mapping = matchRig(rig);
  assert.equal(mapping.rows.playful?.source, 'blend');
  assert.equal(mapping.rows.wink?.targets[0]?.weight, -1);
  assert.ok(isAvatarMapping(mapping));
});

test('a mouth-blocking preset gives way to a working smile while talking and comes back at rest', () => {
  const rig = inspectRig([{ ...expression('happy'), locksMouth: true, preset: 'happy' }, expression('Smile'), expression('aa')]);
  const face = new RigDriver(rig);
  const speaking = face.step(1, wearing('happy'), null, true, 0.8, 0);
  assert.equal(speaking.get('Smile'), 1);
  assert.equal(speaking.get('aa'), 0.8);
  assert.ok(!speaking.has('happy'));
  const idle = face.step(1, wearing('happy'), null, false, 0, 0);
  assert.equal(idle.get('happy'), 1);
  assert.ok(!idle.has('Smile'));
});
