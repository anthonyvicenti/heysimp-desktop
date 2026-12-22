import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LocalTalk } from '../../src/main/localTalk.ts';

function setup() {
  const now = { answering: false, her: '' };
  const said: string[] = [];
  const views: string[] = [];
  let stops = 0;
  const talk = new LocalTalk({
    answering: () => now.answering,
    herWords: () => now.her,
    stop: () => { stops += 1; now.answering = false; },
    say: async (text) => { said.push(text); now.answering = true; now.her = ''; },
    view: (phase, heard) => views.push(`${phase}:${heard}`),
  });
  return { now, said, views, talk, stops: () => stops };
}

const STORY = 'Once there was a small boat on a wide blue ocean. Every night the captain counted the stars.';

test('while she is quiet, a finished sentence is the next message', () => {
  const { talk, said, views, stops } = setup();
  talk.hear('What is', false);
  talk.hear('What is the time?', true);
  assert.deepEqual(said, ['What is the time?']);
  assert.deepEqual(views.slice(0, 2), ['listening:What is', 'thinking:']);
  assert.equal(stops(), 0);
});

test('talking over her stops her at once, and the finished sentence is asked', () => {
  const { talk, said, now, stops } = setup();
  Object.assign(now, { answering: true, her: STORY });
  talk.hear('Wait, what is your', false);
  assert.equal(stops(), 1);
  assert.deepEqual(said, []);
  talk.hear('Wait, what is your favorite color?', true);
  assert.deepEqual(said, ['Wait, what is your favorite color?']);
  assert.equal(stops(), 1);
});

test('her own voice from the speakers does not stop her', () => {
  const { talk, said, now, stops } = setup();
  Object.assign(now, { answering: true, her: STORY });
  talk.hear('a small boat on a wide', false);
  talk.hear('a small boat on a white blue ocean', true);
  talk.hear('every night the captain counted', true);
  talk.hear('mm yeah', true);
  assert.equal(stops(), 0);
  assert.deepEqual(said, []);
});

test('her words are left out when they cut in on top of them', () => {
  const { talk, said, now } = setup();
  Object.assign(now, { answering: true, her: STORY });
  talk.hear('the captain counted the stars tell me about dragons instead', true);
  assert.deepEqual(said, ['tell me about dragons instead']);
});

test('going on before she has said a word makes one message', () => {
  const { talk, said, stops } = setup();
  talk.hear('I went to the shop today', true);
  talk.hear('and bought three green apples', true);
  assert.equal(stops(), 1);
  assert.deepEqual(said, ['I went to the shop today', 'I went to the shop today and bought three green apples']);
});

test('nothing is heard once live talk is over', () => {
  const { talk, said } = setup();
  talk.close();
  talk.hear('Hello there', true);
  assert.deepEqual(said, []);
});
