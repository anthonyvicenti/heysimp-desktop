import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reply, type ReplyOptions } from '../../../engine/core/chat/reply.ts';
import { FakeChat } from '../../../engine/core/testing/fakes.ts';
import { MemoryStore } from '../../../engine/core/testing/memoryStore.ts';
import { END_OF_TURN_MS } from '../../../engine/lib/callTurns.ts';
import type { Core } from '../../shared/index.ts';
import { Companion, type CompanionDeps } from '../../src/main/companion';
import type { Hearing } from '../../src/main/hearing';
import { ScreenSense } from '../../src/main/mind/screenSense';
import { LiveTalk } from '../../src/main/talk';

function pause() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return { gate, release };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

/** Desktop controllers with the real core, an in-memory conversation and no devices. */
async function desk(script: string[], overrides: Partial<CompanionDeps> = {}, speech?: () => Promise<void>) {
  const store = new MemoryStore('test-account');
  const character = await store.createCharacter({ name: 'Nova', personality: 'Curious.', voice: 'noelle' });
  const chat = new FakeChat(script);
  const said: string[] = [];
  const writing: string[] = [];
  class TestCompanion extends Companion {
    override get characterId() { return character.id; }
    override get voice() { return character.voice; }
  }
  const companion = new TestCompanion({
    token: async () => null,
    supabase: null,
    onView: () => undefined,
    onWriting: (text) => writing.push(text),
    onSaid: (line) => said.push(line.text),
    voiceOn: () => true,
    idleSeconds: () => 0,
    visible: () => true,
    sayInTalk: () => null,
    notify: () => undefined,
    extraContext: () => [],
    captureScreen: async () => null,
    notice: () => undefined,
    ...overrides,
  });
  companion.core = {
    store,
    reply: (options: ReplyOptions) => reply({ store, chat }, options),
    readDue: async () => [],
    worker: {
      spending: async () => ({ capUsd: null, spentUsd: 0 }),
      speech: async () => {
        await speech?.();
        return { audio: Uint8Array.of(1), mime: 'audio/mpeg' };
      },
    },
  } as unknown as Core;
  return { companion, chat, store, said, writing };
}

for (const channel of ['chat', 'call'] as const) {
  test(`a watch replacement in ${channel} sends only the newly selected screen context`, async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const screen = new ScreenSense({
      capture: async () => ({ tiny: Uint8Array.of(1), jpeg: () => Buffer.from([1]) }),
      describe: async (_picture, goal) => ({ text: goal === 'old-goal' ? 'old-observation' : 'new-observation', by: 'test' }),
      onMoment: () => undefined,
      onFirstLook: () => undefined,
      onStopped: () => undefined,
      onView: () => undefined,
    });
    t.after(() => screen.stop());
    screen.start('old-goal', 'test');
    await settle();
    assert.ok(screen.section()?.text.includes('old-observation'));
    const choosing = pause();
    let selecting = false;
    const { companion, chat } = await desk(channel === 'call' ? ['Hello there.', 'Okay.'] : ['Okay.'], {
      extraContext: () => {
        const section = screen.section();
        return section ? [section] : [];
      },
      askModule: async () => {
        selecting = true;
        await choosing.gate;
        screen.start('new-goal', 'test');
        return 'Watch selected.';
      },
    });
    t.after(() => companion.stop());
    const message = 'What is the play?';
    let done: Promise<void> | undefined;
    if (channel === 'chat') {
      done = companion.say(message);
    } else {
      let listen: ((text: string, final: boolean) => void) | undefined;
      let clip = '';
      const talk = new LiveTalk({
        core: () => companion.core,
        characterId: () => companion.characterId,
        voice: () => companion.voice,
        hearing: {
          ready: true,
          setListener: (listener: typeof listen) => { listen = listener; },
          restart: () => undefined,
        } as unknown as Hearing,
        context: () => companion.context(),
        route: (text, turn) => companion.noteFor(text, turn),
        answered: (turn) => companion.answered(turn),
        play: (id) => { clip = id; },
        stopPlayback: () => undefined,
        microphone: () => undefined,
        onACall: () => false,
        herName: () => 'Nova',
        onLine: (line) => companion.noteLine(line),
        onView: () => undefined,
      });
      t.after(() => talk.end());
      await talk.start(() => undefined);
      await settle();
      assert.ok(clip);
      talk.playback(clip, 'started', 1);
      talk.playback(clip, 'ended');
      await settle();
      assert.ok(listen);
      listen(message, true);
      t.mock.timers.tick(END_OF_TURN_MS);
    }
    await settle();
    assert.equal(selecting, true);
    assert.equal(chat.requests.length, channel === 'call' ? 1 : 0);
    choosing.release();
    await done;
    await settle();
    const request = chat.requests.at(-1)!;
    assert.equal(request.feature, channel);
    const prompt = request.messages.map((part) => part.content).join('\n');
    assert.ok(prompt.includes('Watch selected.') && prompt.includes('new-goal'));
    assert.ok(!prompt.includes('old-goal') && !prompt.includes('old-observation'));
  });
}

