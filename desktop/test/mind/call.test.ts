import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';

import { ANSWER_GRACE_MS, CHECKS_PER_HOUR } from '../../src/main/mind/attention';
import { notesFileName, SUMMARY_PART_CHARS, transcriptFileName } from '../../src/main/mind/callNotes';
import type { ListenView } from '../../src/main/mind/callSense';
import { reactionTo, soundsAimedAt } from '../../src/main/mind/cues';
import { REACTION_MS } from '../../src/main/mind/face';
import { Mind } from '../../src/main/mind/mind';
import { DEFAULT_AI } from '../../src/main/mind/providers';
import { linesForCheck } from '../../src/main/mind/timeline';

type Heard = (text: string, isFinal: boolean, audio?: Float32Array) => void;

/** A stand-in for a hearing channel: the test says what was heard. */
class FakeChannel {
  listener: Heard | null = null;
  setListener(listener: Heard | null): void {
    this.listener = listener;
  }
  hear(): void {}
  restart(): void {}
  say(text: string, audio?: Float32Array): void {
    this.listener?.(text, true, audio);
  }
}

/** The old listen-in's face, on the mind: what these tests drive. */
interface Listen {
  start(): void;
  stop(): Promise<void>;
  context(): string;
  talkLine(speaker: 'user' | 'agent', text: string, id?: string): void;
}

interface Rig {
  listen: Listen;
  mind: Mind;
  them: FakeChannel;
  you: FakeChannel;
  judged: unknown[];
  said: string[];
  late: number;
  views: ListenView[];
  answer: { say: 'answer' | 'nudge' | 'comment' | 'none'; about: string; mood?: string };
  notes: string[];
  moods: string[];
  remembered: { brief: string; startedAt: number; endedAt: number; account: string }[];
  /** Who is signed in ('' for nobody): a call belongs to whoever was when it started. */
  account: string;
  /** Their own AI tool on this computer, when a test gives one: what it answers a prompt with. */
  local: ((prompt: string) => Promise<string>) | null;
  /** Held answers of the notes provider, taken in order: the next summary waits on the first of these. */
  held: Promise<void>[];
  folder: string;
  clock: { now: number };
}

/** Voices told apart by a marker in the sound: [7] is voice 7, named in `names`. */
function voicesFake(names: Record<number, string> = {}) {
  return {
    calls: 0,
    startCall() {
      this.calls += 1;
    },
    place: (audio: Float32Array) => (audio[0] ? audio[0] : null),
    label: (voice: number) => names[voice] ?? `Voice ${voice}`,
    endCall() {},
  };
}

