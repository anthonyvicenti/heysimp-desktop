import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';

import { ANSWER_GRACE_MS } from '../../src/main/mind/attention';
import { Mind, type MindDeps } from '../../src/main/mind/mind';
import { type AiSettings, type Choice, DEFAULT_AI, type Server } from '../../src/main/mind/providers';
import {
  asksToStopWatching,
  asksToWatch,
  CHANGED,
  difference,
  LOOK_GAP_MS,
  LOOKS_PER_HOUR,
  ScreenSense,
  TICK_MS,
  toolNamed,
  WATCH_MAX_MS,
  type WatchView,
} from '../../src/main/mind/screenSense';
import type { Moment } from '../../src/main/mind/timeline';

// --- what they say ----------------------------------------------------------------------------

test('asking her to watch is told from asking her to look once', () => {
  for (const said of ['watch me play league and tell me what you think', 'can you watch my screen for a bit', 'keep an eye on my screen', 'Nova, watch my game']) {
    assert.equal(asksToWatch(said), true, said);
  }
  for (const said of ['look at my screen', 'did you watch the game last night', 'I watched a movie']) {
    assert.equal(asksToWatch(said), false, said);
  }
});

test('asking her to stop watching', () => {
  assert.equal(asksToStopWatching('ok stop watching'), true);
  assert.equal(asksToStopWatching('you can stop looking now'), true);
  assert.equal(asksToStopWatching('stop the music'), false);
});

test('the provider they name is used', () => {
  assert.equal(toolNamed('watch me play with heysimp'), 'server');
  assert.equal(toolNamed('use ollama to watch my screen'), 'custom');
  assert.equal(toolNamed('watch me play locally'), 'custom');
  assert.equal(toolNamed('watch me play'), null);
});

test('pictures that barely differ are the same screen', () => {
  const a = new Uint8Array(576).fill(100);
  const b = a.map((x, i) => (i % 10 === 0 ? x + 20 : x));
  assert.ok(difference(a, b) < CHANGED);
  assert.ok(difference(a, new Uint8Array(576).fill(160)) >= CHANGED);
  assert.equal(difference(null, a), 255);
});

// --- the sense on its own --------------------------------------------------------------------------

let clock = 0;
beforeEach(() => {
  clock = 1_000_000;
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
});
afterEach(() => mock.timers.reset());

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));
}

async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= TICK_MS) {
    const step = Math.min(TICK_MS, left);
    clock += step;
    mock.timers.tick(step);
    await settle();
  }
}

function sense(answers: (string | Error)[], screens: () => number = () => 100) {
  const r = {
    /** How many times the picture itself was made (a JPEG), and how many times the screen was captured. */
    encoded: 0,
    captured: 0,
    pictures: [] as string[],
    looks: [] as { watching: string; earlier: string[] }[],
    moments: [] as Moment[],
    first: [] as string[],
    stopped: [] as string[],
    views: [] as WatchView[],
    sense: null as unknown as ScreenSense,
  };
  r.sense = new ScreenSense({
    capture: async () => {
      r.captured += 1;
      const shade = screens();
      return {
        tiny: new Uint8Array(576).fill(shade),
        jpeg: () => {
          r.encoded += 1;
          return Buffer.from(`jpeg of ${shade}`);
        },
      };
    },
    describe: async (jpeg, watching, earlier) => {
      r.pictures.push(jpeg.toString());
      r.looks.push({ watching, earlier });
      const answer = answers.shift() ?? 'the same screen';
      if (answer instanceof Error) throw answer;
      return { text: answer, by: 'Codex' };
    },
    onMoment: (m) => r.moments.push(m),
    onFirstLook: (seen) => r.first.push(seen),
    onStopped: (note) => r.stopped.push(note),
    onView: (v) => r.views.push(v),
    now: () => clock,
  });
  return r;
}

