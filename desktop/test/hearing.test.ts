import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  Hearing,
  type HearingThread,
  MAX_FLYING_SAMPLES,
  MAX_WAITING_SAMPLES,
  MODEL_NAME,
  outsideArchive,
  SAMPLE_RATE,
  tidy,
} from '../src/main/hearing';
import { type Extractor, type FromWorker, type Models, Recognising, type Recognizer, type ToWorker } from '../src/main/hearingWorker';
import { SPEAKER_MODEL_NAME, SpeakerModel, VoiceBook } from '../src/main/voices';

// --- stand-ins: a recogniser, a speaker model, and the thread they run in ---------------------------

/** A tenth of a second, as the window sends the microphone. */
const CHUNK = SAMPLE_RATE / 10;

/**
 * A chunk of sound for the stand-in recogniser: its first sample says what is
 * in it, word number `word` (said loudly) or quiet (0).
 */
function chunk(word: number, length = CHUNK): Float32Array {
  const samples = new Float32Array(length).fill(word ? 0.5 : 0);
  samples[0] = word;
  return samples;
}
const quiet = (): Float32Array => chunk(0);

class FakeStream {
  waiting: number[] = [];
  words: string[] = [];
  quiet = 0;
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void {
    assert.equal(input.sampleRate, SAMPLE_RATE);
    this.waiting.push(Math.round(input.samples[0] ?? 0));
  }
}

/**
 * Hears "w3" in a chunk marked 3. A line ends after two quiet chunks once
 * something was said, or eight with nothing said (as the real one's rules do,
 * on a small scale).
 */
class FakeRecognizer implements Recognizer {
  streams = 0;
  decoded = 0;
  createStream(): FakeStream {
    this.streams += 1;
    return new FakeStream();
  }
  isReady(stream: FakeStream): boolean {
    return stream.waiting.length > 0;
  }
  decode(stream: FakeStream): void {
    const word = stream.waiting.shift() ?? 0;
    this.decoded += 1;
    if (word > 0) {
      stream.words.push(`w${word}`);
      stream.quiet = 0;
    } else stream.quiet += 1;
  }
  isEndpoint(stream: FakeStream): boolean {
    return stream.words.length ? stream.quiet >= 2 : stream.quiet >= 8;
  }
  reset(stream: FakeStream): void {
    stream.words = [];
    stream.quiet = 0;
  }
  getResult(stream: FakeStream): { text: string } {
    return { text: ` ${stream.words.join('  ')} ` };
  }
}

/** A voice print that says how much speech it was made from, and what the first of it was. */
class FakeExtractor implements Extractor {
  computed = 0;
  createStream() {
    const stream = {
      samples: new Float32Array(0) as Float32Array,
      acceptWaveform: (input: { samples: Float32Array }) => void (stream.samples = input.samples),
      inputFinished: () => undefined,
    };
    return stream;
  }
  isReady(): boolean {
    return true;
  }
  compute(stream: unknown): Float32Array {
    this.computed += 1;
    const { samples } = stream as { samples: Float32Array };
    return Float32Array.from([samples.length, samples[1] ?? 0]);
  }
}

type Event = 'message' | 'error' | 'exit';

/**
 * The thread, run by hand: what is sent to it waits in `inbox` until the test
 * lets it work. Messages cross as they do between real threads: copied, and
 * buffers in the transfer list taken from the sender.
 */
class FakeThread implements HearingThread {
  readonly inbox: ToWorker[] = [];
  readonly sent: ToWorker['type'][] = [];
  ended = false;
  private readonly listeners: Record<Event, ((value: never) => void)[]> = { message: [], error: [], exit: [] };
  private readonly recognising: Recognising;

  constructor(models: Models) {
    this.recognising = new Recognising(models, (message, transfer = []) => this.emit('message', structuredClone(message, { transfer })));
  }

  postMessage(message: ToWorker, transfer: ArrayBuffer[] = []): void {
    this.sent.push(message.type);
    this.inbox.push(structuredClone(message, { transfer }));
  }

  on(event: Event, listener: (value: never) => void): void {
    this.listeners[event].push(listener);
  }

  terminate(): void {
    this.ended = true;
  }

