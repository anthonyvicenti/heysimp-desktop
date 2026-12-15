import assert from 'node:assert/strict';
import test from 'node:test';

import { type CaptureStream, WorkletCapture } from '../src/renderer/audioCapture';

interface FakeTrack {
  stopped: boolean;
  stop: () => void;
}

interface FakeContext {
  closed: boolean;
  addModuleCalls: number;
  close: () => Promise<void>;
  audioWorklet: { addModule: (url: string) => Promise<void> };
  createMediaStreamSource: () => { connect: () => void };
}

interface FakeNode {
  disconnected: boolean;
  port: { onmessage: ((event: { data: unknown }) => void) | null };
  disconnect: () => void;
}

function makeFakeStream(): { stream: CaptureStream; track: FakeTrack } {
  const track: FakeTrack = {
    stopped: false,
    stop() {
      this.stopped = true;
    },
  };
  return {
    stream: { getTracks: () => [track] },
    track,
  };
}

function installFakeWebAudio(options: { failAddModule?: boolean; addModuleGate?: Promise<void> } = {}) {
  const contexts: FakeContext[] = [];
  const nodes: FakeNode[] = [];
  const prevCtx = (globalThis as Record<string, unknown>).AudioContext;
  const prevNode = (globalThis as Record<string, unknown>).AudioWorkletNode;

  (globalThis as Record<string, unknown>).AudioContext = class {
    closed = false;
    addModuleCalls = 0;
    audioWorklet = {
      addModule: async () => {
        this.addModuleCalls += 1;
        if (options.addModuleGate) await options.addModuleGate;
        if (options.failAddModule) throw new Error('worklet failed');
      },
    };
    constructor() {
      contexts.push(this as unknown as FakeContext);
    }
    createMediaStreamSource() {
      return { connect: () => undefined };
    }
    async close() {
      this.closed = true;
    }
  };
  (globalThis as Record<string, unknown>).AudioWorkletNode = class {
    disconnected = false;
    port: { onmessage: ((event: MessageEvent) => void) | null } = { onmessage: null };
    constructor() {
      nodes.push(this as unknown as FakeNode);
    }
    disconnect() {
      this.disconnected = true;
    }
  };

  return {
    contexts,
    nodes,
    restore() {
      (globalThis as Record<string, unknown>).AudioContext = prevCtx;
      (globalThis as Record<string, unknown>).AudioWorkletNode = prevNode;
    },
  };
}

test('WorkletCapture disposes stale overlapping starts and leaves zero live tracks or contexts after stop()', async () => {
  const audio = installFakeWebAudio();
  try {
    const resolvers: ((s: CaptureStream) => void)[] = [];
    const tracks: FakeTrack[] = [];
    const samples: Float32Array[] = [];
    const capture = new WorkletCapture({
      sampleRate: 16_000,
      workletUrl: 'mic-worklet.js',
      acquire: () =>
        new Promise<CaptureStream>((resolve) => {
          resolvers.push(resolve);
        }),
      onSamples: (s) => samples.push(s),
      onError: () => assert.fail('unexpected error'),
    });

    // start -> stop -> start while first acquire() is still pending.
    const first = capture.start();
    capture.stop();
    const second = capture.start();
    // Concurrent start while second is in flight must coalesce (no third acquire).
    const coalesced = capture.start();
    assert.equal(resolvers.length, 2);

    const s1 = makeFakeStream();
    const s2 = makeFakeStream();
    tracks.push(s1.track, s2.track);
    resolvers[0]!(s1.stream);
    resolvers[1]!(s2.stream);
    await Promise.all([first, second, coalesced]);

    // First stream was disposed immediately; second is active.
    assert.equal(s1.track.stopped, true);
    assert.equal(s2.track.stopped, false);
    assert.equal(audio.contexts.length, 1);
    assert.equal(audio.nodes.length, 1);

    // Final stop disposes the active stream, AudioContext, and onmessage handler.
    capture.stop();
    assert.equal(s2.track.stopped, true);
    assert.equal(audio.contexts[0]!.closed, true);
    assert.equal(audio.nodes[0]!.port.onmessage, null);
    assert.equal(samples.length, 0);
  } finally {
    audio.restore();
  }
});

test('WorkletCapture disposes acquired stream and AudioContext when addModule fails', async () => {
  const audio = installFakeWebAudio({ failAddModule: true });
  try {
    const { stream, track } = makeFakeStream();
    let errors = 0;
    const capture = new WorkletCapture({
      sampleRate: 16_000,
      workletUrl: 'mic-worklet.js',
      acquire: async () => stream,
      onSamples: () => undefined,
      onError: () => {
        errors += 1;
      },
    });
    await capture.start();
    assert.equal(errors, 1);
    assert.equal(track.stopped, true, 'stream tracks must be stopped on init failure');
    assert.equal(audio.contexts[0]!.closed, true, 'AudioContext must be closed on init failure');
  } finally {
    audio.restore();
  }
});

test('WorkletCapture.stop() immediately disposes acquired stream and AudioContext while addModule is still pending', async () => {
  let releaseAddModule!: () => void;
  const addModuleGate = new Promise<void>((resolve) => {
    releaseAddModule = resolve;
  });
  const audio = installFakeWebAudio({ addModuleGate });
  try {
    const { stream, track } = makeFakeStream();
    const capture = new WorkletCapture({
      sampleRate: 16_000,
      workletUrl: 'mic-worklet.js',
      acquire: async () => stream,
      onSamples: () => undefined,
      onError: () => assert.fail('unexpected error'),
    });

    const pending = capture.start();
    // Yield so acquire() finishes and addModule() is now awaiting addModuleGate.
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(audio.contexts.length, 1);
    assert.equal(audio.contexts[0]!.addModuleCalls, 1);
    assert.equal(track.stopped, false);
    assert.equal(audio.contexts[0]!.closed, false);

    // Calling stop() MUST release track and AudioContext immediately without waiting for addModule.
    capture.stop();
    assert.equal(track.stopped, true, 'mic track must stop immediately before addModule settles');
    assert.equal(audio.contexts[0]!.closed, true, 'AudioContext must close immediately before addModule settles');

    releaseAddModule();
    await pending;
    assert.equal(audio.nodes.length, 0, 'worklet node must not be constructed after stop');
  } finally {
    audio.restore();
  }
});