test('she looks at once, with what they asked, and the badge shows where the looks run', async () => {
  const r = sense(['League, champion select']);
  r.sense.start('watch me play league and tell me what you think', 'Codex');
  await settle();
  assert.equal(r.looks.length, 1);
  assert.equal(r.looks[0]!.watching, 'watch me play league and tell me what you think');
  assert.deepEqual(r.first, ['League, champion select']);
  assert.deepEqual(r.views.at(-1), { on: true, tool: 'Codex', looking: false });
  const section = r.sense.section()!;
  assert.match(section.text, /champion select/);
  // Short: told whole for as long as anything else can be told in less.
  assert.deepEqual([section.name, section.floor], ['screen', section.text.length]);
  r.sense.stop();
});

test('an unchanged screen is not looked at again until a while has passed', async () => {
  const r = sense([]);
  r.sense.start('watch my screen', 'Codex');
  await settle();
  await pass(2 * 60_000);
  assert.equal(r.looks.length, 1);
  await pass(90_000);
  assert.equal(r.looks.length, 2);
  r.sense.stop();
});

test('a changing screen is looked at every half minute, each look a moment with the earlier ones passed on', async () => {
  let shade = 0;
  const r = sense(
    Array.from({ length: 20 }, (_, i) => `fight ${i}`),
    () => (shade += 40) % 250,
  );
  r.sense.start('watch me play', 'Codex');
  await settle();
  await pass(3 * 60_000);
  assert.ok(r.looks.length >= 6 && r.looks.length <= 1 + (3 * 60_000) / LOOK_GAP_MS, `${r.looks.length} looks`);
  assert.equal(r.moments.length, r.looks.length - 1);
  assert.equal(r.moments[0]!.who, 'screen');
  assert.deepEqual(r.looks[2]!.earlier, ['fight 0', 'fight 1']);
  r.sense.stop();
});

test('the picture is made only when the screen is worth a look: an unchanged screen is compared and nothing more', async () => {
  const r = sense([]);
  r.sense.start('watch my screen', 'Codex');
  await settle();
  assert.equal(r.encoded, 1);
  await pass(2 * 60_000);
  // Compared every tick once a look may be due, and each time found the same.
  assert.ok(r.captured >= 8, `${r.captured} captures`);
  assert.equal(r.encoded, 1);
  assert.equal(r.looks.length, 1);
  // With nothing changing, the look that is still due after a while makes its picture.
  await pass(90_000);
  assert.equal(r.encoded, 2);
  assert.equal(r.looks.length, 2);
  r.sense.stop();
});

test('a screen that changed enough has its picture made, once, and that picture is the one looked at', async () => {
  let shade = 100;
  const r = sense([], () => shade);
  r.sense.start('watch my screen', 'Codex');
  await settle();
  await pass(LOOK_GAP_MS + TICK_MS);
  assert.equal(r.encoded, 1);
  // Just under what counts as changed: still no picture.
  shade = 100 + CHANGED - 1;
  await pass(LOOK_GAP_MS);
  assert.equal(r.encoded, 1);
  // Changed by exactly that much: looked at.
  shade = 100 + CHANGED;
  await pass(TICK_MS);
  assert.equal(r.encoded, 2);
  assert.deepEqual(r.pictures, ['jpeg of 100', `jpeg of ${100 + CHANGED}`]);
  r.sense.stop();
});

test('a picture that cannot be made is no look, and the watch goes on', async () => {
  let broken = true;
  let made = 0;
  const looks: string[] = [];
  const watch = new ScreenSense({
    capture: async () => ({
      tiny: new Uint8Array(576).fill(100),
      jpeg: () => {
        if (broken) throw new Error('no picture');
        made += 1;
        return Buffer.from('jpeg');
      },
    }),
    describe: async (jpeg) => {
      looks.push(jpeg.toString());
      return { text: 'a screen', by: 'Codex' };
    },
    onMoment: () => undefined,
    onFirstLook: () => undefined,
    onStopped: () => undefined,
    onView: () => undefined,
    now: () => clock,
  });
  watch.start('watch my screen', 'Codex');
  await settle();
  assert.equal(looks.length, 0);
  assert.equal(watch.active, true);
  broken = false;
  await pass(TICK_MS);
  assert.deepEqual([made, looks.length], [1, 1]);
  watch.stop();
});

