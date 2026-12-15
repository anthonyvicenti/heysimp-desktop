import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CallAppSound, Downmix, pickCallApp, readProcessList } from '../src/main/callAppSound';

test("the call app's top process is picked, so its children's sound comes too", () => {
  const found = readProcessList(['  9000 4000 Discord.exe', '9100 9000 Discord.exe', '9200 9000 Discord.exe', '7000 1 Slack.exe', ''].join('\r\n'));
  assert.deepEqual(pickCallApp(found), { pid: 9000, name: 'Discord' });
});

test('with no call app running there is none to pick', () => {
  assert.equal(pickCallApp(readProcessList('1234 1 League of Legends.exe\n')), null);
});

test('a second app is picked when the first is not running, whatever the letter case', () => {
  assert.deepEqual(pickCallApp([{ pid: 5, parent: 1, exe: 'ZOOM.EXE' }]), { pid: 5, name: 'Zoom' });
});

test('48 kHz stereo becomes 16 kHz mono, a tenth of a second at a time', () => {
  const out: Float32Array[] = [];
  const mix = new Downmix((s) => out.push(s));
  // Half a second of a steady half-loud sound, in uneven pieces.
  const frames = 24_000;
  const chunk = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i += 1) {
    chunk.writeInt16LE(16_384, i * 4);
    chunk.writeInt16LE(16_384, i * 4 + 2);
  }
  mix.take(chunk.subarray(0, 4 * 1001));
  mix.take(chunk.subarray(4 * 1001));
  assert.equal(out.length, 5);
  assert.ok(out.every((s) => s.length === 1600));
  assert.ok(Math.abs(out[0]![0]! - 0.5) < 1e-6);
});

function fakeCapture(options: { appWorks: boolean }) {
  const calls: string[] = [];
  return {
    calls,
    make: () => ({
      start(pid: number) {
        calls.push(`app ${pid}`);
        if (!options.appWorks) throw new Error('Timed out activating process loopback');
      },
      startSystemAudio(_cb: unknown, exclude?: number) {
        calls.push(`all but ${exclude === process.pid ? 'us' : exclude}`);
      },
      stop() {
        calls.push('stop');
      },
    }),
  };
}

test("listens to the call app alone when it's running", async () => {
  const fake = fakeCapture({ appWorks: true });
  const sound = new CallAppSound(() => undefined, async () => [{ pid: 42, parent: 1, exe: 'Discord.exe' }], fake.make);
  assert.deepEqual(await sound.start(), { kind: 'app', name: 'Discord' });
  assert.deepEqual(fake.calls, ['app 42']);
  sound.stop();
  assert.equal(sound.running, false);
});

test('falls back to everything but this app when per-app capture fails or no call app runs', async () => {
  const old = fakeCapture({ appWorks: false });
  const onOldWindows = new CallAppSound(() => undefined, async () => [{ pid: 42, parent: 1, exe: 'Discord.exe' }], old.make);
  assert.deepEqual(await onOldWindows.start(), { kind: 'all-but-us' });
  assert.deepEqual(old.calls, ['app 42', 'all but us']);

  const none = fakeCapture({ appWorks: true });
  const inBrowser = new CallAppSound(() => undefined, async () => [], none.make);
  assert.deepEqual(await inBrowser.start(), { kind: 'all-but-us' });

  const asked = fakeCapture({ appWorks: true });
  const allButUs = new CallAppSound(() => undefined, async () => [{ pid: 42, parent: 1, exe: 'Discord.exe' }], asked.make);
  assert.deepEqual(await allButUs.start(true), { kind: 'all-but-us' });
  assert.deepEqual(asked.calls, ['all but us']);
});

test('with the capture package missing, nothing starts (the window loopback is used instead)', async () => {
  const sound = new CallAppSound(() => undefined, async () => [], () => null);
  assert.equal(await sound.start(), null);
});

test('a delayed Windows app search cannot reopen capture after stopping or displace the next call', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const fake = fakeCapture({ appWorks: true });
  const sound = new CallAppSound(() => undefined, async () => {
    await gate;
    return [{ pid: 42, parent: 1, exe: 'Discord.exe' }];
  }, fake.make);
  const old = sound.start();
  sound.stop();
  await sound.start(true);
  release();
  assert.equal(await old, null);
  assert.deepEqual(fake.calls, ['all but us']);
  assert.equal(sound.running, true);
  sound.stop();
});