function rig(options: {
  notesWanted?: boolean | (() => boolean);
  voices?: ReturnType<typeof voicesFake>;
  answerFocus?: (words: string, signal: AbortSignal) => Promise<string | null>;
} = {}): Rig {
  const them = new FakeChannel();
  const you = new FakeChannel();
  const clock = { now: 1_000_000 };
  const folder = mkdtempSync(path.join(tmpdir(), 'listen-'));
  const r: Rig = {
    them,
    you,
    judged: [],
    said: [],
    late: 0,
    views: [],
    answer: { say: 'nudge', about: 'Jake asked if you are coming Saturday' },
    notes: [],
    moods: [],
    remembered: [],
    account: 'tony',
    local: null,
    held: [],
    folder,
    clock,
    listen: null as unknown as Listen,
    mind: null as unknown as Mind,
  };
  const server = {
    listenJudge: async (request: unknown) => {
      r.judged.push(request);
      return r.answer;
    },
    listenNotes: async (request: { lines: { text: string }[]; earlier?: string }) => {
      const note = `notes on ${request.lines.length} lines${request.earlier ? ' + earlier' : ''}`;
      await r.held.shift();
      r.notes.push(note);
      return note;
    },
    listenBrief: async (request: { notes: string }) => `brief of ${request.notes}`,
    look: async () => 'a screen',
  };
  const mind = new Mind({
    // None of their own tools here: everything on the (fake) server.
    ai: {
      settings: () => ({ ...DEFAULT_AI, custom: r.local ? 'ollama run llama3' : '' }),
      server: () => server,
      // One local command when a test gives it (r.local), else none.
      find: (tool) => (r.local && tool === 'custom' ? { tool: 'custom', name: 'ollama', run: r.local } : null),
    },
    name: () => 'Tony',
    character: () => 'Nova',
    say: async (note) => {
      r.said.push(note);
      return 'said';
    },
    mood: (m) => r.moods.push(m),
    call: {
      them: them as never,
      you: you as never,
      herVoice: () => false,
      ...(options.voices ? { voices: options.voices } : {}),
    },
    notes: {
      notesWanted: () => (typeof options.notesWanted === 'function' ? options.notesWanted() : options.notesWanted ?? true),
      notesFolder: () => folder,
      owner: () => {
        const account = r.account;
        if (!account) return null;
        return {
          present: () => r.account === account,
          remember: async (brief, startedAt, endedAt) => {
            r.remembered.push({ brief, startedAt, endedAt, account });
          },
        };
      },
    },
    answeringLate: () => {
      r.late += 1;
    },
    ...(options.answerFocus ? { answerFocus: options.answerFocus } : {}),
    onListenView: (view) => r.views.push(view),
    capture: async () => null,
    onWatchView: () => undefined,
    now: () => clock.now,
  });
  r.mind = mind;
  r.listen = {
    start: () => mind.startListening(),
    stop: () => mind.stopListening(),
    context: () => mind.sections().map((section) => section.text).join('\n\n'),
    talkLine: (speaker, text, id) => mind.talkLine(speaker, text, id),
  };
  return r;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
}

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval'] }));
afterEach(() => mock.timers.reset());

/** Moves both the test clock and the timers on. */
async function wait(r: Rig, ms: number): Promise<void> {
  r.clock.now += ms;
  mock.timers.tick(ms);
  await settle();
}

// --- what sounds aimed at them ----------------------------------------------------

test('a question on the call sounds like it may be for them', () => {
  assert.equal(soundsAimedAt('so are you coming saturday?', ''), true);
});

test('their own first name sounds like it is for them', () => {
  assert.equal(soundsAimedAt('tony what do we do now', 'Tony Smith'), true);
});

test('ordinary talk does not', () => {
  assert.equal(soundsAimedAt('the boss fight took forever last night', 'Tony'), false);
});

test('a name inside another word does not count', () => {
  assert.equal(soundsAimedAt('antonym of happy', 'Tony'), false);
});

// --- what a check is shown --------------------------------------------------------------

test('a check sees only the last few minutes, with how long ago each line was', () => {
  const now = 10_000_000;
  const lines = [
    { who: 'them' as const, text: 'old', at: now - 4 * 60_000 },
    { who: 'them' as const, text: 'recent', at: now - 5_000 },
  ];
  assert.deepEqual(linesForCheck(lines, now), [{ who: 'them', text: 'recent', ago: 5 }]);
});

test('a check keeps the newest lines when there is too much', () => {
  const now = 10_000_000;
  const lines = Array.from({ length: 10 }, (_, i) => ({ who: 'them' as const, text: `${i}`.repeat(1000), at: now - 1000 }));
  const kept = linesForCheck(lines, now);
  assert.equal(kept.length, 7);
  assert.equal(kept[kept.length - 1]!.text[0], '9');
});

test('notes files are named by when the call started', () => {
  assert.match(notesFileName(new Date(2026, 11, 9, 21, 5).getTime()), /^2026-12-09 21-05 call notes\.md$/);
});

// --- speaking up ---------------------------------------------------------------------------

test('someone asks them something and they say nothing: she is asked, and nudges them', async () => {
  const r = rig();
  r.listen.start();
  r.them.say('tony are you coming saturday or what');
  await wait(r, ANSWER_GRACE_MS + 10);
  assert.equal(r.judged.length, 1);
  assert.equal(r.said.length, 1);
  assert.match(r.said[0]!, /Jake asked if you are coming Saturday/);
  r.listen.stop();
});

