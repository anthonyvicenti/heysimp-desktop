import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MAX_CALL_VOICES, type SavedVoice, speechOnly, VoiceBook, VoiceStore } from '../src/main/voices';

const axis = (weights: Record<number, number>) => Float32Array.from({ length: 192 }, (_, i) => weights[i] ?? 0);

// Made-up voice prints: each person a direction, each line that direction plus some noise.
let seed = 3;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
const person = () => Float32Array.from({ length: 192 }, random);
function line(voice: Float32Array, noise = 0.6): Float32Array {
  let size = 0;
  for (const x of voice) size += x * x;
  const scale = Math.sqrt(size / voice.length);
  return Float32Array.from(voice, (x) => x + random() * noise * scale * 1.7);
}

test('lines from the same person are one voice, and different people different voices', () => {
  const book = new VoiceBook([]);
  book.startCall();
  const jake = person();
  const sam = person();
  const said = [jake, sam, jake, jake, sam, sam, jake].map((p) => book.place(line(p), 'hello there'));
  assert.deepEqual(said, [1, 2, 1, 1, 2, 2, 1]);
  assert.equal(book.label(1), 'Voice 1');
  assert.deepEqual(
    book.views().map((v) => [v.label, v.lines]),
    [
      ['Voice 1', 4],
      ['Voice 2', 3],
    ],
  );
});

test('a line with too little speech is no voice', () => {
  const book = new VoiceBook([]);
  book.startCall();
  assert.equal(book.place(null, 'lol'), null);
  assert.equal(book.views().length, 0);
});

test('a named voice is saved and recognised from the first line of the next call', () => {
  let kept: readonly SavedVoice[] = [];
  const book = new VoiceBook([], (saved) => {
    kept = saved;
  });
  const jake = person();
  book.startCall();
  const id = book.place(line(jake), 'you in tonight?')!;
  book.place(line(jake), 'yo');
  assert.equal(book.name(id, '  Jake '), true);
  assert.equal(book.label(id), 'Jake');
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.name, 'Jake');
  book.endCall();

  const next = new VoiceBook([...kept]);
  next.startCall();
  const sam = person();
  const first = next.place(line(jake), 'hey');
  assert.equal(next.label(first!), 'Jake');
  assert.equal(next.label(next.place(line(sam), 'sup')!), 'Voice 2');
});

test('a saved person is not given to two voices on one call, and an unknown voice is not given a name', () => {
  const jake = person();
  const saved: SavedVoice[] = [{ id: 'j', name: 'Jake', print: Array.from(line(jake, 0)), lines: 5 }];
  const book = new VoiceBook(saved);
  book.startCall();
  const stranger = person();
  assert.equal(book.label(book.place(line(stranger), 'hi')!), 'Voice 1');
  assert.equal(book.label(book.place(line(jake), 'hey')!), 'Jake');
});

test('naming a second voice with the same name merges it into that person', () => {
  let kept: readonly SavedVoice[] = [];
  const book = new VoiceBook([], (saved) => {
    kept = saved;
  });
  book.startCall();
  const a = book.place(line(person()), 'one')!;
  const b = book.place(line(person()), 'two')!;
  book.name(a, 'Jake');
  book.name(b, 'jake');
  assert.equal(kept.length, 1);
  assert.equal(book.label(b), 'jake');
});

test('renaming a voice named on this call renames that person rather than making two', () => {
  let kept: readonly SavedVoice[] = [];
  const book = new VoiceBook([], (saved) => {
    kept = saved;
  });
  book.startCall();
  const id = book.place(line(person()), 'hello')!;
  book.name(id, 'Jak');
  book.name(id, 'Jake');
  assert.deepEqual(
    kept.map((v) => v.name),
    ['Jake'],
  );
});

test('a call has at most so many voices; past that a line goes to the closest one', () => {
  const book = new VoiceBook([]);
  book.startCall();
  for (let i = 0; i < MAX_CALL_VOICES + 5; i += 1) book.place(line(person()), 'hi');
  assert.equal(book.views().length, MAX_CALL_VOICES);
});

test('forgetting everyone deletes the saved prints', () => {
  let kept: readonly SavedVoice[] = [{ id: 'x', name: 'X', print: [1, 0], lines: 1 }];
  const book = new VoiceBook([...kept], (saved) => {
    kept = saved;
  });
  book.forgetAll();
  assert.equal(kept.length, 0);
  assert.equal(book.savedCount, 0);
});

test('only the speech of a line is kept: the quiet around it goes', () => {
  const rate = 16_000;
  const audio = new Float32Array(rate * 3);
  // One second of "speech" in the middle of three.
  for (let i = rate; i < rate * 2; i += 1) audio[i] = Math.sin(i / 7) * 0.3;
  const speech = speechOnly(audio);
  assert.ok(Math.abs(speech.length - rate) <= rate * 0.05, `kept ${speech.length} samples`);
  assert.equal(speechOnly(new Float32Array(10)).length, 0);
});

test('soft sounds between words are preserved but do not inflate the speech duration', () => {
  const audio = new Float32Array(16_000).fill(0.3);
  audio.fill(0.001, 6400, 9600);
  assert.deepEqual(speechOnly(audio, 0.8), audio);
  assert.equal(speechOnly(audio, 1).length, 0);
});

test('saved voices are sealed on disk, and not kept at all without a keychain', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'voices-'));
  const file = path.join(folder, 'voices.sealed');
  const sealer = {
    available: () => true,
    seal: (plain: string) => Buffer.from(plain.split('').reverse().join('')),
    open: (sealed: Buffer) => sealed.toString().split('').reverse().join(''),
  };
  const store = new VoiceStore(file, sealer);
  store.save([{ id: 'j', name: 'Jake', print: [0.6, 0.8], lines: 3 }]);
  assert.ok(!readFileSync(file, 'utf8').includes('Jake'));
  assert.deepEqual(store.load(), [{ id: 'j', name: 'Jake', print: [0.6, 0.8], lines: 3 }]);
  store.save([]);
  assert.equal(existsSync(file), false);

  const noKeychain = new VoiceStore(path.join(folder, 'none.sealed'), { ...sealer, available: () => false });
  noKeychain.save([{ id: 'j', name: 'Jake', print: [1], lines: 1 }]);
  assert.equal(existsSync(path.join(folder, 'none.sealed')), false);
  assert.deepEqual(noKeychain.load(), []);
});

test('a line given to the wrong voice early on is put right once the voices settle', () => {
  const book = new VoiceBook([]);
  book.startCall();
  for (let i = 0; i < 5; i += 1) book.placeLine(axis({ 0: 1 }), 'jake talking');
  // Halfway between: close enough to the only voice there is yet.
  const unsure = book.placeLine(axis({ 0: 0.55, 1: 0.835 }), 'who was that')!;
  assert.equal(book.lineLabel(unsure), 'Voice 1');
  for (let i = 0; i < 4; i += 1) book.placeLine(axis({ 1: 1 }), 'sam talking');
  assert.equal(book.lineLabel(unsure), 'Voice 2');
  assert.deepEqual(
    book.views().map((v) => [v.label, v.lines]),
    [
      ['Voice 1', 5],
      ['Voice 2', 5],
    ],
  );
});