for (const point of ['audio', 'insert'] as const) {
  test(`ending a watch during ${point} keeps its visible delivery, history and next prompt consistent`, async (t) => {
    const gate = pause();
    const watch = new AbortController();
    const first = 'The synthetic indicator changed.';
    const feedback: string[] = [];
    const { companion, store, chat, said, writing } = await desk(
      [first, 'Next answer.'],
      { notice: (text) => feedback.push(text), log: (text) => feedback.push(text) },
      async () => { if (point === 'audio') await gate.gate; },
    );
    t.after(() => companion.stop());
    // The model's conversation starts with a user line. Without this even
    // an erroneous inserted update would be hidden from the next request.
    await store.addMessage(companion.characterId!, { role: 'user', content: 'Watch my screen.' });
    const herHistory = async () => (await companion.history()).filter((line) => line.who === 'her').map((line) => line.text);
    const add = store.addMessage.bind(store);
    let inserts = 0;
    store.addMessage = async (character, line) => {
      if (line.content === first) {
        inserts += 1;
        if (point === 'insert') await gate.gate;
      }
      return add(character, line);
    };
    const update = companion.sayAside('A watch note.', true, watch.signal);
    await settle();
    const delivered = point === 'insert';
    assert.equal(inserts, Number(delivered));
    assert.equal(said.includes(first), delivered);
    assert.deepEqual(await herHistory(), []);
    watch.abort();
    await settle();
    assert.equal(writing.at(-1) === '', !delivered);
    if (!delivered) assert.equal(await update, null);
    gate.release();
    assert.equal(await update, delivered ? first : null);
    await settle();
    assert.equal(inserts, Number(delivered));
    assert.deepEqual(said, delivered ? [first] : []);
    assert.deepEqual(feedback, []);
    assert.deepEqual(await herHistory(), said);
    await companion.say('What happened?');
    const next = chat.requests.at(-1)!.messages;
    assert.equal(next.filter((part) => part.content.includes(first)).length, Number(delivered));
  });
}

for (const failure of ['before commit', 'lost response', 'permanent failure', 'erased before response'] as const) {
  test(`an update with a history error (${failure}) is announced once and never retried`, async (t) => {
    const notices: string[] = [];
    const logs: string[] = [];
    let speech = 0;
    const { companion, store, chat, said } = await desk(
      ['Visible once.', 'Next answer.'],
      { notice: (text) => notices.push(text), log: (text) => logs.push(text) },
      async () => { speech += 1; },
    );
    t.after(() => companion.stop());
    await store.addMessage(companion.characterId!, { role: 'user', content: 'Watch my screen.' });
    const add = store.addMessage.bind(store);
    let attempts = 0;
    store.addMessage = async (character, line) => {
      if (line.content !== 'Visible once.') return add(character, line);
      attempts += 1;
      assert.equal(character, companion.characterId);
      assert.deepEqual(said, ['Visible once.']);
      if (failure === 'lost response' || failure === 'erased before response') {
        await add(character, line);
        if (failure === 'erased before response') await store.clearMessages(character);
      }
      if (failure === 'permanent failure') throw new Error('private account details');
      throw new TypeError('private screen text or audio');
    };
    assert.equal(await companion.sayAside('A private watch note.'), 'Visible once.');
    assert.equal(speech, 1);
    assert.deepEqual(said, ['Visible once.']);
    assert.deepEqual(notices, ['History save unconfirmed']);
    const kind = failure === 'permanent failure' ? 'Error' : 'TypeError';
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, new RegExp('^History save unconfirmed operation=typed-reply-[a-z0-9]+-[0-9]+ failure=' + kind + '$'));
    const stored = failure === 'lost response' ? 1 : 0;
    assert.equal((await companion.history()).filter((line) => line.text === 'Visible once.').length, stored);
    await companion.say('What happened?');
    assert.equal(chat.requests.at(-1)!.messages.filter((line) => line.content.includes('Visible once.')).length, stored);
    assert.equal(attempts, 1);
    assert.deepEqual(said, ['Visible once.', 'Next answer.']);
  });
}

for (const message of ['look at my screen', 'watch my screen']) {
  test(`typing "${message}" never captures the screen and points to the 👀 look button`, async (t) => {
    let captures = 0;
    let sees = 0;
    const { companion, chat } = await desk(['Click the 👀 button!'], {
      captureScreen: async () => {
        captures += 1;
        return 'base64-jpeg';
      },
      see: async () => {
        sees += 1;
        return 'should not be called';
      },
    });
    t.after(() => companion.stop());
    await companion.say(message);
    assert.equal(captures, 0);
    assert.equal(sees, 0);
    const prompt = chat.requests.at(-1)!.messages.map((part) => part.content).join('\n');
    assert.match(prompt, /click the 👀 look button/i);
  });
}

test('typing "look at my screen" while continuous watch is already active does not capture or say she cannot see', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const screen = new ScreenSense({
    capture: async () => ({ tiny: Uint8Array.of(1), jpeg: () => Buffer.from([1]) }),
    describe: async () => ({ text: 'Battlegrounds shop turn 5', by: 'HeySimp' }),
    onMoment: () => undefined,
    onFirstLook: () => undefined,
    onStopped: () => undefined,
    onView: () => undefined,
  });
  t.after(() => screen.stop());
  screen.start('continuous', 'HeySimp');
  await settle();
  let captures = 0;
  let sees = 0;
  const { companion, chat } = await desk(['I see your turn 5 shop!'], {
    extraContext: () => {
      const section = screen.section();
      return section ? [section] : [];
    },
    captureScreen: async () => {
      captures += 1;
      return 'base64-jpeg';
    },
    see: async () => {
      sees += 1;
      return 'should not be called';
    },
  });
  t.after(() => companion.stop());
  await companion.say('look at my screen');
  assert.equal(captures, 0);
  assert.equal(sees, 0);
  const prompt = chat.requests.at(-1)!.messages.map((part) => part.content).join('\n');
  assert.ok(prompt.includes('Battlegrounds shop turn 5'));
  assert.ok(!prompt.includes('click the 👀 look button'));
});