test('they answer in time: no check, no nudge', async () => {
  const r = rig();
  r.listen.start();
  r.them.say('tony are you coming saturday?');
  await wait(r, 2000);
  r.you.say('yeah I think so');
  await wait(r, ANSWER_GRACE_MS);
  assert.equal(r.judged.length, 0);
  assert.equal(r.said.length, 0);
  r.listen.stop();
});

test('the check says there is nothing to say: she stays quiet', async () => {
  const r = rig();
  r.answer = { say: 'none', about: '' };
  r.listen.start();
  r.them.say('anyone want pizza?');
  await wait(r, ANSWER_GRACE_MS + 10);
  assert.equal(r.judged.length, 1);
  assert.equal(r.said.length, 0);
  r.listen.stop();
});

test('ordinary talk is checked now and then, not after every line', async () => {
  const r = rig();
  r.answer = { say: 'none', about: '' };
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say('and then the whole raid wiped because the tank went afk again');
  await wait(r, 30_000);
  assert.equal(r.judged.length, 0);
  await wait(r, 60_000);
  assert.equal(r.judged.length, 1);
  r.listen.stop();
});

test('checks stop at the hourly cap, however much is asked', async () => {
  const r = rig();
  r.answer = { say: 'none', about: '' };
  r.listen.start();
  for (let i = 0; i < CHECKS_PER_HOUR + 10; i += 1) {
    r.them.say('you there?');
    await wait(r, ANSWER_GRACE_MS + 10);
  }
  assert.equal(r.judged.length, CHECKS_PER_HOUR);
  r.listen.stop();
});

test('something funny is said only now and then', async () => {
  const r = rig();
  r.answer = { say: 'comment', about: 'he called the printer a war criminal' };
  r.listen.start();
  r.them.say('you know what?');
  await wait(r, ANSWER_GRACE_MS + 10);
  r.them.say('you know what again?');
  await wait(r, 21_000);
  assert.equal(r.judged.length, 2);
  assert.equal(r.said.length, 1);
  r.listen.stop();
});

test('what she says about the call is passed to later checks, so she does not repeat it', async () => {
  const r = rig();
  r.listen.start();
  r.them.say('tony you there?');
  await wait(r, ANSWER_GRACE_MS + 10);
  r.them.say('tony??');
  await wait(r, ANSWER_GRACE_MS + 30_000);
  const last = r.judged[r.judged.length - 1] as { recent: string[] };
  assert.deepEqual(last.recent, ['Jake asked if you are coming Saturday']);
  r.listen.stop();
});

// --- what she knows of the call, and notes --------------------------------------------------

test('while listening, her prompt has the last of the call; after, nothing', () => {
  const r = rig();
  r.listen.start();
  r.them.say('the deadline moved to friday');
  assert.match(r.listen.context(), /Others on the call: the deadline moved to friday/);
  r.listen.stop();
  assert.equal(r.listen.context(), '');
});

test('a long enough call leaves notes in the folder when listening stops', async () => {
  const r = rig();
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say('we agreed the launch is on the fifteenth and Sam owns the slides');
  await wait(r, 3 * 60_000);
  r.listen.stop();
  await settle();
  const files = readdirSync(r.folder).sort();
  assert.equal(files.length, 2);
  assert.match(readFileSync(path.join(r.folder, files[0]!), 'utf8'), /notes on 20 lines/);
  assert.equal(r.views[r.views.length - 1]!.notes, 'saved');
});

test('the whole call is saved word for word next to the notes', async () => {
  const r = rig();
  r.listen.start();
  r.them.say('first thing said on the call, about the budget for next year');
  for (let i = 0; i < 300; i += 1) r.them.say(`line ${i} of a very long call that goes on and on`);
  r.you.say('sounds good to me');
  await wait(r, 3 * 60_000);
  const startedAt = 1_000_000;
  r.listen.stop();
  await settle();
  const transcript = readFileSync(path.join(r.folder, transcriptFileName(startedAt)), 'utf8');
  // Nothing dropped, however long: the first line is still there.
  assert.match(transcript, /Call:\*\* first thing said on the call/);
  assert.match(transcript, /line 299 of a very long call/);
  assert.match(transcript, /Tony:\*\* sounds good to me/);
});

