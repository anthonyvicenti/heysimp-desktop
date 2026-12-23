/** Plays recordings into the app's microphone and follows them to her spoken reply. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { wordErrorRate } from '../bench/score';
import { LocalSpeech } from '../src/main/localSpeech';
import { parseWavMono } from '../src/main/pocketTts';
import { lengthOf, keepSpeech, noLight, noSpeech, pause, ScriptedModel, speechProfile, type TestApp, until, withApp } from './harness';

const CAPITAL = 'What is the capital of Australia?';
const COLOUR = 'Wait, what is your favorite color?';
const LONG = 'Once there was a small boat on a wide blue ocean. It sailed past islands full of tall green trees. '
  + 'Every night the captain counted the stars above the mast. In the morning she wrote their names in a book. '
  + 'One day a whale came up beside the boat and sang to her. She sang back until the sun went down again.';

function reply(text: string): string {
  if (/capital/i.test(text)) return 'The capital of Australia is Canberra. It is a quiet city with a big lake.';
  if (/colou?r/i.test(text)) return 'My favorite color is violet.';
  if (/story/i.test(text)) return LONG;
  return 'Around half a million people live there.';
}

/** Room to load Whisper before the first words. */
const SETTLE = 6;
let model: ScriptedModel;
let ears: LocalSpeech;
before(async () => {
  model = await ScriptedModel.start(reply);
  if (!speechProfile) return;
  ears = new LocalSpeech(`${speechProfile}/models`);
  await ears.prepare(undefined, new AbortController().signal);
});
after(() => {
  model.close();
  ears?.close();
});

/** What a person would hear in one clip of her voice. */
async function listenTo(audio: string): Promise<string> {
  const { samples, sampleRate } = parseWavMono(Buffer.from(audio, 'base64'));
  const step = sampleRate / 16_000;
  const at16k = new Float32Array(Math.floor(samples.length / step));
  // Each new sample is the average of the stretch it covers. Dropping samples instead adds a harsh
  // noise that Whisper can take for other words.
  for (let i = 0; i < at16k.length; i += 1) {
    const from = i * step;
    const to = from + step;
    let sum = 0;
    for (let j = Math.floor(from); j < to; j += 1) sum += (samples[j] ?? 0) * (Math.min(j + 1, to) - Math.max(j, from));
    at16k[i] = sum / step;
  }
  return ears.transcribe(at16k, new AbortController().signal);
}

const talkOn = (app: TestApp): Promise<void> => app.overlay.locator('#dock-live').click();
const asks = (from: number): string[] => model.asked.slice(from).map((asked) => asked.text);
const right = (expected: string, heard: string): void =>
  assert.ok(wordErrorRate(expected, heard) <= 0.2, `expected "${expected}", heard "${heard}"`);

test('a spoken question is heard, answered, and spoken back', { skip: noSpeech }, async (t) => {
  const from = model.asked.length;
  await withApp('question', { model, speech: true, microphone: [SETTLE, 'capital', 60] }, async (app) => {
    await talkOn(app);
    await app.overlay.locator('#live-badge', { hasText: 'Listening' }).waitFor({ timeout: SETTLE * 1000 });
    const asked = await until('her to hear the question', () => model.asked[from], 30_000);
    right(CAPITAL, asked.text);

    const clips = await until('both spoken pieces', async () => {
      const said = await app.seen('said');
      return /lake/.test(said.map((clip) => clip.text).join(' ')) && said;
    }, 30_000);
    const heard: string[] = [];
    for (const clip of clips) heard.push(await listenTo(clip.audio));
    try {
      right(reply(asked.text), heard.join(' '));
    } catch (error) {
      keepSpeech('spoken-answer', clips);
      throw error;
    }

    const last = clips.at(-1)!.id;
    const played = await until('her voice to finish playing', async () => {
      const all = await app.played();
      return all.some((clip) => clip.id === last && clip.status === 'ended') && all;
    }, 30_000);
    assert.deepEqual(played.filter((clip) => clip.status === 'failed'), []);
    t.diagnostic(`Question reached the model, then her voice started ${((played[0]!.at - asked.at) / 1000).toFixed(2)} s later`);
    assert.deepEqual(asks(from).length, 1, 'one question, one turn');
  });
});