  /** The thread gets through what it was sent (or the first `count` of it), answering as it goes. */
  work(count = Infinity): void {
    for (let done = 0; done < count && this.inbox.length && !this.ended; done += 1) this.recognising.take(this.inbox.shift()!);
  }

  /** How much sound it has been sent and not got through. */
  get unheard(): number {
    return this.inbox.reduce((sum, m) => sum + (m.type === 'hear' ? m.samples.length : 0), 0);
  }

  /** It throws, and so ends. */
  crash(failure: Error): void {
    this.emit('error', failure);
    this.exit(1);
  }

  /** It ends by itself. */
  exit(code: number): void {
    this.emit('exit', code);
  }

  private emit(event: Event, value: FromWorker | Error | number): void {
    for (const listener of this.listeners[event]) (listener as (value: unknown) => void)(value);
  }
}

interface Rig {
  hearing: Hearing;
  folder: string;
  threads: FakeThread[];
  recognizers: FakeRecognizer[];
  extractors: FakeExtractor[];
  logs: string[];
  stopped: Error[];
  /** What starting the next thread, or loading the next model, fails with. */
  fail: { start?: Error; load?: Error };
  thread(): FakeThread;
  /** Prepared, with the thread having loaded the model. */
  ready(): Promise<void>;
}

function rig(): Rig {
  const folder = mkdtempSync(path.join(tmpdir(), 'hearing-'));
  // The model's files are there already: nothing is downloaded.
  mkdirSync(path.join(folder, MODEL_NAME));
  for (const file of ['encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt']) writeFileSync(path.join(folder, MODEL_NAME, file), '');
  mkdirSync(path.join(folder, SPEAKER_MODEL_NAME));
  writeFileSync(path.join(folder, SPEAKER_MODEL_NAME, 'speaker.onnx'), '');
  const r: Rig = {
    folder,
    threads: [],
    recognizers: [],
    extractors: [],
    logs: [],
    stopped: [],
    fail: {},
    hearing: null as unknown as Hearing,
    thread: () => r.threads[r.threads.length - 1]!,
    ready: async () => {
      const prepared = r.hearing.prepare();
      r.thread().work();
      await prepared;
    },
  };
  const models: Models = {
    recognizer: (dir) => {
      assert.equal(dir, path.join(folder, MODEL_NAME));
      if (r.fail.load) throw r.fail.load;
      const recognizer = new FakeRecognizer();
      r.recognizers.push(recognizer);
      return recognizer;
    },
    extractor: (file) => {
      assert.equal(file, path.join(folder, SPEAKER_MODEL_NAME, 'speaker.onnx'));
      const extractor = new FakeExtractor();
      r.extractors.push(extractor);
      return extractor;
    },
  };
  r.hearing = new Hearing(folder, {
    thread: () => {
      if (r.fail.start) throw r.fail.start;
      const thread = new FakeThread(models);
      r.threads.push(thread);
      return thread;
    },
    log: (text) => r.logs.push(text),
    stopped: (failure) => r.stopped.push(failure),
  });
  return r;
}

type Heard = [text: string, isFinal: boolean, audio?: number[]];

/** A listener that writes down what it is told. */
function ears(): { heard: Heard[]; listener: (text: string, isFinal: boolean, audio?: Float32Array) => void } {
  const heard: Heard[] = [];
  return { heard, listener: (text, isFinal, audio) => heard.push(audio ? [text, isFinal, Array.from(audio)] : [text, isFinal]) };
}

/** What a channel told its listener before the thread, recognising each chunk in place as it came (hearing.ts as it was). */
function heardInPlace(chunks: Float32Array[], keepAudio = false): Heard[] {
  const recognizer = new FakeRecognizer();
  const stream = recognizer.createStream();
  const heard: Heard[] = [];
  let lastPartial = '';
  let line: number[] = [];
  for (const samples of chunks) {
    if (keepAudio) line.push(...samples);
    for (let i = 0; i < samples.length; i += SAMPLE_RATE) stream.acceptWaveform({ samples: samples.slice(i, i + SAMPLE_RATE), sampleRate: SAMPLE_RATE });
    while (recognizer.isReady(stream)) recognizer.decode(stream);
    const text = tidy(recognizer.getResult(stream).text);
    if (recognizer.isEndpoint(stream)) {
      recognizer.reset(stream);
      lastPartial = '';
      const audio = line;
      line = [];
      if (text) heard.push(keepAudio ? [text, true, audio] : [text, true]);
    } else if (text && text !== lastPartial) {
      lastPartial = text;
      heard.push([text, false]);
    }
  }
  return heard;
}

