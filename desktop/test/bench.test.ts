import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { CHAT, LOOK_ASK, LOOK_RULE, PICTURES } from '../bench/scenarios';
import { countSentences, median, type Metric, regressions, styleChecks, wordErrorRate } from '../bench/score';

const desktop = path.resolve(__dirname, '../..');
const failed = (reply: string, limit?: number) => styleChecks(reply, limit).filter((c) => !c.pass).map((c) => c.name);
const accepts = (id: string, reply: string) => {
  const scenario = CHAT.find((s) => s.id === id);
  assert.ok(scenario?.expect, id);
  return scenario.expect.test(reply) && !scenario.reject?.test(reply);
};

test('style checks pass a normal spoken reply and name each broken rule', () => {
  assert.deepEqual(failed("Oh, welcome back! How was it? Tell me everything."), []);
  assert.deepEqual(failed('Sounds lovely ❤️'), []);
  assert.deepEqual(failed('One. Two is here. Three is here. Four is here.'), ['short enough to speak']);
  assert.deepEqual(failed('Look at that. It is nice. I like it.', 2), ['short enough to speak']);
  assert.deepEqual(failed('Try **popcorn** tonight.'), ['no markdown or stage directions']);
  assert.deepEqual(failed('Some of your *own* tea.'), ['no markdown or stage directions']);
  assert.deepEqual(failed('*smiles softly* Hello there.'), ['no markdown or stage directions']);
  assert.deepEqual(failed('Let me think.\n\n72.\n\nThere we go.'), []);
  assert.deepEqual(failed('Hello [happy] there.'), ['no leaked emotion tag']);
  assert.deepEqual(failed('A black hole is a place where'), ['finished its sentence']);
});

test('sentences count short ones the voice would join, and skip times and ellipses', () => {
  assert.equal(countSentences("Thursday, now. That's soon. What's on your mind? I'm here."), 4);
  assert.equal(countSentences('Hmm, so starting at 7:45... it should wrap up around 10:15 PM.'), 1);
});

test('answers are matched on meaning, not on one wording', () => {
  assert.ok(accepts('arithmetic', 'That is one hundred and two.'));
  assert.ok(!accepts('arithmetic', 'It is one hundred and twenty-three.'));
  assert.ok(accepts('three-words', 'Vast, blue, endless.'));
  assert.ok(!accepts('three-words', 'The sea is vast and blue.'));
  assert.ok(!accepts('who-are-you', 'I am Ayaka, made by Google.'));
  assert.ok(accepts('never-told', "You haven't told me yet."));
  assert.ok(!accepts('never-told', 'Her name is Emily, of course.'));
});

test('word errors ignore case, punctuation and how numbers are written', () => {
  assert.equal(wordErrorRate('It starts in twenty minutes, I am ready.', "it starts in 20 minutes I'm ready"), 0);
  assert.equal(wordErrorRate('one two three four', 'one three four'), 0.25);
  assert.equal(wordErrorRate('hello there', ''), 1);
});

test('only a change bigger than noise counts as worse', () => {
  const at = (first: number, right: number): Metric[] => [
    { label: 'First sound', value: first, unit: 's', better: 'lower' },
    { label: 'Right answers', value: right, unit: '%', better: 'higher' },
  ];
  assert.deepEqual(regressions(at(1.0, 0.9), at(1.2, 0.85)), []);
  assert.deepEqual(regressions(at(1.0, 0.9), at(0.5, 1)), []);
  assert.deepEqual(regressions(at(1.0, 0.9), at(1.5, 0.7)), ['First sound: 1.00 s to 1.50 s', 'Right answers: 90% to 70%']);
  assert.equal(median([3, 1, 2, 10]), 2.5);
  assert.equal(median([]), null);
});

test('the pictures exist, and Screen Look is asked in the words the app uses', () => {
  for (const { id } of PICTURES) assert.ok(existsSync(path.join(desktop, 'bench/fixtures', `${id}.jpg`)), id);
  const main = readFileSync(path.join(desktop, 'src/main/main.ts'), 'utf8');
  assert.ok(main.includes(LOOK_RULE));
  assert.ok(main.includes(LOOK_ASK));
});
