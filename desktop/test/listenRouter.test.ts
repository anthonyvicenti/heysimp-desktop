import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

import { AppSound } from '../src/main/appSound';
import { ListenAudioRouter } from '../src/main/listenRouter';

for (const end of ['signed out', 'switched', 'failed after switching'] as const) {
  test(`a pending listen-in download cannot start the microphone or send notices when ${end}`, async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let started = 0;
    let reported = 0;
    let audio = 0;
    const original = {};
    let core: object | null = original;
    const router = new ListenAudioRouter({
      appSound: { start: async () => { audio += 1; return true; }, stop: () => undefined },
      callAppSound: { start: async () => { audio += 1; return { kind: 'all-but-us' }; }, stop: () => undefined },
      isActive: () => started > 0,
      view: () => assert.fail('no audio timer expected'),
      setWindowLoopback: (on) => { if (on) audio += 1; },
      onFailedToStart: () => assert.fail('no capture was attempted'),
      notice: () => { reported += 1; },
      log: () => undefined,
    });
    const hearing = {
      ready: false,
      prepare: async (progress?: (fraction: number) => void) => {
        await gate;
        progress?.(1);
        if (end === 'failed after switching') throw new Error('unavailable');
      },
    };
    const pending = router.start(hearing, () => core === original, () => { started += 1; });
    core = end === 'signed out' ? null : {};
    release();
    await pending;
    assert.deepEqual([started, reported, audio], [0, 0, 0]);
    // A fresh request can still turn it on for the next account.
    await router.start({ ...hearing, ready: true }, () => true, () => { started += 1; });
    router.stop();
    assert.equal(started, 1);
    assert.equal(audio, 1);
  });
}

test('Linux cancels a recorder before its first samples and ignores its late audio after a restart', { skip: process.platform !== 'linux' }, async () => {
  const children: Array<EventEmitter & { stdout: PassThrough; stopped: boolean }> = [];
  let heard = 0;
  const sound = new AppSound(() => { heard += 1; }, () => {
    const fake = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), stopped: false,
      kill() {
        fake.stopped = true;
        fake.emit('exit');
      },
    });
    children.push(fake);
    return fake as unknown as ReturnType<NonNullable<ConstructorParameters<typeof AppSound>[1]>>;
  });
  const old = sound.start();
  sound.stop();
  const next = sound.start();
  assert.equal(children[0]!.stopped, true);
  children[0]!.stdout.write(Buffer.alloc(6400));
  children[1]!.stdout.write(Buffer.alloc(6400));
  assert.equal(await old, false);
  assert.equal(await next, true);
  assert.equal(children.length, 2);
  assert.equal(heard, 1);
  sound.stop();
});