// --- loaded only when wanted --------------------------------------------------------------------------

test('no thread is started, and no model loaded, until hearing is first wanted', async () => {
  const r = rig();
  const { listener } = ears();
  r.hearing.setListener(listener);
  r.hearing.hear(chunk(1));
  assert.equal(r.threads.length, 0);
  assert.equal(r.hearing.ready, false);
  const prepared = r.hearing.prepare();
  assert.equal(r.threads.length, 1);
  assert.deepEqual(r.thread().inbox, [{ type: 'load', dir: path.join(r.folder, MODEL_NAME) }]);
  assert.equal(r.hearing.ready, false);
  r.thread().work();
  await prepared;
  assert.equal(r.hearing.ready, true);
  // Asked for again while ready: nothing more happens.
  await r.hearing.prepare();
  assert.equal(r.threads.length, 1);
  assert.equal(r.recognizers.length, 1);
});

test("in an installed app the thread's file is the copy kept outside the archive, when there is one", () => {
  const inside = path.join(path.sep, 'opt', 'HeySimp', 'resources', 'app.asar', 'dist', 'src', 'main', 'hearingWorker.js');
  const beside = path.join(path.sep, 'opt', 'HeySimp', 'resources', 'app.asar.unpacked', 'dist', 'src', 'main', 'hearingWorker.js');
  assert.equal(outsideArchive(inside, (file) => file === beside), beside);
  // Not unpacked: the archive's own.
  assert.equal(outsideArchive(inside, () => false), inside);
  // Run from the sources, there is no archive.
  const plain = path.join(path.sep, 'home', 'me', 'desktop', 'dist', 'src', 'main', 'hearingWorker.js');
  assert.equal(outsideArchive(plain, () => true), plain);
});

// --- the same words, in order ------------------------------------------------------------------------

test('words come back in the order the sound was given: the same words and the same line ends as recognising in place', async () => {
  const r = rig();
  await r.ready();
  const mine = ears();
  r.hearing.setListener(mine.listener);
  const said = [1, 2, 0, 3, 0, 0, 0, 0, 4, 4, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0];
  // Two seconds in one message are taken a second at a time.
  const long = (): Float32Array => {
    const samples = chunk(7, 2 * SAMPLE_RATE);
    samples[SAMPLE_RATE] = 8;
    return samples;
  };
  const sound = (): Float32Array[] => [...said.map((word) => chunk(word)), long(), quiet(), quiet()];
  // The thread answers now and then, several chunks behind.
  sound().forEach((samples, i) => {
    r.hearing.hear(samples);
    if (i % 4 === 3) r.thread().work(3);
  });
  r.thread().work();
  const expected = heardInPlace(sound());
  assert.deepEqual(mine.heard, expected);
  assert.deepEqual(expected.filter(([, isFinal]) => isFinal), [['w1 w2 w3', true], ['w4 w4 w5', true], ['w6', true], ['w7 w8', true]]);
});

test('the thread answers a little at a time, and what was heard so far is told as it does', async () => {
  const r = rig();
  await r.ready();
  const mine = ears();
  r.hearing.setListener(mine.listener);
  for (const word of [1, 2, 0, 0]) r.hearing.hear(chunk(word));
  assert.deepEqual(mine.heard, []);
  r.thread().work(1);
  assert.deepEqual(mine.heard, [['w1', false]]);
  r.thread().work(2);
  assert.deepEqual(mine.heard, [['w1', false], ['w1 w2', false]]);
  r.thread().work();
  assert.deepEqual(mine.heard, [['w1', false], ['w1 w2', false], ['w1 w2', true]]);
});