test('a tool that is not signed in stops the watch at once, with why', async () => {
  const r = sense([new Error("Codex isn't signed in on this computer")]);
  r.sense.start('watch me play', 'Codex');
  await settle();
  assert.equal(r.sense.active, false);
  assert.match(r.stopped[0]!, /isn't signed in/);
});

test('after an hour she stops by herself and says so', async () => {
  let shade = 0;
  const r = sense([], () => (shade += 40) % 250);
  r.sense.start('watch me play', 'Codex');
  await settle();
  await pass(WATCH_MAX_MS + TICK_MS);
  assert.equal(r.sense.active, false);
  assert.match(r.stopped.at(-1)!, /for an hour/);
});

// --- with the rest of her mind -------------------------------------------------------------------

function mindRig(
  ai: Partial<AiSettings> = {},
  local: { tool: 'custom'; name: string } | null = { tool: 'custom', name: 'ollama' },
  overrides: Partial<MindDeps> = {},
) {
  let shade = 0;
  const r = {
    said: [] as string[],
    judged: [] as { asks?: string[]; lines: { who: string; text: string }[] }[],
    answer: { say: 'comment', about: 'nice triple kill', mood: 'excited' } as { say: string; about: string; mood?: string },
    lookedBy: [] as string[],
    chosen: [] as string[],
    settings: { ...DEFAULT_AI, custom: local ? 'ollama run llava {image}' : '', ...ai } as AiSettings,
    mind: null as unknown as Mind,
  };
  const server = {
    listenJudge: async (request: never) => {
      r.judged.push(request);
      return r.answer;
    },
    listenNotes: async () => 'notes',
    listenBrief: async () => 'brief',
    look: async () => {
      r.lookedBy.push('server');
      return 'a screen, seen by HeySimp';
    },
  };
  let looks = 0;
  r.mind = new Mind({
    ai: {
      settings: () => r.settings,
      server: () => server,
      find: (tool) =>
        local && tool === local.tool
          ? {
              tool,
              name: local.name,
              run: async () => {
                r.lookedBy.push(local.name);
                looks += 1;
                return `League fight ${looks}`;
              },
            }
          : null,
    },
    name: () => 'Tony',
    character: () => 'Nova',
    say: async (note) => {
      r.said.push(note);
      return 'ok';
    },
    mood: () => undefined,
    call: { them: { setListener() {}, hear() {} } as never, you: { setListener() {}, hear() {} } as never, herVoice: () => false },
    notes: { notesWanted: () => false, notesFolder: () => '/nowhere', owner: () => ({ present: () => true, remember: async () => undefined }) },
    capture: async () => ({ jpeg: () => Buffer.from('jpeg'), tiny: new Uint8Array(576).fill((shade += 40) % 250) }),
    onListenView: () => undefined,
    onWatchView: () => undefined,
    now: () => clock,
    ...overrides,
  });
  return r;
}

test('watching: their local command looks, she gives a first take, then attention decides on each new look', async () => {
  const r = mindRig();
  assert.equal(await r.mind.watch('watch me play league and tell me what you think', null, () => undefined), 'ollama');
  await settle();
  assert.match(r.said[0]!, /first reaction/);
  assert.match(r.said[0]!, /League fight 1/);
  await pass(LOOK_GAP_MS);
  assert.equal(r.judged.length, 1);
  assert.deepEqual(r.judged[0]!.asks, ['watch me play league and tell me what you think']);
  assert.ok(r.judged[0]!.lines.some((l) => l.who === 'screen' && l.text === 'League fight 2'));
  assert.match(r.said[1]!, /nice triple kill/);
  assert.deepEqual(r.lookedBy, ['ollama', 'ollama']);
  r.mind.stopWatching();
});

test('watching: comments come at most once a minute, and no check is asked for one that would not be said', async () => {
  const r = mindRig();
  await r.mind.watch('watch me play', null, () => undefined);
  await settle();
  await pass(5 * 60_000);
  const comments = r.said.length - 1;
  assert.ok(comments >= 3 && comments <= 6, `${comments} comments`);
  assert.ok(r.judged.length <= comments + 1, `${r.judged.length} checks for ${comments} comments`);
  r.mind.stopWatching();
});

test('watching never sends pictures to the server unless they chose it', async () => {
  const none = mindRig({}, null);
  assert.equal(await none.mind.watch('watch me play', null, () => undefined), '');
  const chosen = mindRig({ vision: 'server' }, null);
  assert.equal(await chosen.mind.watch('watch me play', null, () => undefined), 'HeySimp');
  await settle();
  assert.deepEqual(chosen.lookedBy, ['server']);
  chosen.mind.stopWatching();
});

test('"watch locally" chooses their local command when configured, and refuses if missing', async () => {
  const missing = mindRig({}, null);
  const choseMissing: Choice[] = [];
  assert.equal(await missing.mind.watch('watch me locally', 'custom', (c) => choseMissing.push(c)), '');
  assert.equal(choseMissing.length, 0);

  const r = mindRig({}, { tool: 'custom', name: 'ollama' });
  const chose: Choice[] = [];
  assert.equal(
    await r.mind.watch('watch me locally', 'custom', (c) => {
      chose.push(c);
      r.settings = { ...r.settings, vision: c };
    }),
    'ollama',
  );
  assert.deepEqual(chose, ['custom']);
  r.mind.stopWatching();
});

test('watch() awaits pending async tool discovery instead of returning unavailable', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const settings = { ...DEFAULT_AI, custom: 'ollama run llava {image}' };
  const mind = new Mind({
    ai: {
      settings: () => settings,
      server: () => null,
      findAsync: async (tool) => {
        await gate;
        return tool === 'custom' ? { tool: 'custom', name: 'ollama', run: async () => 'saw lobby' } : null;
      },
    },
    name: () => 'Tony',
    character: () => 'Nova',
    say: async () => 'ok',
    mood: () => undefined,
    call: { them: { setListener() {}, hear() {} } as never, you: { setListener() {}, hear() {} } as never, herVoice: () => false },
    notes: { notesWanted: () => false, notesFolder: () => '', owner: () => ({ present: () => true, remember: async () => undefined }) },
    capture: async () => ({ jpeg: () => Buffer.from('jpeg'), tiny: new Uint8Array(576).fill(10) }),
    onListenView: () => undefined,
    onWatchView: () => undefined,
    now: () => clock,
  });
  // Before discovery resolves, watch() waits for it rather than immediately returning ''.
  const pending = mind.watch('watch my screen', null, () => undefined);
  release();
  assert.equal(await pending, 'ollama');
  mind.stopWatching();
});

