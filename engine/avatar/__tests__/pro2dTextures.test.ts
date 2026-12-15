import assert from 'node:assert/strict';
import { test } from 'node:test';

import { textureBaseFor } from '../pro2dTextures.ts';

const MODEL_URL = 'https://heysimp-worker.example.workers.dev/v1/pro2d/bundles/tohru/f19cda0c3b60/model.json';

test('a bundle naming its textures bare reads them from layers/ beside model.json', () => {
  const model = { meshes: [{ texture: 'CheekBlushL.png' }, { texture: 'BlazerBody.png' }] };
  assert.equal(
    textureBaseFor(MODEL_URL, model),
    'https://heysimp-worker.example.workers.dev/v1/pro2d/bundles/tohru/f19cda0c3b60/layers/',
  );
});

test('a model that already names the layers folder is read from beside model.json', () => {
  const model = { meshes: [{ texture: 'layers/CheekBlushL.png' }] };
  assert.equal(
    textureBaseFor(MODEL_URL, model),
    'https://heysimp-worker.example.workers.dev/v1/pro2d/bundles/tohru/f19cda0c3b60/',
  );
});

test('a query or fragment on the model address does not end up in the folder', () => {
  assert.equal(
    textureBaseFor(`${MODEL_URL}?v=f19cda0c3b60#x`, { meshes: [] }),
    'https://heysimp-worker.example.workers.dev/v1/pro2d/bundles/tohru/f19cda0c3b60/layers/',
  );
});

test('a model without meshes, or with odd ones, still gets the layers folder', () => {
  const expected = 'https://heysimp-worker.example.workers.dev/v1/pro2d/bundles/tohru/f19cda0c3b60/layers/';
  assert.equal(textureBaseFor(MODEL_URL, {}), expected);
  assert.equal(textureBaseFor(MODEL_URL, { meshes: [null, 3, { texture: 7 }] }), expected);
});
