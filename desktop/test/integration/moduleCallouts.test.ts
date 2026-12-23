import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

import type { ModuleOverlayView } from '../../src/lib/ipc.ts';
import { parseEmotionPrefix } from '../../src/main/focusMode.ts';
import { LocalCompanion } from '../../src/main/localCompanion.ts';
import { ModuleCallouts } from '../../src/main/moduleCallouts.ts';

const board = (revision: number, caption: string, health: string): ModuleOverlayView => ({
  runId: 'run-1', revision, title: 'Table', source: 'screen', status: 'running', mode: 'active', muted: false,
  caption, notes: [], facts: { health }, rows: {}, canNext: false, canAsk: false, canCorrect: false,
});

/** Callouts wired to Local Mode as in main.ts, with a voice that waits until it is let go. */
function setup(t: TestContext) {
  const folder = mkdtempSync(path.join(tmpdir(), 'heysimp-callouts-'));
  const waiting: (() => void)[] = [];
  const asked: string[] = [];
  const heard: string[] = [];
  let held = false;
  const companion = new LocalCompanion({
    folder,
    replyStream: async () => 'Hi!',
    speak: (sentence) => {
      asked.push(sentence);
      return new Promise((resolve) => waiting.push(() => resolve('c291bmQ=')));
    },
    onSaid: (line) => heard.push(line.text),
    onSaidChunk: (chunk) => heard.push(chunk.text),
  });
  const lines: Promise<boolean>[] = [];
  const callouts = new ModuleCallouts({
    held: () => held,
    parse: parseEmotionPrefix,
    speak: (callout) => lines.push(companion.speakFocusReply(callout.text, callout.emotion, { aloud: true, skipIfSpeaking: true })),
  });
  t.after(() => {
    companion.close();
    rmSync(folder, { recursive: true, force: true });
  });
  return {
    companion, callouts, asked, heard,
    hold: (on: boolean) => { held = on; },
    finishVoice: async () => {
      for (const release of waiting.splice(0)) release();
      await Promise.all(lines);
    },
  };
}

test('a board line is spoken once, however often the module sends the same board', async (t) => {
  const { callouts, asked, heard, finishVoice } = setup(t);
  callouts.changed(board(1, 'One health!', '1'));
  callouts.changed(board(2, 'One health!', '1'));
  await finishVoice();
  callouts.changed(board(3, ' One health! ', '1'));
  await finishVoice();
  assert.deepEqual(asked, ['One health!']);
  assert.deepEqual(heard, ['One health!']);
});

test('a board line is not read out over an answer, and can be spoken again in a new run', async (t) => {
  const { callouts, asked, hold, finishVoice } = setup(t);
  hold(true);
  callouts.changed(board(1, 'One health!', '1'));
  hold(false);
  callouts.answered(board(1, 'One health!', '1'), 'You are on one health.');
  callouts.changed(board(2, 'One health!', '1'));
  assert.deepEqual(asked, []);
  callouts.changed(null);
  callouts.changed({ ...board(1, 'One health!', '1'), runId: 'run-2' });
  await finishVoice();
  assert.deepEqual(asked, ['One health!']);
});

test('hush stops a board line that is still being prepared', async (t) => {
  const { companion, callouts, heard, finishVoice } = setup(t);
  callouts.changed(board(1, 'One health!', '1'));
  companion.hush();
  await finishVoice();
  assert.deepEqual(heard, []);
});

const later = 'Stale gameplay speech is fixed with the gameplay work of a later release';

test('a board line is dropped when the board changes before the voice is ready', { todo: later }, async (t) => {
  const { callouts, asked, heard, finishVoice } = setup(t);
  callouts.changed(board(1, 'One health!', '1'));
  assert.deepEqual(asked, ['One health!']);
  callouts.changed(board(2, '', '2'));
  await finishVoice();
  assert.deepEqual(heard, []);
});

test('a board line is dropped when the module ends before the voice is ready', { todo: later }, async (t) => {
  const { callouts, asked, heard, finishVoice } = setup(t);
  callouts.changed(board(1, 'One health!', '1'));
  assert.deepEqual(asked, ['One health!']);
  callouts.changed(null);
  await finishVoice();
  assert.deepEqual(heard, []);
});
