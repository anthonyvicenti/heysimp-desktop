import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reply, type ReplyOptions } from '../../../engine/core/chat/reply.ts';
import { FakeChat } from '../../../engine/core/testing/fakes.ts';
import { MemoryStore } from '../../../engine/core/testing/memoryStore.ts';
import { END_OF_TURN_MS } from '../../../engine/lib/callTurns.ts';
import type { Core } from '../../shared/index.ts';
import type { Listener } from '../../src/main/hearing';
import { LiveTalk } from '../../src/main/talk';

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

for (const order of ['before', 'after'] as const) {
  test(`listen-in started ${order} live talk keeps the microphone ready for her name after two quiet hours`, async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1_750_000_000_000 });
    const store = new MemoryStore('test-account');
    const character = await store.createCharacter({ name: 'Nova', personality: 'Curious.', voice: 'noelle' });
    const chat = new FakeChat(['Hi there.', 'I heard you.']);
    const core = {
      store,
      reply: (options: ReplyOptions) => reply({ store, chat }, options),
      readDue: async () => [],
      worker: {
        spending: async () => ({ capUsd: null, spentUsd: 0 }),
        speech: async () => ({ audio: Uint8Array.of(1), mime: 'audio/mpeg' }),
      },
    } as unknown as Core;
    const clips: string[] = [];
    const mic: boolean[] = [];
    let listeningIn = order === 'before';
    let hear: Listener | null;
    const talk = new LiveTalk({
      core: () => core,
      characterId: () => character.id,
      voice: () => character.voice,
      hearing: {
        ready: true,
        prepare: async () => undefined,
        setListener: (listener) => { hear = listener; },
        restart: () => undefined,
      },
      context: () => [],
      route: async () => '',
      answered: () => undefined,
      play: (id) => { clips.push(id); },
      stopPlayback: () => undefined,
      microphone: (on) => { mic.push(on); },
      onACall: () => listeningIn,
      herName: () => character.name,
      onLine: () => undefined,
      onView: () => undefined,
    });
    const play = async () => {
      const id = clips.shift();
      assert.ok(id);
      talk.playback(id, 'started', 1);
      talk.playback(id, 'ended');
      await settle();
    };
    const say = async (text: string) => {
      assert.ok(hear);
      hear(text, true);
      t.mock.timers.tick(END_OF_TURN_MS);
      await settle();
    };

    await talk.start(() => undefined);
    await settle();
    await play();
    if (!listeningIn) {
      listeningIn = true;
      talk.refreshEars();
    }
    t.mock.timers.tick(2 * 60 * 60_000);
    await settle();
    assert.deepEqual(mic, [true]);
    await say('Talking to my friends.');
    assert.deepEqual(clips, []);
    await say('Nova, can you hear me?');
    await play();
    talk.end();
    await settle();
    assert.deepEqual(mic, [true, false]);
    assert.equal(store.calls[0]?.endedBy, 'person');
    assert.ok(store.calls[0].endedAt.getTime() - store.calls[0].startedAt.getTime() >= 2 * 60 * 60_000);
  });
}