test('a second question remembers the first', { skip: noSpeech }, async () => {
  const from = model.asked.length;
  await withApp('two-turns', { model, speech: true, microphone: [SETTLE, 'capital', 14, 'followup', 60] }, async (app) => {
    await talkOn(app);
    const second = await until('the second question', () => model.asked[from + 1], 50_000);
    assert.match(second.text, /how many people/i);
    const talk = second.messages.map((message) => message.content).join('\n');
    assert.match(talk, /capital of Australia/);
    assert.match(talk, /Canberra/);
  });
});

async function interrupt(voice?: string): Promise<void> {
  const from = model.asked.length;
  await withApp(`interrupt-${voice ?? 'usual'}`, { model, speech: true, microphone: [SETTLE, 'story', 5, 'stop', 60] }, async (app) => {
    if (voice) {
      // She may already start with this voice, and then there is nothing to pick. So another one goes first.
      if (voice !== 'fantine') await pickVoice(app, 'fantine');
      await pickVoice(app, voice);
    }
    await talkOn(app);
    await until('the story to be asked for', () => /story/i.test(model.asked[from]?.text ?? ''), 30_000);
    const second = await until('her to hear the interruption', () => model.asked[from + 1], 15_000);
    right(COLOUR, second.text);
    assert.ok((await app.seen('stop-voice')).length > 0, 'her voice was cut off');
    const answer = await until('the new answer to be spoken', async () => (await app.seen('said')).find((clip) => /violet/.test(clip.text)), 15_000);
    await until('the new answer to play', async () => (await app.played()).some((clip) => clip.id === answer.id && clip.status === 'ended'), 15_000);
    const late = (await app.seen('said')).filter((clip) => clip.seenAt > answer.seenAt && !/violet/.test(clip.text));
    assert.deepEqual(late.map((clip) => clip.text), [], 'the old story does not carry on');
  });
}

/** Picks a voice in Settings, as a person would. */
async function pickVoice(app: TestApp, voice: string): Promise<void> {
  const settings = await app.settings();
  await settings.locator('#tab-voice').click();
  const card = settings.locator(`.voice-card[data-voice-id="${voice}"]`);
  await card.locator('.voice-use').click();
  await card.locator('.voice-use', { hasText: /in use|selected|active/i }).waitFor();
}

test('talking over her stops her, and she answers the new question', { skip: noSpeech }, () => interrupt());
// The first is a full Pocket TTS voice, as copied voices are.
for (const voice of ['fantine', 'phonon', 'pocket18m-fantine']) {
  test(`the ${voice} voice can be picked, and talked over`, { skip: noLight(voice) }, () => interrupt(voice));
}

test('her own voice coming back through the microphone does not stop her', { skip: noSpeech }, async () => {
  const from = model.asked.length;
  await withApp('echo', { model, speech: true, microphone: [SETTLE, 'story', 7, 'echo', 60] }, async (app) => {
    await talkOn(app);
    const end = await until('the end of the story', async () => (await app.seen('said')).find((clip) => /went down again/.test(clip.text)), 60_000);
    await until('the story to finish playing', async () => (await app.played()).some((clip) => clip.id === end.id && clip.status === 'ended'), 60_000);
    assert.equal(asks(from).length, 1);
    assert.deepEqual(await app.seen('stop-voice'), []);
  });
});

test('she stops hearing once live talk is off', { skip: noSpeech }, async () => {
  const from = model.asked.length;
  await withApp('talk-off', { model, speech: true, microphone: [SETTLE, 'capital', 60] }, async (app) => {
    await talkOn(app);
    await app.overlay.locator('#live-badge', { hasText: 'Listening' }).waitFor();
    await talkOn(app);
    await app.overlay.locator('#live-badge').waitFor({ state: 'hidden' });
    await pause((SETTLE + lengthOf('capital') + 3) * 1000);
    assert.deepEqual(asks(from), []);
    assert.equal((await app.seen('mic')).at(-1)?.on, false, 'the microphone is off');
  });
});

test('a quiet room never starts a reply', { skip: noSpeech }, async () => {
  const from = model.asked.length;
  await withApp('quiet-room', { model, speech: true, microphone: [60] }, async (app) => {
    await talkOn(app);
    await app.overlay.locator('#live-badge', { hasText: 'Listening' }).waitFor();
    await pause(15_000);
    assert.deepEqual(asks(from), []);
  });
});
