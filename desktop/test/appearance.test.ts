import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { characterHeight, overlayBounds, SIZES } from '../src/lib/appearance';
import { SettingsStore } from '../src/main/settingsStore';

const display = { x: 0, y: 0, width: 1920, height: 1040 };
const left = { x: -1280, y: -80, width: 1280, height: 720 };

test('the original size and full body are the defaults, and each saved choice is checked separately', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'heysimp-appearance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new SettingsStore(() => dir);
  assert.deepEqual(store.load().appearance, { size: 100, frame: 'full' });
  store.data.appearance = { size: 75, frame: 'face' };
  store.save();
  assert.deepEqual(new SettingsStore(() => dir).load().appearance, { size: 75, frame: 'face' });
  writeFileSync(store.file(), JSON.stringify({ appearance: { size: -20, frame: 'half' }, voice: false }));
  assert.deepEqual(store.load().appearance, { size: 100, frame: 'half' });
  assert.equal(store.data.voice, false);
  writeFileSync(store.file(), JSON.stringify({ appearance: { size: 125, frame: 'unknown' } }));
  assert.deepEqual(store.load().appearance, { size: 125, frame: 'full' });
});

test('resizing keeps the character planted and leaves room for history even at half size', () => {
  const original = overlayBounds(100, [display], { x: 650, y: 400 });
  assert.deepEqual(original, { x: 650, y: 400, width: 380, height: 640 });
  for (const size of SIZES) {
    const next = overlayBounds(size, [display], original);
    assert.equal(next.y + next.height, 1040);
    assert.ok(Math.abs(next.x + next.width / 2 - 840) <= 0.5);
    assert.equal(characterHeight(next.height), 400 * size / 100);
    assert.equal(next.height - characterHeight(next.height), 240);
    assert.deepEqual(overlayBounds(size, [display], { x: next.x, y: next.y }), next);
  }
});

test('a large character fits the destination monitor and regains the preferred size on a taller one', () => {
  const areas = [display, left];
  const small = overlayBounds(150, areas, { x: -600, y: -80, width: 380, height: 640 });
  assert.equal(small.height, 720);
  assert.equal(small.y, left.y);
  assert.ok(small.x >= left.x && small.x + small.width <= 0);
  const moved = overlayBounds(150, areas, { ...small, x: 900, y: 300 });
  assert.equal(moved.height, 840);
  assert.equal(moved.y + moved.height, 1020);
  assert.deepEqual(overlayBounds(150, [display], small), overlayBounds(150, [display]));
});

test('small work areas leave the controls on screen, including the first launch', () => {
  const tiny = { x: 10, y: 20, width: 340, height: 410 };
  assert.deepEqual(overlayBounds(150, [tiny]), tiny);
  assert.equal(characterHeight(tiny.height), 200);
});