test('a short call, or notes switched off, leaves none', async () => {
  const short = rig();
  short.listen.start();
  short.them.say('hey');
  await wait(short, 10_000);
  short.listen.stop();
  await settle();
  assert.equal(readdirSync(short.folder).length, 0);

  const off = rig({ notesWanted: false });
  off.listen.start();
  for (let i = 0; i < 20; i += 1) off.them.say('a long meeting about many important things indeed');
  await wait(off, 3 * 60_000);
  off.listen.stop();
  await settle();
  assert.equal(readdirSync(off.folder).length, 0);
});

test('nothing is heard once listening stops', () => {
  const r = rig();
  r.listen.start();
  r.listen.stop();
  assert.equal(r.them.listener, null);
  assert.equal(r.you.listener, null);
});

// --- her face while she listens ---------------------------------------------------------------

test('laughing on the call makes her smile; surprise, bad news and a win have their own faces', () => {
  assert.equal(reactionTo('hahaha dude no', ''), 'happy');
  assert.equal(reactionTo('no way he actually did that', ''), 'surprised');
  assert.equal(reactionTo('my grandpa passed away last week', ''), 'concerned');
  assert.equal(reactionTo("LET'S GOOO we won", ''), 'excited');
  assert.equal(reactionTo('tony what do you think', 'Tony'), 'curious');
  assert.equal(reactionTo('the meeting is at three', 'Tony'), null);
});

test('a reaction shows for a moment, then she goes back to the mood of the call', async () => {
  const r = rig();
  r.answer = { say: 'none', about: '', mood: 'playful' };
  r.listen.start();
  r.them.say('haha that is so dumb');
  assert.deepEqual(r.moods, ['happy']);
  await wait(r, REACTION_MS + 10);
  assert.deepEqual(r.moods, ['happy', 'neutral']);
  r.them.say('anyone want pizza?');
  await wait(r, ANSWER_GRACE_MS + 10);
  // The check said the call is playful: that is her face between reactions now.
  assert.equal(r.moods[r.moods.length - 1], 'playful');
  r.listen.stop();
  assert.equal(r.moods[r.moods.length - 1], 'neutral');
});

test('reactions are not faster than her face can follow', () => {
  const r = rig();
  r.listen.start();
  r.them.say('haha');
  r.them.say('no way');
  assert.deepEqual(r.moods, ['happy']);
  r.listen.stop();
});

test('the call is summarised as it goes, and she has the summary in her prompt', async () => {
  const r = rig();
  r.listen.start();
  const line = 'we went over the roadmap and the hiring plan in some detail. ';
  for (let said = 0; said < SUMMARY_PART_CHARS; said += line.length) r.them.say(line);
  await settle();
  assert.equal(r.notes.length, 1);
  r.them.say('ok so what about friday');
  const context = r.listen.context();
  assert.match(context, /running notes on the call so far:\nnotes on \d+ lines/);
  assert.match(context, /Others on the call: ok so what about friday/);
  // The next stretch is folded into the summary so far.
  for (let said = 0; said < SUMMARY_PART_CHARS; said += line.length) r.them.say(line);
  await settle();
  assert.match(r.notes[1]!, /\+ earlier$/);
  r.listen.stop();
});

