import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Core } from '../../shared/index.ts';
import { VoiceOut } from '../../shared/voiceOut.ts';
import { Companion } from '../../src/main/companion';

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

/** Exercise the desktop and the phone's real TextChat together, with no account, network or audio. */
for (const delayed of ['writing', 'voice'] as const) {
  test(`a new watch can speak while a cancelled ${delayed} request ignores its signal`, async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const captions: string[] = [];
    const said: string[] = [];
    let busy = false;
    let oldSignal: AbortSignal | undefined;
    class TestCompanion extends Companion {
      override get characterId() { return 'test'; }
      override get voice() { return 'noelle'; }
    }
    const companion = new TestCompanion({
      token: async () => null,
      supabase: null,
      onView: (view) => { busy = view.busy; },
      onWriting: (text) => captions.push(text),
      onSaid: (line) => said.push(line.text),
      voiceOn: () => true,
      idleSeconds: () => 0,
      visible: () => true,
      sayInTalk: () => null,
      notify: () => undefined,
      extraContext: () => [],
      captureScreen: async () => null,
      notice: () => undefined,
    });
    companion.core = {
      reply: ({ update, signal }: { update: string; signal: AbortSignal }) => ({
        async *[Symbol.asyncIterator]() {
          yield { text: update, emotion: 'happy' };
          if (update === 'first' && delayed === 'writing') {
            oldSignal = signal;
            await gate;
            yield { text: 'obsolete', emotion: 'happy' };
          }
        },
        done: Promise.resolve({ text: update, sentences: [] }),
        keep: async () => null,
      }),
      worker: {
        speech: async ({ text }: { text: string }, signal: AbortSignal) => {
          if (text === 'first' && delayed === 'voice') {
            oldSignal = signal;
            await gate;
          }
          return { audio: Uint8Array.of(1), mime: 'audio/mpeg' };
        },
      },
    } as unknown as Core;
    const voice = new VoiceOut({
      say: (note, aloud, signal) => companion.sayAside(note, aloud, signal),
      theyTalking: () => false,
      asked: () => true,
    });
    const first = new AbortController();
    const previous = voice.speak('answer', 'first', { signal: first.signal, about: 'first' });
    await settle();
    assert.equal(busy, true);
    assert.equal(captions.length, 1);
    first.abort();
    assert.equal(oldSignal?.aborted, true);
    assert.equal(captions.at(-1), '');
    const next = voice.speak('answer', 'second', { signal: new AbortController().signal, about: 'second' });
    await settle();
    assert.equal(said.length, 1);
    assert.equal(busy, false);
    release();
    assert.equal(await previous, null);
    assert.equal(await next, 'second');
    await settle();
    assert.equal(said.length, 1);
    assert.ok(said[0] === 'second' && captions.at(-1) === 'second');
    assert.deepEqual(voice.recent(), ['second']);
    companion.stop();
  });
}
