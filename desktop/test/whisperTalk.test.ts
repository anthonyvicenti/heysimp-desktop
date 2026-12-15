import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { WhisperTalk } from '../src/main/whisperTalk';

const sound = (ms = 220) => Float32Array.from({ length: 16 * ms },
  (_, i) => (0.08 + 0.04 * Math.sin(i / 240)) * Math.sin(i * Math.PI / 32));
const pause = () => new Float32Array(16 * 480);
function deferred() {
  let answer!: (words: string) => void;
  const response = new Promise<string>(done => { answer = done; });
  return { response, answer };
}
function fixture(transcribe: (samples: Float32Array, signal?: AbortSignal) => Promise<string>) {
  let ready = true;
  const notices: string[] = [];
  const heard: [string, boolean][] = [];
  const listener = (text: string, final: boolean) => { heard.push([text, final]); };
  const speech = {
    get ready() { return ready; },
    async prepare(progress?: (fraction: number) => void) { ready = true; progress?.(1); },
    transcribe,
  };
  const talk = new WhisperTalk(speech, text => notices.push(text));
  talk.setListener(listener);
  function line() { talk.hear(sound()); talk.hear(pause()); }
  return { talk, notices, heard, listener, line, unload() { ready = false; } };
}

test('live calls get a barge-in preview, then its final wording even if the listener is reattached', async () => {
  const entries = ['please stop', 'please stop', 'please stop for a moment'];
  const { talk, heard, listener } = fixture(async () => entries.shift()!);
  talk.hear(sound(600));
  await settle();
  assert.deepEqual(heard, [['please stop', false]]);
  talk.setListener(listener);
  talk.hear(sound(1200));
  await settle();
  talk.hear(pause());
  await settle();
  assert.deepEqual(heard, [['please stop', false], ['please stop for a moment', true]]);
});

test('no speech for a disconnected listener or unloaded model, stationary noise, tiny clicks or non-speech labels', async () => {
  const responses = ['[BLANK_AUDIO]', '(music)', '♪', 'hello hello hello hello hello hello'];
  let calls = 0;
  const { talk, heard, listener, line, unload } = fixture(async () => responses[calls++]!);
  unload();
  line();
  assert.equal(talk.ready, false);
  const progress: number[] = [];
  await talk.prepare(n => progress.push(n));
  assert.deepEqual(progress, [1]);
  talk.setListener(null);
  line();
  talk.setListener(listener);
  for (const noise of [new Float32Array(16000).fill(0.5), sound(50),
    Float32Array.from({ length: 16000 }, (_, i) => i % 2 ? 0.15 : -0.15),
    Float32Array.from({ length: 16000 }, (_, i) => 0.05 * Math.sin(i * Math.PI / 40))]) {
    talk.hear(noise);
    talk.hear(pause());
  }
  assert.equal(calls, 0);
  for (const _ of responses) { line(); await settle(); }
  assert.equal(calls, responses.length);
  assert.deepEqual(heard, []);
});

test('mute, restart, listener replacement and close invalidate late transcripts and pending audio', async () => {
  for (const change of ['mute', 'restart', 'replace', 'close']) {
    const job = deferred();
    let signal: AbortSignal | undefined;
    let calls = 0;
    const { talk, line, heard, notices } = fixture(async (_, current) => {
      signal = current;
      calls++;
      return job.response;
    });
    line();
    line();
    if (change === 'mute') talk.setListener(null);
    if (change === 'restart') talk.restart();
    if (change === 'replace') talk.setListener(() => assert.fail('Late result leaked to a different listener'));
    if (change === 'close') talk.close();
    assert.equal(signal?.aborted, true);
    job.answer('obsolete');
    await settle();
    assert.equal(calls, 1);
    assert.deepEqual(heard, []);
    assert.deepEqual(notices, []);
  }
});

test('a final waiting for its preview supersedes it, and pending audio never grows beyond one line', async () => {
  const job = deferred();
  let calls = 0;
  const { talk, heard, line } = fixture(async () => ++calls === 1 ? job.response : 'last line');
  talk.hear(sound(620));
  talk.hear(pause());
  for (let n = 0; n < 20; n++) line();
  assert.equal(calls, 1);
  job.answer('stale preview');
  await settle();
  assert.equal(calls, 2);
  assert.deepEqual(heard, [['last line', true]]);
});

test('a blank final clears a guess and a failed recognizer reports once until recovery', async () => {
  const words = ['please wait', '[music]', null, null, 'now it works', null];
  const { talk, heard, notices, line } = fixture(async () => {
    const text = words.shift();
    if (!text) throw Error('private failure detail');
    return text;
  });
  talk.hear(sound(620));
  await settle();
  talk.hear(pause());
  await settle();
  assert.deepEqual(heard, [['please wait', false], ['', true]]);
  for (let n = 0; n < 4; n++) { line(); await settle(); }
  assert.equal(notices.length, 2);
  assert.doesNotMatch(notices.join(' '), /private failure/);
  assert.deepEqual(heard.at(-1), ['now it works', true]);
});