test('pressed for room, her running notes give way before the last words said, and the newest words go last', async () => {
  const r = rig();
  r.listen.start();
  const line = 'we went over the roadmap and the hiring plan in some detail. ';
  for (let said = 0; said < SUMMARY_PART_CHARS; said += line.length) r.them.say(line);
  await settle();
  r.them.say('ok so what about friday');
  const section = r.mind.sections().find((one) => one.name === 'call')!;
  const wordsIn = (text: string) => text.split('Others on the call:').length - 1;
  assert.match(section.text, /running notes/);
  assert.ok(section.floor! < section.text.length);

  // A little less room: so little of the notes would be left that they go with their heading; every word stays.
  const less = section.shorten!(section.text.length - 5);
  assert.ok(less.length <= section.text.length - 5);
  assert.doesNotMatch(less, /running notes/);
  assert.equal(wordsIn(less), wordsIn(section.text));

  // Down to the least worth having: fewer of the last words, the newest kept, and still told what it is.
  const least = section.shorten!(section.floor!);
  assert.ok(least.length <= section.floor!, `${least.length} is over ${section.floor}`);
  assert.match(least, /^\[Listening in\]/);
  assert.match(least, /ok so what about friday$/);
  assert.ok(wordsIn(least) > 0 && wordsIn(least) < wordsIn(less));

  // With no room for any words, only what it is.
  assert.equal(wordsIn(section.shorten!(10)), 0);
  r.listen.stop();
});

test('a long summary is told in less before any of the last words go', async () => {
  const r = rig();
  r.listen.start();
  const line = 'we went over the roadmap and the hiring plan in some detail. ';
  for (let said = 0; said < SUMMARY_PART_CHARS; said += line.length) r.them.say(line);
  await settle();
  r.them.say('ok so what about friday');
  // Stand in for notes of a long call.
  (r.mind.call as unknown as { deps: { notes: { call: { earlierNotes: string } } } }).deps.notes.call.earlierNotes = 'decided: ship on friday. '.repeat(100);
  const section = r.mind.sections().find((one) => one.name === 'call')!;
  const wordsIn = (text: string) => text.split('Others on the call:').length - 1;
  const less = section.shorten!(section.text.length - 1000);
  assert.equal(less.length, section.text.length - 1000);
  assert.match(less, /running notes on the call so far:\ndecided: ship on friday\./);
  assert.equal(wordsIn(less), wordsIn(section.text));
  r.listen.stop();
});

test('with notes switched off she still keeps the summary, but nothing is saved', async () => {
  const r = rig({ notesWanted: false });
  r.listen.start();
  for (let i = 0; i < 20; i += 1) {
    r.them.say('x'.repeat(1000));
    await wait(r, 10_000);
  }
  assert.ok(r.notes.length >= 3);
  assert.match(r.listen.context(), /running notes/);
  r.listen.stop();
  await settle();
  assert.equal(readdirSync(r.folder).length, 0);
});

// --- after the call -------------------------------------------------------------------------------

test('a long enough call is remembered in her account, notes on or off, once everything is saved', async () => {
  for (const notesWanted of [true, false]) {
    const r = rig({ notesWanted });
    r.listen.start();
    for (let i = 0; i < 20; i += 1) r.them.say('we agreed the launch is on the fifteenth and Sam owns the slides');
    await wait(r, 3 * 60_000);
    await r.listen.stop();
    assert.equal(r.remembered.length, 1);
    assert.equal(r.remembered[0]!.brief, 'brief of notes on 20 lines');
    assert.equal(r.remembered[0]!.startedAt, 1_000_000);
    assert.ok(r.remembered[0]!.endedAt > r.remembered[0]!.startedAt);
  }
});

/** A promise the test settles by hand, to hold back one answer of the notes provider. */
function gate(): { held: Promise<void>; open: () => void } {
  let open = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { held, open };
}

const agreed = 'we agreed the launch is on the fifteenth and Sam owns the slides';