test('samples are handed to the thread, not copied', async () => {
  const r = rig();
  await r.ready();
  r.hearing.setListener(ears().listener);
  const samples = chunk(1);
  r.hearing.hear(samples);
  assert.equal(samples.length, 0);
  // A view into a bigger buffer is copied, and its owner keeps it.
  const part = new Float32Array(new ArrayBuffer(CHUNK * 8), CHUNK * 4, CHUNK);
  part[0] = 2;
  r.hearing.hear(part);
  assert.equal(part.length, CHUNK);
  const sent = r.thread().inbox.map((m) => (m.type === 'hear' ? [m.samples.length, m.samples[0]] : m.type));
  assert.deepEqual(sent, [[CHUNK, 1], [CHUNK, 2]]);
});

// --- restarts and listener changes ---------------------------------------------------------------------

test('what was given before a restart is never heard after it', async () => {
  const r = rig();
  await r.ready();
  const mine = ears();
  r.hearing.setListener(mine.listener);
  r.hearing.hear(chunk(1));
  r.hearing.hear(chunk(2));
  // The thread has answered for none of it yet.
  r.hearing.restart();
  r.hearing.hear(chunk(3));
  r.thread().work();
  assert.deepEqual(mine.heard, [['w3', false]]);
  for (const word of [4, 0, 0]) r.hearing.hear(chunk(word));
  r.thread().work();
  assert.deepEqual(mine.heard, [['w3', false], ['w3 w4', false], ['w3 w4', true]]);
});

test('a restart while the thread is part way through: answers still on their way are dropped too', async () => {
  const r = rig();
  await r.ready();
  const mine = ears();
  r.hearing.setListener(mine.listener);
  for (const word of [1, 2, 3]) r.hearing.hear(chunk(word));
  r.thread().work(1);
  assert.deepEqual(mine.heard, [['w1', false]]);
  r.hearing.restart();
  r.thread().work();
  assert.deepEqual(mine.heard, [['w1', false]]);
  r.hearing.hear(chunk(4));
  r.thread().work();
  assert.deepEqual(mine.heard, [['w1', false], ['w4', false]]);
});

test('a new listener is never told what the one before was given', async () => {
  const r = rig();
  await r.ready();
  const first = ears();
  const second = ears();
  r.hearing.setListener(first.listener);
  for (const word of [1, 2, 0, 0]) r.hearing.hear(chunk(word));
  r.hearing.setListener(second.listener);
  r.hearing.hear(chunk(3));
  r.thread().work();
  assert.deepEqual(first.heard, []);
  assert.deepEqual(second.heard, [['w3', false]]);
});

test('with nowhere for words to go, nothing is sent to the thread; the same listener again starts afresh', async () => {
  const r = rig();
  await r.ready();
  const mine = ears();
  r.hearing.setListener(mine.listener);
  r.hearing.hear(chunk(1));
  r.hearing.setListener(null);
  r.hearing.hear(chunk(2));
  r.thread().work();
  assert.deepEqual(mine.heard, []);
  assert.deepEqual(r.thread().sent, ['load', 'hear', 'restart']);
  r.hearing.setListener(mine.listener);
  r.hearing.hear(chunk(3));
  r.thread().work();
  assert.deepEqual(mine.heard, [['w3', false]]);
});

test('setting the same listener again restarts nothing', async () => {
  const r = rig();
  await r.ready();
  const mine = ears();
  r.hearing.setListener(mine.listener);
  r.hearing.hear(chunk(1));
  r.hearing.setListener(mine.listener);
  r.hearing.hear(chunk(2));
  r.thread().work();
  assert.deepEqual(mine.heard, [['w1', false], ['w1 w2', false]]);
});

test('a listener that restarts hearing while it is being told is not told the rest of what came before', async () => {
  const r = rig();
  await r.ready();
  const heard: Heard[] = [];
  r.hearing.setListener((text, isFinal) => {
    heard.push([text, isFinal]);
    if (text === 'w1') r.hearing.restart();
  });
  for (const word of [1, 2, 3]) r.hearing.hear(chunk(word));
  r.thread().work();
  assert.deepEqual(heard, [['w1', false]]);
});

// --- a line's sound -------------------------------------------------------------------------------------