test('pending watch() cancelled by stopWatching() or account switch never starts capture', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let currentAccount = 'account-a';
  let captures = 0;
  let chose = 0;
  const settings = { ...DEFAULT_AI, custom: 'ollama run llava {image}' };
  const makeMind = () =>
    new Mind({
      ai: {
        settings: () => settings,
        server: () => null,
        findAsync: async (tool) => {
          await gate;
          return tool === 'custom' ? { tool: 'custom', name: 'ollama', run: async () => 'saw screen' } : null;
        },
      },
      name: () => 'Tony',
      character: () => 'Nova',
      say: async () => 'ok',
      mood: () => undefined,
      call: { them: { setListener() {}, hear() {} } as never, you: { setListener() {}, hear() {} } as never, herVoice: () => false },
      notes: {
        notesWanted: () => false,
        notesFolder: () => '',
        owner: () => {
          const captured = currentAccount;
          return { present: () => currentAccount === captured, remember: async () => undefined };
        },
      },
      capture: async () => {
        captures += 1;
        return { jpeg: () => Buffer.from('jpeg'), tiny: new Uint8Array(576).fill(10) };
      },
      onListenView: () => undefined,
      onWatchView: () => undefined,
      now: () => clock,
    });

  // Case 1: stopWatching() while discovery is pending.
  const m1 = makeMind();
  const p1 = m1.watch('watch me', 'custom', () => {
    chose += 1;
  });
  m1.stopWatching();

  // Case 2: account switches while discovery is pending.
  const m2 = makeMind();
  const p2 = m2.watch('watch me', 'custom', () => {
    chose += 1;
  });
  currentAccount = 'account-b';
  m2.resetAccount();

  release();
  assert.equal(await p1, '');
  assert.equal(await p2, '');
  await settle();
  assert.equal(m1.screen.active, false);
  assert.equal(m2.screen.active, false);
  assert.equal(captures, 0);
  assert.equal(chose, 0);
});