test('a call started while the notes of the one before are still being written keeps its own notes', async () => {
  const r = rig();
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say(agreed);
  await wait(r, 3 * 60_000);
  // The first call's notes are slow: their own AI can take minutes over them.
  const slow = gate();
  r.held.push(slow.held);
  const first = r.listen.stop();
  await settle();
  assert.equal(r.remembered.length, 0);

  r.listen.start();
  const line = 'the second call is about the hiring plan and nothing else at all. ';
  for (let said = 0; said < SUMMARY_PART_CHARS; said += line.length) r.them.say(line);
  await wait(r, 3 * 60_000);
  r.them.say('so who do we hire first');
  const running = () => /running notes on the call so far:\n(notes on \d+ lines)/.exec(r.listen.context())?.[1];
  const second = running();
  assert.ok(second, 'the second call has its own running notes');

  // The first call's notes arrive in the middle of the second.
  slow.open();
  await first;
  assert.deepEqual(r.remembered.map((m) => m.brief), ['brief of notes on 20 lines']);
  assert.equal(r.remembered[0]!.startedAt, 1_000_000);
  // The second call still has its notes, and only its own.
  assert.equal(running(), second);
  assert.doesNotMatch(r.listen.context(), /notes on 20 lines/);

  await r.listen.stop();
  assert.equal(r.remembered.length, 2);
  assert.match(r.remembered[1]!.brief, /^brief of notes on \d+ lines \+ earlier$/);
  assert.ok(r.remembered[1]!.startedAt > r.remembered[0]!.endedAt - 1);
  // Each call left its own notes file.
  assert.equal(readdirSync(r.folder).filter((file) => file.endsWith('call notes.md')).length, 2);
});

test('her memory of a call goes to whoever it was a call of, not to whoever is signed in when its notes are done', async () => {
  const r = rig();
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say(agreed);
  await wait(r, 3 * 60_000);
  const slow = gate();
  r.held.push(slow.held);
  const stopped = r.listen.stop();
  await settle();
  // They sign out and someone else signs in before the notes are written.
  r.account = 'sam';
  slow.open();
  await stopped;
  assert.equal(r.remembered.length, 0);
  // The notes file is still written: it is on this computer, not in an account.
  assert.equal(readdirSync(r.folder).filter((file) => file.endsWith('call notes.md')).length, 1);

  // The next call is the new person's, and is remembered as theirs.
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say(agreed);
  await wait(r, 3 * 60_000);
  await r.listen.stop();
  assert.deepEqual(r.remembered.map((m) => m.account), ['sam']);
});

test('a call whose account has signed out is not sent to the server as whoever is signed in now', async () => {
  const r = rig();
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say(agreed);
  await wait(r, 3 * 60_000);
  // They sign out and someone else signs in while the call is still being listened to.
  r.account = 'sam';
  await r.listen.stop();
  // None of their own tools are on this computer (the rig), so the only
  // way to note it would be the server, as Sam: it is not asked.
  assert.deepEqual(r.notes, []);
  assert.equal(r.remembered.length, 0);
  // What was said is still on this computer.
  assert.equal(readdirSync(r.folder).filter((file) => file.endsWith('call transcript.md')).length, 1);
  assert.equal(r.views[r.views.length - 1]!.notes, 'failed');
});

test('when their own tool fails after they have signed out, the call is not handed to the server as the next person', async () => {
  const r = rig();
  // Their own tool is asked first, takes its time, and then fails.
  const slow = gate();
  r.local = async () => {
    await slow.held;
    throw new Error('the tool gave up');
  };
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say(agreed);
  await wait(r, 3 * 60_000);
  const stopped = r.listen.stop();
  await settle();
  // While it works, they sign out and someone else signs in.
  r.account = 'sam';
  slow.open();
  await stopped;
  assert.deepEqual(r.notes, [], 'the server, which would answer as Sam, is not asked');
  assert.equal(r.remembered.length, 0);
  assert.equal(readdirSync(r.folder).filter((file) => file.endsWith('call transcript.md')).length, 1);
});

test('when their own tool fails and they are still signed in, the server notes the call for them', async () => {
  const r = rig();
  r.local = async () => {
    throw new Error('the tool gave up');
  };
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say(agreed);
  await wait(r, 3 * 60_000);
  await r.listen.stop();
  assert.equal(r.notes.length, 1);
  assert.deepEqual(r.remembered.map((m) => m.account), ['tony']);
});

