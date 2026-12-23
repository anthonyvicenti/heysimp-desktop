import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import type { OverlayEvent } from '../src/lib/ipc';
import type { ToStage } from '../src/renderer/stageLink';

// Run the same renderer bundle as Electron with a fake bridge and stage.
test('Skydive isolates replies in both directions and keeps the avatar audio player', () => {
  const commands: Record<string, unknown>[] = [];
  const stage = {
    postMessage(message: ToStage) {
      if ('command' in message) commands.push(message.command);
    },
  };
  const stub = {
    addEventListener() {}, setAttribute() {}, style: { setProperty() {} }, classList: { toggle() {} },
  };
  let compact = false;
  const body = { classList: { toggle(name: string, active: boolean) { if (name === 'skydive') compact = active; } } };
  const caption = { ...stub, textContent: '' };
  const chat = { ...stub, title: '' };
  const elements: Record<string, unknown> = { stage: { ...stub, contentWindow: stage }, 'caption-text': caption, 'dock-type': chat };
  let send!: (event: OverlayEvent) => void;
  let fromFrame!: (event: unknown) => void;
  const timers = { setTimeout() { return 1; }, clearTimeout() {} };
  runInNewContext(readFileSync(path.join(__dirname, '../renderer/overlay.js'), 'utf8'), {
    ...timers,
    document: { body, documentElement: stub, getElementById: (id: string) => elements[id] ?? stub },
    MutationObserver: class { observe() {} },
    window: {
      ...timers,
      innerHeight: 160,
      desk: { ready() {}, playback() {}, onEvent(handler: typeof send) { send = handler; } },
      addEventListener(name: string, fn: typeof fromFrame) { if (name === 'message') fromFrame = fn; },
    },
  });
  const report = (event: unknown) => fromFrame({
    source: stage, origin: 'app://stage', data: { from: 'stage', event: JSON.stringify(event) },
  });
  const say = (id: string, append = false) => send({ type: 'said', id, text: id, emotion: 'happy', audio: 'clip', append });
  const status = (shortcut: string) => send({ type: 'status', shortcut, signedIn: true, voice: true, watchesHover: true, frame: 'full' });
  report({ type: 'ready' });
  status('Ctrl+Shift+Space');
  assert.equal(chat.title, 'Chat (Ctrl+Shift+Space)');
  say('normal');
  say('normal-queued', true);
  assert.equal(caption.textContent, 'normal');
  status('');
  send({ type: 'skydive', active: true });
  assert.equal(compact, true);
  assert.equal(chat.title, 'Chat');
  assert.equal(caption.textContent, '');
  report({ type: 'playback', id: 'normal', status: 'ended' });
  say('delayed-normal');
  send({ type: 'play', id: 'call', audio: 'call' });
  say('skydive-1');
  report({ type: 'playback', id: 'skydive-1', status: 'started', duration: 1 });
  assert.equal(commands.findLast(c => c.type === 'state')?.state, 'speaking');
  assert.equal(caption.textContent, '');
  say('skydive-2', true);
  send({ type: 'skydive', active: true });
  report({ type: 'playback', id: 'skydive-1', status: 'ended' });
  say('skydive-queued', true);
  send({ type: 'skydive', active: false });
  assert.equal(compact, false);
  assert.equal(commands.findLast(c => c.type === 'state')?.state, 'idle');
  report({ type: 'playback', id: 'skydive-2', status: 'ended' });
  say('skydive-late');
  assert.equal(caption.textContent, '');
  say('restored');
  assert.equal(caption.textContent, 'restored');
  assert.equal(commands.filter(c => c.type === 'stop').length, 2);
  assert.deepEqual(commands.filter(c => c.type === 'play').map(c => c.id), ['normal', 'skydive-1', 'skydive-2', 'restored']);
});