test('a channel that keeps its audio gets each finished line with its sound, and no other', async () => {
  const r = rig();
  await r.ready();
  const them = r.hearing.channel(true);
  const mine = ears();
  them.setListener(mine.listener);
  const said = [0, 1, 2, 0, 0, 3, 0, 0];
  for (const word of said) them.hear(chunk(word, 4));
  r.thread().work();
  assert.deepEqual(mine.heard, heardInPlace(said.map((word) => chunk(word, 4)), true));
  const lines = mine.heard.filter(([, isFinal]) => isFinal);
  assert.deepEqual(lines, [
    ['w1 w2', true, [0, 0, 0, 0, 1, 0.5, 0.5, 0.5, 2, 0.5, 0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0]],
    ['w3', true, [3, 0.5, 0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0]],
  ]);
});

test('nonstop call speech still comes in short complete lines without a speaker model or word times', async () => {
  const r = rig();
  await r.ready();
  const them = r.hearing.channel(true);
  const words: string[] = [];
  const lengths: number[] = [];
  them.setListener((text, final, audio) => {
    if (!final) return;
    words.push(text);
    lengths.push(audio!.length);
  });
  for (let i = 1; i <= 40; i++) {
    them.hear(chunk(i, SAMPLE_RATE));
    r.thread().work();
    if (i === 6) assert.equal(words.length, 1);
  }
  them.hear(quiet());
  them.hear(quiet());
  r.thread().work();
  assert.ok(lengths.every((n) => n <= 6 * SAMPLE_RATE));
  assert.equal(lengths.reduce((n, x) => n + x), 40 * SAMPLE_RATE + 2 * CHUNK);
  assert.equal(words.join(' '), Array.from({ length: 40 }, (_, i) => `w${i + 1}`).join(' '));
});

test('a voice change splits continuous speech at a whole word, preserving the returning voice and partial captions', async () => {
  const r = rig();
  await r.ready();
  const speaker = new SpeakerModel(r.folder, r.hearing);
  const prepared = speaker.prepare();
  r.thread().work();
  await prepared;
  const recognizer = r.recognizers[0]!;
  const tokens = [' pla', 'ying', ' to', 'day', ' hey', ' there', ' welcome', ' back'];
  const timestamps = [0.3, 0.7, 1.5, 1.85, 2.45, 3.85, 4.45, 5.8];
  recognizer.getResult = () => {
    const count = timestamps.filter((t) => t <= recognizer.decoded).length;
    const pieces = tokens.slice(0, count);
    return { text: pieces.join(''), tokens: pieces, timestamps: timestamps.slice(0, count) };
  };
  recognizer.isEndpoint = () => recognizer.decoded === 6;
  // Two voices with no quiet at either handoff. Prints are not unit length.
  r.extractors[0]!.compute = (stream) => {
    const { samples } = stream as { samples: Float32Array };
    return samples[0]! > 0 ? Float32Array.of(0.2, 0) : Float32Array.of(0, 0.3);
  };
  const book = new VoiceBook([]);
  const them = r.hearing.channel(true);
  const captions: string[] = [];
  const lines: [string, string, number][] = [];
  them.setListener((text, final, audio) => {
    if (!final) return void captions.push(text);
    assert.ok(audio);
    const id = book.placeLine(speaker.print(audio), text);
    assert.notEqual(id, null);
    lines.push([text, book.lineLabel(id!), audio.length]);
  });
  for (const sign of [1, 1, -1, -1, 1, 1]) {
    them.hear(new Float32Array(SAMPLE_RATE).fill(sign * 0.2));
    r.thread().work();
    if (recognizer.decoded === 4) {
      assert.equal(lines.length, 1);
      assert.equal(captions.at(-1), 'hey there');
    }
  }
  assert.deepEqual(lines, [
    ['playing today', 'Voice 1', 2 * SAMPLE_RATE],
    ['hey there', 'Voice 2', 2 * SAMPLE_RATE],
    ['welcome back', 'Voice 1', 2 * SAMPLE_RATE],
  ]);
});