test('a call nobody was signed in for is not remembered, even if someone signs in before it ends', async () => {
  const r = rig();
  r.account = '';
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say(agreed);
  await wait(r, 3 * 60_000);
  r.account = 'tony';
  await r.listen.stop();
  assert.deepEqual(r.remembered, []);
});

test('the notes of an earlier call, done late, do not replace what the view says of a newer call', async () => {
  const r = rig();
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say(agreed);
  await wait(r, 3 * 60_000);
  const slow = gate();
  r.held.push(slow.held);
  const first = r.listen.stop();
  await settle();
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say(agreed);
  await wait(r, 3 * 60_000);
  await r.listen.stop();
  const newer = r.views[r.views.length - 1]!;
  assert.equal(newer.notes, 'saved');
  slow.open();
  await first;
  const last = r.views[r.views.length - 1]!;
  assert.deepEqual([last.notes, last.notesPath], [newer.notes, newer.notesPath]);
});

test('a short call is not remembered', async () => {
  const r = rig();
  r.listen.start();
  r.them.say('hey');
  await wait(r, 10_000);
  await r.listen.stop();
  assert.deepEqual(r.remembered, []);
});

test('with notes on, the transcript is on disk during the call, not only at the end', async () => {
  const r = rig();
  r.listen.start();
  for (let i = 0; i < 20; i += 1) r.them.say('a long meeting about many important things indeed');
  await wait(r, 3 * 60_000);
  // Still listening: a crash now would leave this.
  assert.match(readFileSync(path.join(r.folder, transcriptFileName(1_000_000)), 'utf8'), /many important things/);
  await r.listen.stop();
});

// --- who said it -----------------------------------------------------------------------------------

const voice = (n: number) => Float32Array.of(n);

test('with voices told apart, checks, her prompt and the transcript say who', async () => {
  const names = { 1: 'Jake' } as Record<number, string>;
  const r = rig({ voices: voicesFake(names) });
  r.listen.start();
  r.them.say('you in tonight?', voice(1));
  r.them.say('lol', voice(0));
  r.them.say('bring snacks', voice(2));
  assert.match(r.listen.context(), /Jake: you in tonight\?/);
  assert.match(r.listen.context(), /Others on the call: lol/);
  assert.match(r.listen.context(), /Voice 2: bring snacks/);
  await wait(r, ANSWER_GRACE_MS + 10);
  const lines = (r.judged[0] as { lines: { text: string; speaker?: string }[] }).lines;
  assert.deepEqual(
    lines.map((l) => l.speaker ?? ''),
    ['Jake', '', 'Voice 2'],
  );
  // Named after the fact: earlier lines take the name too.
  names[2] = 'Sam';
  for (let i = 0; i < 20; i += 1) r.them.say('a long meeting about many important things indeed', voice(2));
  await wait(r, 3 * 60_000);
  await r.listen.stop();
  const transcript = readFileSync(path.join(r.folder, transcriptFileName(1_000_000)), 'utf8');
  assert.match(transcript, /Jake:\*\* you in tonight/);
  assert.match(transcript, /Sam:\*\* bring snacks/);
  assert.match(transcript, /Call:\*\* lol/);
});

test('each call starts its voices afresh', () => {
  const fake = voicesFake();
  const r = rig({ voices: fake });
  r.listen.start();
  r.listen.stop();
  r.listen.start();
  assert.equal(fake.calls, 2);
  r.listen.stop();
});

// --- a line to her that the name check missed ------------------------------------------------

test('a line of theirs that live talk missed, but was to her, is answered', async () => {
  const r = rig();
  r.listen.start();
  r.listen.talkLine('agent', 'Saturday works for me.');
  await wait(r, 3_000);
  r.answer = { say: 'answer', about: 'asked what she thinks' };
  r.you.say('what do you think about that');
  await wait(r, 2_000);
  const lines = (r.judged[0] as { lines: { who: string; text: string }[] }).lines;
  assert.deepEqual(
    lines.map((l) => l.who),
    ['her', 'you'],
  );
  assert.equal(r.late, 1);
  assert.match(r.said[0]!, /"what do you think about that"/);
  r.listen.stop();
});

