import assert from 'node:assert/strict';
import { test } from 'node:test';

import { newCall } from '../../shared/index.ts';
import { activeCaption, clipFace } from '../../src/main/talk';
import { OverlayCaption } from '../../src/renderer/overlayCaption';
import { OverlayCues } from '../../src/renderer/overlayCues';

function bubble() {
  let text = '';
  const captions = new OverlayCaption((next) => { text = next; });
  return { captions, shown: () => text };
}

test('listening updates cannot replay the previous reply or duplicate the microphone transcript', () => {
  const { captions, shown } = bubble();
  const call = newCall('test');
  call.phase = 'speaking';
  call.queue = {
    waiting: [],
    current: {
      id: 'line', mode: 'voice', since: 0, startedAt: 10, durationMs: 1000,
      sentence: { turn: 1, seq: 1, text: 'All done', emotion: 'happy', audio: 'audio', mime: 'audio/mpeg' },
    },
  };
  captions.show('live', activeCaption(call));
  assert.equal(shown(), 'All done');
  call.phase = 'listening';
  call.queue = { waiting: [], current: null };
  call.lastSaid = { id: 'line', text: 'All done', endedAt: 1010 };
  for (const guess of ['', 'Hello', '']) {
    call.heard = { finished: [], guess };
    captions.show('live', activeCaption(call));
    assert.equal(shown(), '');
  }
  captions.show('live', 'Interrupted');
  captions.show('live', activeCaption(null));
  assert.equal(shown(), '');
});

test('normal playback retires the caption immediately, failed or missing playback still expires', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { captions, shown } = bubble();
  captions.show('voice', 'Long reply');
  captions.playing(15);
  t.mock.timers.tick(14_000);
  assert.equal(shown(), 'Long reply');
  captions.finished(false);
  assert.equal(shown(), '');
  captions.show('voice', 'Audio failed');
  captions.finished(true);
  assert.equal(shown(), 'Audio failed');
  t.mock.timers.tick(5000);
  assert.equal(shown(), '');
  captions.show('voice', 'Frame went away');
  t.mock.timers.tick(10_000);
  assert.equal(shown(), '');
});

test('old timers, listening snapshots and late playback cannot dismiss or prolong another reply', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { captions, shown } = bubble();
  captions.show('text', 'First');
  t.mock.timers.tick(4000);
  captions.show('text', 'Second');
  captions.show('live', '');
  captions.clear('writing');
  captions.finished(false);
  t.mock.timers.tick(4000);
  assert.equal(shown(), 'Second');
  captions.show('live', '');
  t.mock.timers.tick(1000);
  assert.equal(shown(), '');
  captions.show('writing', 'Cancelled');
  captions.clear('writing');
  assert.equal(shown(), '');
});

test('typed expressions wait for speech, replay repeated gestures and disappear on interruption', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const changes: Record<string, unknown>[] = [];
  const face = new OverlayCues((word) => changes.push(word), () => assert.fail('voiced'));
  const typed = {
    audio: 'clip', id: 't', text: 'You found it. Took you long enough.', emotion: 'playful',
    expressions: [{ id: 'wink', at: 0.4 }, { id: 'wink', at: 0.8 }],
  };
  face.expect(typed);
  t.mock.timers.tick(2000);
  face.playback('old', 'started', 3);
  assert.equal(changes.length, 0);
  face.playback('t', 'started', 3);
  assert.deepEqual([...changes], [{ type: 'emotion', emotion: 'playful' }]);
  t.mock.timers.tick(1050);
  assert.equal(changes.at(-1)?.key, 't:0');
  t.mock.timers.tick(1200);
  assert.equal(changes.at(-1)?.key, 't:1');
  face.expect({ ...typed, id: 'other' });
  face.playback('other', 'started', 2);
  face.clear();
  t.mock.timers.tick(4000);
  assert.equal(changes.filter((c) => c.id === 'wink').length, 2);
  assert.equal(face.active, false);
});

test('silent and failed replies show a later wink with its sentence, never on the opening word', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const audio of ['audio', '']) {
    const commands: Record<string, unknown>[] = [];
    let caption = '';
    const face = new OverlayCues((word) => commands.push(word), (words) => { caption = words; });
    const text = 'You found it. Took you long enough.';
    face.expect({ audio, id: 'test', text, emotion: 'playful', expressions: [{ at: 14 / text.length, id: 'wink' }] });
    if (audio) face.playback('test', 'failed', 0);
    assert.equal(caption, text);
    assert.equal(commands.length, 1);
    assert.equal(commands[0]?.emotion, 'playful');
    t.mock.timers.tick(1400);
    assert.equal(commands.at(-1)?.id, 'wink');
    t.mock.timers.tick(3500);
    assert.equal(caption, '');
    assert.equal(face.active, false);
  }
});

test('call gestures use the playing sentence and deduplicate repeated text fallback snapshots', () => {
  const commands: Record<string, unknown>[] = [];
  const face = new OverlayCues((word) => commands.push(word), () => assert.fail());
  const call = newCall('call');
  call.queue = { waiting: [], current: {
    id: 'call:1:2', mode: 'voice', startedAt: null, since: 0, durationMs: 0,
    sentence: { turn: 1, seq: 2, emotion: 'playful', expression: 'wink', audio: 'audio', mime: '', text: 'Hi!' },
  } };
  const clip = clipFace(call)!;
  face.expect(clip);
  assert.equal(commands.length, 0);
  face.playback(clip.id, 'started', 2);
  assert.equal(commands.at(-1)?.key, clip.id);
  const next = { ...clip, id: 'call:1:3' };
  face.words(next);
  face.words(next);
  assert.deepEqual(commands.filter((c) => c.id === 'wink').map((c) => c.key), [clip.id, next.id]);
});