test('a brief gap inside a recognition result splits the call even if the speaker model fails', async () => {
  const r = rig();
  await r.ready();
  const ready = r.hearing.loadVoices(path.join(r.folder, SPEAKER_MODEL_NAME, 'speaker.onnx'));
  r.thread().work();
  await ready;
  r.extractors[0]!.compute = () => { throw new Error('model failed'); };
  const recognizer = r.recognizers[0]!;
  recognizer.getResult = () => ({
    text: 'come on next round', tokens: [' come', ' on', ' next', ' round'], timestamps: [0.5, 1.55, 2.05, 2.7],
  });
  recognizer.isEndpoint = () => recognizer.decoded % 3 === 0;
  const them = r.hearing.channel(true);
  const lines: string[] = [];
  them.setListener((text, final, audio) => {
    if (!final) return;
    assert.ok(audio);
    assert.equal(r.hearing.printOf(audio), null);
    lines.push(text);
    if (text === 'come on') assert.ok(audio.length >= 1.5 * SAMPLE_RATE && audio.length < 1.8 * SAMPLE_RATE);
  });
  const samples = new Float32Array(3 * SAMPLE_RATE).fill(0.4);
  samples.fill(0.001, 1.5 * SAMPLE_RATE, 1.8 * SAMPLE_RATE);
  // Without an explicit start_time, word times start at zero again after each endpoint.
  for (let n = 0; n < 2; n++) {
    for (let i = 0; i < samples.length; i += SAMPLE_RATE) them.hear(samples.slice(i, i + SAMPLE_RATE));
    r.thread().work();
  }
  assert.deepEqual(lines, ['come on', 'next round', 'come on', 'next round']);
});

test('one continuous speaker stays together until the limit, then resumes without repeating words', async () => {
  const r = rig();
  await r.ready();
  const ready = r.hearing.loadVoices(path.join(r.folder, SPEAKER_MODEL_NAME, 'speaker.onnx'));
  r.thread().work();
  await ready;
  const recognizer = r.recognizers[0]!;
  const tokens = [' one', ' two', ' three', ' four.', ' five', ' six', ' seven'];
  recognizer.getResult = () => {
    const words = tokens.slice(0, recognizer.decoded);
    return { text: words.join(''), tokens: words, timestamps: words.map((_, i) => i + 0.6) };
  };
  recognizer.isEndpoint = () => recognizer.decoded === 7;
  const them = r.hearing.channel(true);
  const lines: string[] = [];
  them.setListener((text, final) => { if (final) lines.push(text); });
  for (let i = 1; i <= 7; i++) {
    them.hear(new Float32Array(SAMPLE_RATE).fill(0.25));
    r.thread().work();
    if (i < 6) assert.deepEqual(lines, []);
    if (i === 6) assert.deepEqual(lines, ['one two three four.']);
  }
  assert.deepEqual(lines, ['one two three four.', 'five six seven']);
});

test('closing hearing on a finished line discards the rest of that worker reply', async () => {
  const r = rig();
  await r.ready();
  const them = r.hearing.channel(true);
  const lines: string[] = [];
  them.setListener((text, final) => {
    if (!final) return;
    lines.push(text);
    r.hearing.close();
  });
  const recognizer = r.recognizers[0]!;
  recognizer.getResult = () => ({ text: 'first second', tokens: [' first', ' second'], timestamps: [0.25, 0.9] });
  recognizer.isEndpoint = () => true;
  const samples = new Float32Array(SAMPLE_RATE).fill(0.5);
  samples.fill(0, 3 * CHUNK, 6 * CHUNK);
  them.hear(samples);
  r.thread().work();
  assert.deepEqual(lines, ['first']);
});

test('with the speaker model loaded, a kept line comes with its voice print; a line with too little speech has none', async () => {
  const r = rig();
  await r.ready();
  const speaker = new SpeakerModel(r.folder, r.hearing);
  const them = r.hearing.channel(true);
  const prints: (number[] | null)[] = [];
  them.setListener((_text, isFinal, audio) => {
    if (isFinal) prints.push(audio && speaker.ready ? Array.from(speaker.print(audio) ?? [NaN]) : null);
  });
  // Before the speaker model is there, lines come with their sound only.
  for (const word of [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0]) them.hear(chunk(word));
  r.thread().work();
  assert.deepEqual(prints, [null]);
  assert.equal(speaker.ready, false);
  const prepared = speaker.prepare();
  r.thread().work();
  await prepared;
  assert.equal(speaker.ready, true);
  // A second of speech (ten loud chunks): a print, made from the speech alone, without the quiet.
  for (const word of [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 0, 0]) them.hear(chunk(word));
  // Three tenths of a second: too little to tell who it was.
  for (const word of [3, 3, 3, 0, 0]) them.hear(chunk(word));
  r.thread().work();
  assert.deepEqual(prints, [null, [SAMPLE_RATE, 0.5], [NaN]]);
  assert.equal(r.extractors[0]!.computed, 1);
  // A sound that never was a line's has no print.
  assert.equal(speaker.print(new Float32Array(SAMPLE_RATE)), null);
});

