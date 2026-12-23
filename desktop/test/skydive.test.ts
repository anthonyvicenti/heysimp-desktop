import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Rect } from '../src/lib/geometry';
import { SettingsStore } from '../src/main/settingsStore';
import { SkydiveCompanion, skydiveBounds } from '../src/main/skydive';
import type { SkydiveSample } from '../src/main/skydiveProbe';

const bar = { x: 500, y: 12, width: 400, height: 55 };

test('the mini fits beside a bar or above/below wide bars, even on a left-hand display', () => {
  const main = { x: 0, y: 0, width: 1200, height: 900 };
  assert.deepEqual(skydiveBounds(bar, main), { x: 908, y: 0, width: 152, height: 160 });
  assert.deepEqual(skydiveBounds({ ...bar, x: 750, y: 800 }, main), { x: 590, y: 740, width: 152, height: 160 });
  const left = { ...main, x: -1200, y: -100 };
  assert.deepEqual(skydiveBounds({ ...bar, x: -1200, width: 1200 }, left),
    { x: -676, y: 75, width: 152, height: 160 });
  assert.equal(skydiveBounds({ ...bar, x: -1200, width: 1200, y: 700 }, left).y, 532);
});

function rig(synthesize = async (_line: string, _signal: AbortSignal) => 'wav') {
  let now = 0;
  let visible = true;
  let stopped = 0;
  const watchers: { read: boolean; sample(s: SkydiveSample | null): void; fail(): void; closed: boolean }[] = [];
  const positions: (Rect | null)[] = [];
  const lines: string[] = [];
  const clips: string[] = [];
  const mode = new SkydiveCompanion({
    watch(read, sample, fail) {
      const watcher = { read, sample, fail, closed: false };
      watchers.push(watcher);
      return () => { watcher.closed = true; };
    },
    now: () => now,
    dock: rect => positions.push(rect),
    visible: () => visible,
    synthesize: (text, signal) => {
      lines.push(text);
      return synthesize(text, signal);
    },
    play: (id, audio) => clips.push(id + '/' + audio),
    stop: () => { stopped++; },
    changed() {},
  });
  return {
    mode, watchers, positions, lines, clips, stopped: () => stopped,
    hide() { visible = false; mode.cancel(); },
    observe(reply?: string, elapsed = 0, id = '1:2') {
      now += elapsed;
      watchers.at(-1)!.sample({ id, bounds: bar, reply });
    },
  };
}

test('off by default, follows while silent, stops on disable and rejects stale helper output', () => {
  const r = rig();
  r.mode.configure(false, true);
  assert.equal(r.watchers.length, 0);
  r.mode.configure(true, false);
  const first = r.watchers[0]!;
  assert.equal(first.read, false);
  r.observe('text');
  first.sample({ id: '1:2', bounds: { ...bar, x: 250 } });
  r.observe('text', 1800);
  assert.equal(r.positions[1]?.x, 250);
  assert.equal(r.mode.active, true);
  r.mode.readCopied(() => assert.fail('no clipboard access without permission'));
  r.mode.configure(true, true);
  assert.equal(first.closed, true);
  first.sample(null);
  first.fail();
  assert.equal(r.mode.active, true);
  assert.equal(r.watchers[1]!.read, true);
  r.mode.configure(false, false);
  r.observe('late', 1800);
  assert.equal(r.mode.active, false);
  assert.equal(r.positions.at(-1), null);
  assert.deepEqual(r.lines, []);
  assert.ok(r.watchers.every(w => w.closed));
});

test('only stable replies reach TTS once per window and no speech text goes into status', async () => {
  const r = rig();
  r.mode.configure(true, true);
  r.observe('Hello');
  r.observe('Hello', 750);
  r.observe('Hello   there', 400);
  r.observe('Hello there', 950);
  assert.deepEqual(r.lines, []);
  r.observe('Hello there', 100);
  await Promise.resolve();
  assert.deepEqual(r.clips, ['skydive-1/wav']);
  assert.ok(!r.mode.status.includes('Hello'));
  r.mode.playback('skydive-1', 'started');
  assert.match(r.mode.status, /Speaking/);
  r.mode.playback('skydive-1', 'ended');
  r.observe();
  r.observe('Hello there', 2000);
  r.observe('Hello there', 1500);
  assert.deepEqual(r.lines, ['Hello there']);
  r.observe('Hello there', 1, '2:1');
  r.observe('Hello there', 1500, '2:1');
  await Promise.resolve();
  assert.equal(r.clips.length, 2);
  r.watchers[0]!.sample(null);
  assert.equal(r.stopped(), 1);
  assert.equal(r.mode.active, false);
  assert.match(r.mode.status, /Waiting for Skydive/);
  r.mode.close();
});