test('resetAccount() clears account A screen descriptions from timeline and voice history before account B attention runs', async () => {
  const r = mindRig();
  await r.mind.watch('watch me play', null, () => undefined);
  await settle();
  assert.ok(r.mind.timeline.all().some((m) => m.who === 'screen' && m.text.includes('League fight 1')));
  assert.ok(r.mind.voice.recent().some((s) => s.includes('League fight 1')));

  r.mind.stopWatching();
  // Account switches from A to B: resetAccount clears timeline, voice history and pending work.
  r.mind.resetAccount();
  assert.deepEqual(r.mind.timeline.all(), []);
  assert.deepEqual(r.mind.voice.recent(), []);
});

function hold<T>() {
  let release!: (value: T) => void;
  const waiting = new Promise<T>((resolve) => { release = resolve; });
  return { waiting, release };
}

function fakeServer(overrides: Partial<Server> = {}): Server {
  return {
    listenJudge: async () => ({ say: 'none', about: '' }),
    listenNotes: async () => '',
    listenBrief: async () => '',
    look: async () => 'current observation',
    ...overrides,
  };
}

test('a failed local check never reaches the next account and cannot unlock its pending check', async () => {
  const old = hold<void>();
  const current = hold<void>();
  const firstCore = {};
  let core = firstCore;
  let localSignal: AbortSignal | undefined;
  let leaked = 0;
  let checked = 0;
  const moods: string[] = [];
  const r = mindRig({}, null, {
    ai: {
      settings: () => ({ ...DEFAULT_AI, custom: 'ollama run llava {image}', vision: 'server', attention: core === firstCore ? 'auto' : 'server' }),
      server: () => {
        const owner = core;
        return fakeServer({
          look: async () => owner === firstCore ? 'old-observation' : 'current-observation',
          listenJudge: async (request) => {
            if (/old-/.test(JSON.stringify(request))) leaked += 1;
            else if (++checked === 1) await current.waiting;
            return { say: 'none', about: '', mood: 'happy' };
          },
        });
      },
      find: (tool) => tool === 'custom' ? {
        tool, name: 'ollama',
        run: async (_prompt, options) => {
          localSignal = options?.signal;
          await old.waiting;
          throw new Error('unavailable');
        },
      } : null,
    },
    name: () => core === firstCore ? 'old-name' : 'current-name',
    mood: (mood) => moods.push(mood),
    notes: {
      notesFolder: () => '', notesWanted: () => false,
      owner: () => {
        const owner = core;
        return { present: () => owner === core, remember: async () => undefined };
      },
    },
  });
  await r.mind.watch('old-goal', null, () => undefined);
  await settle();
  await pass(LOOK_GAP_MS);
  core = {};
  r.mind.resetAccount();
  r.said.length = 0;
  await r.mind.watch('current-goal', null, () => undefined);
  await settle();
  await pass(LOOK_GAP_MS);
  const startedImmediately = checked;
  old.release();
  await settle();
  assert.equal(leaked, 0);
  assert.equal(startedImmediately, 1);
  assert.equal(localSignal?.aborted, true);
  assert.equal(moods.includes('happy'), false);
  await pass(LOOK_GAP_MS);
  assert.equal(checked, 1);
  current.release();
  await settle();
  assert.equal(checked, 2);
  assert.equal(moods.filter((m) => m === 'happy').length, 2);
  assert.ok(!JSON.stringify([r.said, r.mind.timeline.all(), r.mind.voice.recent(), r.mind.sections()]).includes('old-'));
  r.mind.stopWatching();
});

