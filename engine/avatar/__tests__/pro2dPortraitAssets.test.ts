import assert from 'node:assert/strict';
import { test } from 'node:test';

import { selectPortraitAssets } from '../pro2d/pro2d-engine.js';

test('selectPortraitAssets keeps only visible resting meshes, active masks, and center multiView texture', () => {
  const mvTextures = [
    'v6_mv/head_left_down.webp',
    'v6_mv/head_left_mid.webp',
    'v6_mv/head_left_up.webp',
    'v6_mv/head_mid_down.webp',
    'v6_mv/head_mid_front.webp',
    'v6_mv/head_mid_up.webp',
    'v6_mv/head_right_down.webp',
    'v6_mv/head_right_mid.webp',
    'v6_mv/head_right_up.webp',
  ];

  const model = {
    mouthMode: 'sprite_swap',
    parameters: [
      { id: 'ParamAngleX', min: -30, default: 0, max: 30 },
      { id: 'ParamAngleY', min: -30, default: 0, max: 30 },
      { id: 'ParamMouthOpenY', min: 0, default: 0, max: 1 },
      { id: 'ParamMouthForm', min: -1, default: 0, max: 1 },
      { id: 'ParamMouthSprite', min: 0, default: 0, max: 11 },
      { id: 'ParamExprTears', min: 0, default: 0, max: 1 },
    ],
    meshes: [
      {
        id: 'head',
        texture: 'head_fallback.png',
        opacity: 1,
        multiView: {
          paramX: 'ParamAngleX',
          paramY: 'ParamAngleY',
          keysX: [-30, 0, 30],
          keysY: [-30, 0, 30],
          textures: mvTextures,
        },
      },
      {
        id: 'eye_white',
        texture: 'eye_white.png',
        opacity: 1,
        maskOnly: true,
      },
      {
        id: 'iris',
        texture: 'iris.png',
        opacity: 1,
        clipIds: ['eye_white'],
      },
      {
        id: 'unused_mask',
        texture: 'unused_mask.png',
        opacity: 1,
        maskOnly: true,
      },
      {
        id: 'mouth_closed',
        texture: 'mouth_0.png',
        opacity: 0,
        opacityBindings: [{ params: ['ParamMouthSprite'], keys: [[0, 1]], values: [1, 0] }],
      },
      {
        id: 'mouth_wide_ah',
        texture: 'mouth_9.png',
        opacity: 0,
        opacityBindings: [{ params: ['ParamMouthSprite'], keys: [[8, 9, 10]], values: [0, 1, 0] }],
      },
      {
        id: 'expr_tears',
        texture: 'tears.png',
        opacity: 0,
        opacityBindings: [{ params: ['ParamExprTears'], keys: [[0, 1]], values: [0, 1] }],
      },
    ],
  };

  const { activeMeshes, uniqueTexPaths } = selectPortraitAssets(model, {
    ParamAngleX: 0,
    ParamAngleY: 0,
    ParamMouthOpenY: 0,
    ParamMouthForm: 0.08,
    ParamExprTears: 0,
  });

  const activeIds = activeMeshes.map((m) => (m as { id: string }).id);
  assert.deepEqual(activeIds, ['head', 'eye_white', 'iris', 'mouth_closed']);
  assert.deepEqual(
    [...uniqueTexPaths].sort(),
    ['eye_white.png', 'iris.png', 'mouth_0.png', 'v6_mv/head_mid_front.webp'],
  );
});