// --- falling behind ---------------------------------------------------------------------------------------

test('the thread is given only a little at a time, and what waits for it is bounded: the oldest goes unheard, said once in the log', async () => {
  const r = rig();
  await r.ready();
  const mine = ears();
  r.hearing.setListener(mine.listener);
  // Ten seconds of talk while the thread answers nothing.
  for (let word = 1; word <= 100; word += 1) {
    r.hearing.hear(chunk(word));
    assert.ok(r.thread().unheard <= MAX_FLYING_SAMPLES, `the thread holds ${r.thread().unheard} samples`);
  }
  assert.equal(r.thread().unheard, MAX_FLYING_SAMPLES);
  assert.deepEqual(r.logs, ['hearing: the recogniser fell behind; the oldest sound waiting for it goes unheard']);
  // It catches up: the first half second it already had, then the newest four seconds, in order.
  r.thread().work();
  const flew = MAX_FLYING_SAMPLES / CHUNK;
  const waited = MAX_WAITING_SAMPLES / CHUNK;
  const kept = [...Array.from({ length: flew }, (_, i) => i + 1), ...Array.from({ length: waited }, (_, i) => 100 - waited + i + 1)];
  assert.deepEqual(mine.heard.at(-1), [kept.map((word) => `w${word}`).join(' '), false]);
  assert.equal(mine.heard.length, kept.length);
  assert.equal(r.recognizers[0]!.decoded, kept.length);
  // Caught up, nothing more is dropped or logged; falling behind again is said again.
  for (const word of [0, 0]) r.hearing.hear(chunk(word));
  r.thread().work();
  assert.equal(mine.heard.at(-1)![1], true);
  assert.equal(r.logs.length, 1);
  for (let word = 1; word <= 100; word += 1) r.hearing.hear(chunk(word));
  assert.equal(r.logs.length, 2);
});

test('a restart waiting behind sound is never dropped with it', async () => {
  const r = rig();
  await r.ready();
  const mine = ears();
  r.hearing.setListener(mine.listener);
  for (let word = 1; word <= 30; word += 1) r.hearing.hear(chunk(word));
  r.hearing.restart();
  for (let word = 31; word <= 100; word += 1) r.hearing.hear(chunk(word));
  r.thread().work();
  // Everything told is from after the restart, and it is the newest of that.
  const last = mine.heard.at(-1)!;
  assert.match(last[0], /^w6\d( w\d+)* w100$/);
  assert.ok(mine.heard.every(([text]) => !/\bw([1-9]|[12]\d|30)\b/.test(text)), 'nothing from before the restart');
});

// --- independent channels ------------------------------------------------------------------------------

test("the call's sound is a stream of its own beside the microphone's", async () => {
  const r = rig();
  await r.ready();
  const them = r.hearing.channel(true);
  const you = r.hearing.channel(false);
  const call = ears();
  const mine = ears();
  them.setListener(call.listener);
  you.setListener(mine.listener);
  you.hear(chunk(1));
  them.hear(chunk(5));
  you.hear(chunk(2));
  r.thread().work();
  assert.deepEqual(mine.heard, [['w1', false], ['w1 w2', false]]);
  assert.deepEqual(call.heard, [['w5', false]]);
  assert.equal(r.recognizers[0]!.streams, 2);
});

// --- a thread that does not start, or stops -----------------------------------------------------------

test('a thread that cannot be started is an error from prepare, which can be asked again', async () => {
  const r = rig();
  r.fail.start = new Error('no such file: hearingWorker.js');
  await assert.rejects(r.hearing.prepare(), /no such file: hearingWorker\.js/);
  assert.equal(r.hearing.ready, false);
  r.fail = {};
  await r.ready();
  assert.equal(r.hearing.ready, true);
});