test('a superseded capture cannot be described with a new goal and a slow capture cannot overlap another tick', async () => {
  const first = hold<void>();
  const second = hold<void>();
  let captures = 0;
  let staleEncoded = 0;
  const r = mindRig({}, undefined, {
    capture: async () => {
      const index = ++captures;
      if (index === 1) await first.waiting;
      if (index === 2) await second.waiting;
      return {
        tiny: Uint8Array.of(index * 20),
        jpeg: () => {
          if (index === 1) staleEncoded += 1;
          return Buffer.from([index]);
        },
      };
    },
  });
  await r.mind.watch('old-goal', null, () => undefined);
  await r.mind.watch('current-goal', null, () => undefined);
  await pass(LOOK_GAP_MS);
  second.release();
  await settle();
  first.release();
  await settle();
  assert.equal(staleEncoded, 0);
  assert.equal(captures, 2);
  assert.equal(r.said.length, 1);
  assert.ok(r.said[0]?.includes('current-goal'));
  r.mind.stopWatching();
});

test('retargeting during description aborts the old look and immediately gives the next goal its own first look', async () => {
  const gate = hold<void>();
  let count = 0;
  let oldSignal: AbortSignal | undefined;
  const server = fakeServer({
    look: async (_request, signal?: AbortSignal) => {
      if (++count > 1) return 'current-observation';
      oldSignal = signal;
      await gate.waiting;
      return 'old-observation';
    },
  });
  const r = mindRig({}, null, { ai: { settings: () => ({ ...DEFAULT_AI, vision: 'server' }), server: () => server } });
  await r.mind.watch('old-goal', null, () => undefined);
  await settle();
  await r.mind.watch('current-goal', null, () => undefined);
  await settle();
  assert.equal(count, 2);
  assert.equal(oldSignal?.aborted, true);
  gate.release();
  await settle();
  assert.equal(r.said.length, 1);
  assert.ok(r.said[0]?.includes('current-observation'));
  assert.ok(!JSON.stringify([r.said, r.mind.timeline.all(), r.mind.voice.recent(), r.mind.sections()]).includes('old-'));
  r.mind.stopWatching();
});

test('replacing a watch cancels queued speech while the call and unrelated reports continue', async () => {
  let busy = true;
  const r = mindRig({}, undefined, { herBusy: () => busy });
  r.mind.startListening();
  await r.mind.watch('old-goal', null, () => undefined);
  await settle();
  const report = r.mind.speak('report', 'independent report');
  await r.mind.watch('current-goal', null, () => undefined);
  await settle();
  busy = false;
  await pass(500);
  assert.ok(r.mind.call.active);
  assert.equal(await report, 'ok');
  assert.equal(r.said.length, 2);
  assert.ok(r.said.some((note) => note.includes('current-goal')));
  assert.ok(!r.said.some((note) => note.includes('old-goal')));
  assert.ok(!r.mind.voice.recent().some((note) => note.includes('fight 1')));
  r.mind.stopWatching();
  assert.ok(r.mind.call.active);
  await r.mind.stopListening();
});

