import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { SelectionView } from '../src/lib/models';
import { previewActions, PreviewPortraits } from '../src/renderer/modelGallery';

const preview: SelectionView = {
  draft: false, url: 'app://stage/avatar/opaque/package',
  asset: { format: 'vrm', revision: 'v1', mappingRevision: 0, packaged: true, mapping: null },
  model: {
    name: 'Test model', slug: 'model', source: 'uploaded', format: 'vrm',
    revision: 'v1', mappingRevision: 0, size: 100, actions: ['preview', 'apply', 'rename', 'delete', 'map'],
  },
};

test('the worn model, a different preview and an unsaved import offer distinct actions', () => {
  const worn = previewActions(preview, 'model', true, false);
  assert.equal(worn.active, true);
  assert.equal(worn.use, false);
  assert.equal(worn.save, false);
  assert.equal(previewActions(preview, 'model', true, true).save, true);
  const other = previewActions(preview, 'worn', true, false);
  assert.equal(other.active, false);
  assert.equal(other.use, true);
  assert.equal(other.save, false);
  assert.ok(other.rename && other.remove);
  const draft = previewActions({ ...preview, draft: true }, 'worn', true, false);
  assert.ok(draft.use && draft.save && draft.customize);
  assert.ok(!draft.rename && !draft.remove);
});

test('loading and unavailable models can never be applied or saved, but a broken upload can be removed', () => {
  const loading = previewActions(preview, 'worn', false, true);
  assert.ok(!loading.use && !loading.save && !loading.ready);
  const unavailable = previewActions({ ...preview, model: { ...preview.model, unavailable: 'Not supported' } }, 'worn', true, true);
  assert.ok(!unavailable.use && !unavailable.save && !unavailable.customize);
  assert.equal(unavailable.remove, true);
  const starter = previewActions({ ...preview, model: { ...preview.model, source: 'starter', actions: ['apply'] } }, 'worn', true, false);
  assert.ok(starter.use && !starter.remove && !starter.rename && !starter.customize);
});

test('the gallery accepts one portrait of the selected revision and ignores obsolete loads, stale revisions and foreign URLs', () => {
  const cache = new PreviewPortraits();
  const answer = { type: 'portrait', loadId: 8, data: 'data:image/jpeg;base64,/9j/2Q==' };
  const updated = { ...preview, model: { ...preview.model, revision: 'v2' } };
  assert.equal(cache.request({ ...preview, draft: true }, 7), undefined);
  assert.deepEqual(cache.request(preview, 8), { type: 'portrait', loadId: 8 });
  assert.equal(cache.request(preview, 8), undefined);
  assert.equal(cache.receive({ ...answer, loadId: 7 }, preview), false);
  assert.equal(cache.receive(answer, updated), false);
  assert.equal(cache.receive({ ...answer, data: 'https://example.invalid/image.jpg' }, preview), false);
  assert.equal(cache.receive(answer, preview), true);
  assert.equal(cache.receive(answer, preview), false);
  assert.equal(cache.get(preview.model), answer.data);
  assert.equal(cache.get(updated.model), undefined);
  assert.equal(cache.request(preview, 9), undefined);
  cache.forget(preview.model);
  assert.equal(cache.get(preview.model), undefined);
  cache.request(preview, 10);
  cache.clear();
  assert.equal(cache.receive({ ...answer, loadId: 10 }, preview), false);
});