test('her line of live talk, told again as it grows, is kept once: each sentence as it is said', async () => {
  const r = rig();
  r.listen.start();
  r.listen.talkLine('agent', 'Saturday works for me.', 'talk-1-her-2');
  r.listen.talkLine('agent', 'Saturday works for me. What time?', 'talk-1-her-2');
  // The same again changes nothing, and her next line starts afresh.
  r.listen.talkLine('agent', 'Saturday works for me. What time?', 'talk-1-her-2');
  r.listen.talkLine('agent', 'See you then.', 'talk-1-her-3');
  await wait(r, 3_000);
  r.answer = { say: 'answer', about: 'asked what she thinks' };
  r.you.say('what do you think about that');
  await wait(r, 2_000);
  const lines = (r.judged[0] as { lines: { who: string; text: string }[] }).lines;
  assert.deepEqual(
    lines.filter((l) => l.who === 'her').map((l) => l.text),
    ['Saturday works for me.', 'What time?', 'See you then.'],
  );
  r.listen.stop();
});

test('a line live talk already took as hers is not checked again', async () => {
  const r = rig();
  r.listen.start();
  r.you.say('nova what time is it?');
  r.listen.talkLine('user', 'nova what time is it?');
  await wait(r, 2_000);
  assert.equal(r.judged.length, 0);
  r.listen.stop();
});

test('talking to friends, with nothing that sounds like her, is not checked', async () => {
  const r = rig();
  r.listen.start();
  r.you.say('push mid, I am going top');
  await wait(r, 2_000);
  assert.equal(r.judged.length, 0);
  r.listen.stop();
});

test('her name heard badly asks for a check', async () => {
  const r = rig();
  r.listen.start();
  r.answer = { say: 'none', about: '' };
  r.you.say('hey no of a can you look at this');
  await wait(r, 2_000);
  assert.equal(r.judged.length, 1);
  assert.equal(r.said.length, 0);
  r.listen.stop();
});

test('a general question on the mic without her name stays quiet while listening in', async () => {
  const r = rig();
  r.listen.start();
  r.answer = { say: 'answer', about: 'asked a question' };
  r.you.say('wait should I buy this minion?');
  await wait(r, 2_000);
  assert.equal(r.judged.length, 0);
  assert.equal(r.said.length, 0);
  r.listen.stop();
});

test('a routine or asked check returning answer does not hijack casual mic lines', async () => {
  const r = rig();
  r.listen.start();
  r.answer = { say: 'answer', about: 'talking on mic' };
  r.you.say('yeah I am buying the triple now');
  r.them.say('nice play dude?');
  await wait(r, ANSWER_GRACE_MS + 10);
  assert.equal(r.judged.length, 1);
  assert.equal(r.said.length, 0);
  r.listen.stop();
});

test('once someone else on the call speaks after her, a follow-up without her name is not checked', async () => {
  const r = rig();
  r.listen.start();
  r.listen.talkLine('agent', 'Saturday works for me.');
  await wait(r, 1_000);
  r.them.say('cool see you then');
  await wait(r, 1_000);
  r.you.say('sounds good to me');
  await wait(r, 2_000);
  assert.equal(r.judged.length, 0);
  assert.equal(r.said.length, 0);
  r.listen.stop();
});

test('when Focus Mode is active, a name-addressed mic line routes to answerFocus instead of general chat', async () => {
  const focusHeard: string[] = [];
  const r = rig({
    answerFocus: async (words) => {
      focusHeard.push(words);
      return 'Level to 3 here!';
    },
  });
  r.listen.start();
  r.answer = { say: 'answer', about: 'asked Nova about the game' };
  r.you.say('hey Nova should I level here?');
  await wait(r, 2_000);
  assert.deepEqual(focusHeard, ['hey Nova should I level here?']);
  assert.equal(r.said.length, 0);
  r.listen.stop();
});


