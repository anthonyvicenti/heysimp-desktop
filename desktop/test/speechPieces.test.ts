import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SpeechPieces, speechPieces } from '../src/lib/speechPieces';
import { lookReply } from '../src/main/screenLook';

test('a long first sentence starts with a short piece, and later sentences stay whole', () => {
  assert.deepEqual(
    speechPieces("Oh, that's wonderful news, sweetie, and finishing a big report is a real accomplishment. You must be tired, so sit down. Shall I put on some music, or a film?"),
    ["Oh, that's wonderful news,", 'sweetie, and finishing a big report is a real accomplishment.', 'You must be tired, so sit down.', 'Shall I put on some music, or a film?'],
  );
});

test('the opening is ready while the sentence is still being written', () => {
  const pieces = new SpeechPieces();
  assert.deepEqual(pieces.feed('Welcome back'), []);
  assert.deepEqual(pieces.feed(' home,'), []);
  assert.deepEqual(pieces.feed(' I was'), ['Welcome back home,']);
});

test('no words are lost, however the reply arrives', () => {
  const reply = 'Well, Dr. Smith said 3.5 hours, i.e. a long time... so rest! Then:\nsleep, eat, and call me — okay?';
  const pieces = new SpeechPieces();
  const parts = [...reply].flatMap((letter) => pieces.feed(letter)).concat(pieces.flush());
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), reply.replace(/\s+/g, ' '));
  assert.ok(parts.every((part) => !part.endsWith('Dr.')));
});

test('short replies are not chopped up', () => {
  assert.deepEqual(speechPieces('Cold.'), ['Cold.']);
  assert.deepEqual(speechPieces('That sounds lovely, dear.'), ['That sounds lovely, dear.']);
});

test('Screen Look says two whole sentences at most', () => {
  assert.equal(lookReply('It is a **chart**. March won!\n\nAre you okay? Breathe.'), 'It is a chart. March won!');
  assert.equal(lookReply('That `TypeError` is on line 42. Maybe the order was'), 'That TypeError is on line 42.');
  assert.equal(lookReply('It shows a return. ...'), 'It shows a return.');
  assert.equal(lookReply('Only half a'), 'Only half a');
});