test('replacing a watch cancels old attention, including its mood and earlier observations in future prompts', async () => {
  const gate = hold<void>();
  let count = 0;
  let stalePrompts = 0;
  let oldSignal: AbortSignal | undefined;
  const moods: string[] = [];
  const server = fakeServer({
    look: async (request) => request.question?.includes('old-goal') ? 'old-observation' : 'current-observation',
    listenJudge: async (request, signal?: AbortSignal) => {
      if (++count === 1) {
        oldSignal = signal;
        await gate.waiting;
        return { say: 'comment', about: 'old-comment', mood: 'happy' };
      }
      if (JSON.stringify(request).includes('old-')) stalePrompts += 1;
      return { say: 'none', about: '' };
    },
  });
  const r = mindRig({}, null, {
    ai: { settings: () => ({ ...DEFAULT_AI, vision: 'server' }), server: () => server },
    mood: (mood) => moods.push(mood),
  });
  r.mind.startListening();
  await r.mind.watch('old-goal', null, () => undefined);
  await settle();
  await pass(LOOK_GAP_MS);
  r.said.length = 0;
  await r.mind.watch('current-goal', null, () => undefined);
  await settle();
  await pass(LOOK_GAP_MS);
  gate.release();
  await settle();
  assert.equal(count, 2);
  assert.equal(oldSignal?.aborted, true);
  assert.equal(stalePrompts, 0);
  assert.equal(moods.includes('happy'), false);
  assert.ok(!JSON.stringify([r.said, r.mind.timeline.all(), r.mind.voice.recent(), r.mind.sections()]).includes('old-'));
  assert.ok(r.mind.call.active);
  r.mind.stopWatching();
  await r.mind.stopListening();
});

test('repeated watch replacements share one timer and a rolling hourly look allowance', async () => {
  const r = sense([]);
  const interval = mock.method(globalThis, 'setInterval');
  try {
    for (let i = 0; i < LOOKS_PER_HOUR + 2; i += 1) {
      r.sense.start('watch', 'Codex');
      await settle();
    }
    assert.equal(interval.mock.callCount(), 1);
    assert.equal(r.looks.length, LOOKS_PER_HOUR);
    assert.equal(r.looks.some((look) => look.earlier.length), false);
    clock += 3_600_001;
    r.sense.start('watch', 'Codex');
    await settle();
    assert.equal(r.looks.length, LOOKS_PER_HOUR + 1);
    r.sense.stop();
  } finally {
    interval.mock.restore();
  }
});

test('a fresh sign-in by the same person ignores a late Worker success from before sign-out', async () => {
  const gate = hold<void>();
  let signal: AbortSignal | undefined;
  const moods: string[] = [];
  const server = fakeServer({
    listenJudge: async (_request, requestSignal) => {
      signal = requestSignal;
      await gate.waiting;
      return { say: 'comment', mood: 'happy', about: 'obsolete' };
    },
  });
  const r = mindRig({}, null, {
    ai: { settings: () => ({ ...DEFAULT_AI, vision: 'server' }), server: () => server },
    mood: (mood) => moods.push(mood),
  });
  await r.mind.watch('old-goal', null, () => undefined);
  await settle();
  await pass(LOOK_GAP_MS);
  r.mind.resetAccount();
  r.said.length = 0;
  r.mind.startListening();
  gate.release();
  await settle();
  assert.equal(signal?.aborted, true);
  assert.equal(r.said.length, 0);
  assert.equal(r.mind.voice.recent().length, 0);
  assert.equal(moods.includes('happy'), false);
  await r.mind.stopListening();
});

test('a pending question from the call still gets checked after the watch changes', async () => {
  const gate = hold<void>();
  let count = 0;
  let includedOldGoal = false;
  const server = fakeServer({
    listenJudge: async (request) => {
      if (++count === 1) await gate.waiting;
      else includedOldGoal = JSON.stringify(request).includes('old-goal');
      return { say: 'none', about: '' };
    },
  });
  const r = mindRig({}, null, {
    ai: { settings: () => ({ ...DEFAULT_AI, vision: 'server' }), server: () => server },
  });
  r.mind.startListening();
  await r.mind.watch('old-goal', null, () => undefined);
  await settle();
  await pass(LOOK_GAP_MS);
  r.mind.attention.heard(r.mind.timeline.add({ who: 'them', text: 'are you there?', at: clock }));
  await pass(ANSWER_GRACE_MS);
  assert.equal(count, 1);
  await r.mind.watch('current-goal', null, () => undefined);
  await settle();
  assert.equal(count, 2);
  assert.equal(includedOldGoal, false);
  assert.ok(r.mind.call.active);
  gate.release();
  await settle();
  r.mind.stopWatching();
  await r.mind.stopListening();
});