test('closing, hiding, muting, or losing the helper aborts synthesis even with a late provider', async () => {
  for (const action of ['close', 'hide', 'mute', 'error']) {
    let signal: AbortSignal | undefined;
    let finish!: (audio: string) => void;
    const r = rig((_text, active) => {
      signal = active;
      return new Promise<string>(resolve => { finish = resolve; });
    });
    r.mode.configure(true, true);
    r.observe('Testing');
    r.observe('Testing', 1200);
    assert.equal(signal?.aborted, false);
    if (action === 'hide') {
      r.hide();
      r.observe('Another', 1500);
      r.observe('Another', 1500);
    } else if (action === 'mute') r.mode.configure(true, false);
    else if (action === 'close') r.watchers[0]!.sample(null);
    else {
      r.watchers[0]!.fail();
      assert.match(r.mode.status, /Retrying/);
      assert.equal(r.mode.active, false);
    }
    assert.equal(signal?.aborted, true);
    finish('late');
    await Promise.resolve();
    assert.deepEqual(r.lines, ['Testing']);
    assert.deepEqual(r.clips, []);
    r.mode.close();
  }
});

test('manual read works without detected UI, limits speech and sanitizes provider errors', async () => {
  const r = rig();
  r.mode.configure(true, true);
  r.mode.readCopied(() => ' HeySimp says: Hello  \nthere ');
  await Promise.resolve();
  assert.deepEqual(r.lines, ['Hello there']);
  assert.deepEqual(r.clips, ['copied-1/wav']);
  r.mode.readCopied(() => 'x'.repeat(10000));
  assert.equal(r.lines[1]?.length, 600);
  assert.equal(r.stopped(), 1);
  r.mode.close();

  const failed = rig(async text => { throw new Error(text); });
  failed.mode.configure(true, true);
  failed.mode.readCopied(() => 'personal details');
  await Promise.resolve();
  assert.match(failed.mode.status, /Could not speak/);
  assert.ok(!failed.mode.status.includes('personal details'));
  failed.mode.close();
});

test('a copied reply takes priority without resetting the automatic deduplication', async () => {
  const r = rig();
  r.mode.configure(true, true);
  r.observe('First');
  r.observe('First', 1200);
  await Promise.resolve();
  r.mode.playback('skydive-1', 'ended');
  r.mode.readCopied(() => 'Second');
  await Promise.resolve();
  r.observe('First', 1500);
  r.observe('First', 1500);
  assert.equal(r.stopped(), 0);
  r.mode.playback('skydive-2', 'ended');
  r.observe('First', 1500);
  r.observe('First', 1500);
  r.observe('Third');
  r.observe('Third', 1500);
  assert.deepEqual(r.lines, ['First', 'Second', 'Third']);
  r.mode.close();
});

test('Skydive preference persistence requires explicit booleans for both permissions', () => {
  const folder = mkdtempSync(join(tmpdir(), 'skydive-test-'));
  try {
    const store = new SettingsStore(() => folder);
    assert.equal(store.load().skydive, undefined);
    writeFileSync(store.file(), JSON.stringify({ skydive: { enabled: 'true', speak: true } }));
    assert.equal(store.load().skydive, undefined);
    writeFileSync(store.file(), JSON.stringify({ skydive: { enabled: true, speak: 'yes' } }));
    assert.deepEqual(store.load().skydive, { enabled: true, speak: false });
    store.data.skydive = { enabled: true, speak: true };
    store.save();
    assert.deepEqual(store.load().skydive, { enabled: true, speak: true });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