test('a model that cannot be loaded is an error from prepare with the reason; the next try has a new thread', async () => {
  const r = rig();
  r.fail.load = new Error('Could not find sherpa-onnx-node');
  const failed = r.hearing.prepare();
  r.thread().work();
  await assert.rejects(failed, (failure: unknown) => failure instanceof Error && failure.message === 'Could not find sherpa-onnx-node');
  assert.equal(r.hearing.ready, false);
  assert.equal(r.thread().ended, true);
  assert.deepEqual(r.stopped, []);
  r.fail = {};
  await r.ready();
  assert.equal(r.threads.length, 2);
  assert.equal(r.hearing.ready, true);
});

test('a thread that dies while getting ready is an error from prepare', async () => {
  const r = rig();
  const failed = r.hearing.prepare();
  r.thread().crash(new Error('the thread ran out of memory'));
  await assert.rejects(failed, /ran out of memory/);
  assert.deepEqual(r.stopped, []);
  await r.ready();
  assert.equal(r.hearing.ready, true);
});

test('a thread that just exits while getting ready is an error from prepare too', async () => {
  const r = rig();
  const failed = r.hearing.prepare();
  r.thread().exit(1);
  await assert.rejects(failed, /stopped unexpectedly/);
});

test('a thread that dies in use: hearing is no longer ready and says so; prepared again, the same listeners hear again', async () => {
  const r = rig();
  await r.ready();
  const mine = ears();
  r.hearing.setListener(mine.listener);
  r.hearing.hear(chunk(1));
  r.hearing.hear(chunk(2));
  r.thread().work(1);
  r.thread().crash(new Error('the recogniser broke'));
  assert.equal(r.hearing.ready, false);
  assert.deepEqual(r.stopped.map((failure) => failure.message), ['the recogniser broke']);
  // Until it is back, sound goes nowhere.
  r.hearing.hear(chunk(3));
  assert.deepEqual(mine.heard, [['w1', false]]);
  await r.ready();
  assert.equal(r.threads.length, 2);
  for (const word of [4, 0, 0]) r.hearing.hear(chunk(word));
  r.thread().work();
  // Nothing of the old thread's line is in the new one's.
  assert.deepEqual(mine.heard, [['w1', false], ['w4', false], ['w4', true]]);
});

test('closing ends the thread; nothing it had yet to answer is told, and hearing can be prepared again', async () => {
  const r = rig();
  await r.ready();
  const speaker = new SpeakerModel(r.folder, r.hearing);
  const voices = speaker.prepare();
  r.thread().work();
  await voices;
  const mine = ears();
  r.hearing.setListener(mine.listener);
  r.hearing.hear(chunk(1));
  const old = r.thread();
  r.hearing.close();
  assert.equal(old.ended, true);
  assert.equal(r.hearing.ready, false);
  assert.equal(speaker.ready, false);
  assert.deepEqual(r.stopped, []);
  // An answer from the thread that was closed is not listened to.
  old.ended = false;
  old.work();
  assert.deepEqual(mine.heard, []);
  await r.ready();
  assert.notEqual(r.thread(), old);
  r.hearing.hear(chunk(2));
  r.thread().work();
  assert.deepEqual(mine.heard, [['w2', false]]);
});

test('closing while getting ready is an error from prepare', async () => {
  const r = rig();
  const failed = r.hearing.prepare();
  r.hearing.close();
  await assert.rejects(failed, /switched off/);
  assert.equal(r.thread().ended, true);
});

test('the speaker model is loaded only beside the speech model: no thread is started for it alone', async () => {
  const r = rig();
  const speaker = new SpeakerModel(r.folder, r.hearing);
  await assert.rejects(speaker.prepare(), /not ready/);
  assert.equal(r.threads.length, 0);
  assert.equal(speaker.ready, false);
});

test('the speaker model failing to load leaves hearing as it was', async () => {
  const r = rig();
  await r.ready();
  const thread = r.thread();
  const failed = r.hearing.loadVoices(path.join(r.folder, 'not-there.onnx'));
  // The stand-in models refuse any file but the speaker model's.
  thread.work();
  await assert.rejects(failed);
  assert.equal(r.hearing.ready, true);
  assert.equal(r.hearing.tellsVoices, false);
  assert.equal(thread.ended, false);
});
