import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { SelectionView } from '../src/lib/models';
import type { LookModelItem } from '../src/lib/settingsModal';
import { LookPreviewController, type ThumbnailReleasePayload } from '../src/renderer/lookController';

const VALID_PORTRAIT = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
const VALID_PORTRAIT_2 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAg==';

function makeModel(overrides: Partial<LookModelItem> & Pick<LookModelItem, 'slug' | 'name' | 'source'>): LookModelItem {
  return {
    format: 'pro2d',
    revision: 'rev-1',
    wearing: false,
    owned: overrides.source === 'generated' || overrides.source === 'uploaded' || overrides.source === 'local',
    actions: ['preview', 'apply'],
    ...overrides,
  };
}

function makePreview(slug: string, url: string, revision = 'rev-1', format: 'pro2d' | 'vrm' = 'pro2d'): SelectionView {
  return {
    model: {
      slug,
      name: slug,
      source: format === 'vrm' ? 'uploaded' : 'generated',
      format,
      revision,
      mappingRevision: 0,
      size: format === 'vrm' ? 120 : 0,
      actions: ['preview', 'apply'],
    },
    url,
    draft: false,
    asset: {
      format,
      revision,
      mappingRevision: 0,
      packaged: format === 'vrm',
      mapping: null,
    },
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

test('LookPreviewController preloads thumbnails sequentially (starters first), ingests cached ones, and releases slots', async () => {
  const sent: Record<string, unknown>[] = [];
  const prepared: string[] = [];
  const released: ThumbnailReleasePayload[] = [];
  const received: { slug: string; revision: string; data: string }[] = [];

  const ctrl = new LookPreviewController({
    sendToStage: (cmd) => sent.push(cmd),
    previewModel: async () => undefined,
    prepareThumbnail: async (slug) => {
      prepared.push(slug);
      return {
        cached: null,
        target: {
          slug,
          revision: 'rev-1',
          url: `app://stage/thumb/tok-${slug}/model.json`,
          format: 'pro2d',
          packaged: false,
          token: `tok-${slug}`,
        },
      };
    },
    releaseThumbnail: async (payload) => {
      released.push(payload);
    },
    onStateChange: () => undefined,
    onThumbnail: (slug, revision, data) => {
      received.push({ slug, revision, data });
    },
  });

  const models: LookModelItem[] = [
    makeModel({ slug: 'local-1', name: 'Local', source: 'local' }),
    makeModel({ slug: 'custom-1', name: 'Custom', source: 'generated' }),
    makeModel({ slug: 'ayaka', name: 'Ayaka', source: 'builtin', thumbnail: VALID_PORTRAIT }),
    makeModel({ slug: 'hina', name: 'Hina', source: 'starter' }),
    makeModel({ slug: 'u_deadbeef', name: 'Upload', source: 'uploaded', format: 'vrm' }),
  ];

  ctrl.syncModels(models, 'custom-1');
  // Cached portrait from snapshot is ingested immediately without waiting for stage readiness.
  assert.equal(ctrl.getThumbnail('ayaka', 'rev-1'), VALID_PORTRAIT);
  assert.equal(prepared.length, 0);

  // While the Look tab is still hidden, stage readiness must NOT fire offscreen captures inside display:none.
  ctrl.onStageReady(['vrm', 'pro2d']);
  await flushMicrotasks();
  assert.deepEqual(prepared, []);

  // Once the Look tab becomes visible, starters preload first ('hina'), then worn ('custom-1'), then uploaded ('u_deadbeef'), then local ('local-1').
  ctrl.syncPreview(null, 'half', true);
  await flushMicrotasks();
  assert.deepEqual(prepared, ['hina']);
  assert.equal(ctrl.isThumbnailPending('hina', 'rev-1'), true);
  assert.equal(sent.at(-1)?.type, 'thumbnail');
  assert.equal(sent.at(-1)?.requestId, 'tok-hina');

  ctrl.onStageEvent({ type: 'thumbnail', requestId: 'tok-hina', data: VALID_PORTRAIT_2 });
  await flushMicrotasks();
  assert.equal(ctrl.getThumbnail('hina', 'rev-1'), VALID_PORTRAIT_2);
  assert.equal(released[0]?.token, 'tok-hina');
  assert.equal(released[0]?.data, VALID_PORTRAIT_2);

  // Next in priority order is the currently worn generated model ('custom-1').
  assert.deepEqual(prepared, ['hina', 'custom-1']);
  ctrl.onStageEvent({ type: 'thumbnail', requestId: 'tok-custom-1', data: VALID_PORTRAIT });
  await flushMicrotasks();

  // Next is 'u_deadbeef', then 'local-1'.
  assert.deepEqual(prepared, ['hina', 'custom-1', 'u_deadbeef']);
  ctrl.onStageEvent({ type: 'thumbnail', requestId: 'tok-u_deadbeef', data: null });
  await flushMicrotasks();
  assert.deepEqual(prepared, ['hina', 'custom-1', 'u_deadbeef', 'local-1']);
  ctrl.onStageEvent({ type: 'thumbnail', requestId: 'tok-local-1', data: VALID_PORTRAIT });
  await flushMicrotasks();

  assert.equal(ctrl.getThumbnail('local-1', 'rev-1'), VALID_PORTRAIT);
  assert.equal(received.some((r) => r.slug === 'hina'), true);
  ctrl.dispose();
});

test('LookPreviewController yields thumbnails during live preview, handles rapid clicks, and recovers cleanly from errors and tab switches', async () => {
  const sent: Record<string, unknown>[] = [];
  const prepared: string[] = [];
  const previewResolvers = new Map<string, () => void>();

  const ctrl = new LookPreviewController({
    sendToStage: (cmd) => sent.push(cmd),
    previewModel: (slug) =>
      new Promise<void>((resolve) => {
        previewResolvers.set(slug, resolve);
      }),
    prepareThumbnail: async (slug) => {
      prepared.push(slug);
      return {
        cached: null,
        target: {
          slug,
          revision: 'rev-1',
          url: `app://stage/thumb/tok-${slug}/model.json`,
          format: 'pro2d',
          packaged: false,
          token: `tok-${slug}`,
        },
      };
    },
    releaseThumbnail: async () => undefined,
    onStateChange: () => undefined,
    onThumbnail: () => undefined,
  });

  const models = [
    makeModel({ slug: 'hina', name: 'Hina', source: 'starter' }),
    makeModel({ slug: 'rin', name: 'Rin', source: 'starter' }),
  ];
  ctrl.syncModels(models, 'hina');
  ctrl.syncPreview(null, 'half', true);

  // User clicks Hina, then immediately clicks Rin before Hina resolves.
  ctrl.requestSelect('hina');
  assert.deepEqual(ctrl.getState().status, { phase: 'selecting', slug: 'hina' });
  ctrl.requestSelect('rin');
  assert.deepEqual(ctrl.getState().status, { phase: 'selecting', slug: 'rin' });
  assert.equal(ctrl.getState().selectedSlug, 'rin');

  // Stage becomes ready while live selection is in flight: thumbnails MUST yield!
  ctrl.onStageReady(['vrm', 'pro2d']);
  await flushMicrotasks();
  assert.deepEqual(prepared, []);

  // Stale Hina preview arrives — must be ignored because Rin is the active selection.
  ctrl.syncPreview(makePreview('hina', 'app://stage/avatar/1/model.json'), 'half', true);
  previewResolvers.get('hina')?.();
  await flushMicrotasks();
  assert.equal(ctrl.getState().selectedSlug, 'rin');
  assert.deepEqual(ctrl.getState().status, { phase: 'selecting', slug: 'rin' });

  // Now Rin preview arrives -> loads on stage with a fresh loadId.
  const rinPreview = makePreview('rin', 'app://stage/avatar/2/model.json');
  ctrl.syncPreview(rinPreview, 'half', true);
  previewResolvers.get('rin')?.();
  await flushMicrotasks();

  const loadCmd = sent.find((c) => c.type === 'load');
  assert.ok(loadCmd);
  assert.equal(loadCmd.url, rinPreview.url);
  const loadId = loadCmd.loadId as number;

  // Stage reports progress, then error.
  ctrl.onStageEvent({ type: 'loading', loadId, fraction: 0.45 });
  assert.deepEqual(ctrl.getState().status, { phase: 'loading', slug: 'rin', loadId, fraction: 0.45 });
  ctrl.onStageEvent({ type: 'error', loadId, message: 'Network hiccup' });
  assert.deepEqual(ctrl.getState().status, { phase: 'error', slug: 'rin', message: 'Network hiccup' });

  // Retry allocates a fresh selection and ignores stale URL snapshots until the fresh URL arrives.
  ctrl.retry();
  assert.deepEqual(ctrl.getState().status, { phase: 'selecting', slug: 'rin' });
  ctrl.syncPreview(rinPreview, 'half', true); // stale URL from before retry
  assert.deepEqual(ctrl.getState().status, { phase: 'selecting', slug: 'rin' });

  const rinRetryPreview = makePreview('rin', 'app://stage/avatar/3/model.json');
  ctrl.syncPreview(rinRetryPreview, 'half', true);
  previewResolvers.get('rin')?.();
  await flushMicrotasks();

  const retryLoad = sent.filter((c) => c.type === 'load').at(-1);
  assert.ok(retryLoad);
  assert.equal(retryLoad.url, rinRetryPreview.url);
  const retryLoadId = retryLoad.loadId as number;
  assert.ok(retryLoadId > loadId);

  // Stage loads cleanly -> requests live portrait & resumes thumbnail preloading!
  // (The brief prepare kicked off on 'error' yielded & released when retry() started,
  // so no thumbnail command went to stage until Rin finished loading.)
  assert.equal(sent.filter((c) => c.type === 'thumbnail').length, 0);
  ctrl.onStageEvent({ type: 'loaded', loadId: retryLoadId, renderer: 'pro2d' });
  await flushMicrotasks();
  assert.equal(ctrl.getState().status.phase, 'ready');
  assert.ok(sent.some((c) => c.type === 'portrait' && c.loadId === retryLoadId));
  const thumbCommands = sent.filter((c) => c.type === 'thumbnail');
  assert.equal(thumbCommands.length, 1);
  assert.equal(thumbCommands[0]?.requestId, 'tok-hina');

  // Switching away from Look tab and back preserves the ready preview without losing state.
  const loadCountBeforeHide = sent.filter((c) => c.type === 'load').length;
  ctrl.syncPreview(rinRetryPreview, 'half', false);
  assert.deepEqual(sent.at(-1), { type: 'active', active: false });
  ctrl.syncPreview(rinRetryPreview, 'half', true);
  assert.equal(sent.filter((c) => c.type === 'load').length, loadCountBeforeHide);
  assert.deepEqual(sent.at(-1), { type: 'active', active: true });
  assert.equal(ctrl.getState().status.phase, 'ready');

  ctrl.dispose();
});

test('LookPreviewController advances thumbnail queue cleanly when a thumbnail job times out', async () => {
  const timers: (() => void)[] = [];
  const prepared: string[] = [];
  const released: ThumbnailReleasePayload[] = [];

  const ctrl = new LookPreviewController({
    sendToStage: () => undefined,
    previewModel: async () => undefined,
    prepareThumbnail: async (slug) => {
      prepared.push(slug);
      return {
        cached: null,
        target: {
          slug,
          revision: 'rev-1',
          url: `app://stage/thumb/tok-${slug}/model.json`,
          format: 'pro2d',
          packaged: false,
          token: `tok-${slug}`,
        },
      };
    },
    releaseThumbnail: async (payload) => {
      released.push(payload);
    },
    onStateChange: () => undefined,
    onThumbnail: () => undefined,
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimer: () => undefined,
  });

  ctrl.syncPreview(null, 'half', true);
  ctrl.syncModels([
    makeModel({ slug: 'hina', name: 'Hina', source: 'starter' }),
    makeModel({ slug: 'rin', name: 'Rin', source: 'starter' }),
  ], 'hina');
  ctrl.onStageReady(['pro2d']);
  await flushMicrotasks();
  assert.deepEqual(prepared, ['hina']);
  assert.equal(timers.length, 1);

  // Simulate timeout on Hina -> releases tok-hina and moves immediately to Rin.
  timers[0]!();
  await flushMicrotasks();
  assert.equal(released[0]?.token, 'tok-hina');
  assert.equal(released[0]?.data, null);
  assert.deepEqual(prepared, ['hina', 'rin']);
  ctrl.dispose();
});

test('LookPreviewController defers live preview portrait duplication and retries failed thumbnails on re-entry up to the session cap', async () => {
  const sent: Record<string, unknown>[] = [];
  const prepared: string[] = [];

  const ctrl = new LookPreviewController({
    sendToStage: (cmd) => sent.push(cmd),
    previewModel: async () => undefined,
    prepareThumbnail: async (slug) => {
      prepared.push(slug);
      return {
        cached: null,
        target: {
          slug,
          revision: 'rev-1',
          url: `app://stage/thumb/tok-${slug}-${prepared.length}/model.json`,
          format: 'pro2d',
          packaged: false,
          token: `tok-${slug}-${prepared.length}`,
        },
      };
    },
    releaseThumbnail: async () => undefined,
    onStateChange: () => undefined,
    onThumbnail: () => undefined,
  });

  const ayakaPreview = makePreview('ayaka', 'app://stage/avatar/1/model.json');
  ctrl.onStageReady(['pro2d']);
  ctrl.syncPreview(ayakaPreview, 'half', true);
  ctrl.syncModels([
    makeModel({ slug: 'ayaka', name: 'Ayaka', source: 'builtin' }),
    makeModel({ slug: 'hina', name: 'Hina', source: 'starter' }),
  ], 'ayaka');
  await flushMicrotasks();

  // Ayaka is loading on the live stage -> no background thumbnail prepared yet.
  assert.deepEqual(prepared, []);
  const loadCmd = sent.find((c) => c.type === 'load');
  assert.ok(loadCmd);
  const loadId = loadCmd.loadId as number;

  // Ayaka finishes loading -> asks for live portrait and starts thumbnailing Hina (NOT duplicating Ayaka!).
  ctrl.onStageEvent({ type: 'loaded', loadId, renderer: 'pro2d' });
  await flushMicrotasks();
  assert.ok(sent.some((c) => c.type === 'portrait' && c.loadId === loadId));
  assert.deepEqual(prepared, ['hina']);

  // Live portrait arrives for Ayaka, while Hina thumbnail fails (null) on first attempt.
  ctrl.onStageEvent({ type: 'portrait', loadId, data: VALID_PORTRAIT });
  const tok1 = sent.filter((c) => c.type === 'thumbnail').at(-1)?.requestId as string;
  ctrl.onStageEvent({ type: 'thumbnail', requestId: tok1, data: null });
  await flushMicrotasks();
  assert.equal(ctrl.getThumbnail('ayaka', 'rev-1'), VALID_PORTRAIT);
  assert.equal(ctrl.getThumbnail('hina', 'rev-1'), null);

  // Leaving and returning to Look tab resumes & retries Hina cleanly even with sameLoaded preview!
  ctrl.syncPreview(ayakaPreview, 'half', false);
  ctrl.syncPreview(ayakaPreview, 'half', true);
  await flushMicrotasks();
  assert.deepEqual(prepared, ['hina', 'hina']);
  const tok2 = sent.filter((c) => c.type === 'thumbnail').at(-1)?.requestId as string;
  ctrl.onStageEvent({ type: 'thumbnail', requestId: tok2, data: null });
  await flushMicrotasks();

  // Attempt 3 also fails -> hits session cap (3), so re-entering a 4th time stops looping until explicit Refresh.
  ctrl.syncPreview(ayakaPreview, 'half', false);
  ctrl.syncPreview(ayakaPreview, 'half', true);
  await flushMicrotasks();
  assert.deepEqual(prepared, ['hina', 'hina', 'hina']);
  const tok3 = sent.filter((c) => c.type === 'thumbnail').at(-1)?.requestId as string;
  ctrl.onStageEvent({ type: 'thumbnail', requestId: tok3, data: null });
  await flushMicrotasks();

  ctrl.syncPreview(ayakaPreview, 'half', false);
  ctrl.syncPreview(ayakaPreview, 'half', true);
  await flushMicrotasks();
  assert.deepEqual(prepared, ['hina', 'hina', 'hina']);

  // Explicit Refresh clears failure counts and retries cleanly.
  ctrl.retryMissingThumbnails();
  await flushMicrotasks();
  assert.deepEqual(prepared, ['hina', 'hina', 'hina', 'hina']);
  const tok4 = sent.filter((c) => c.type === 'thumbnail').at(-1)?.requestId as string;
  ctrl.onStageEvent({ type: 'thumbnail', requestId: tok4, data: VALID_PORTRAIT_2 });
  assert.equal(ctrl.getThumbnail('hina', 'rev-1'), VALID_PORTRAIT_2);

  ctrl.dispose();
});
