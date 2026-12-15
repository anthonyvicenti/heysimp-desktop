/**
 * Shared 16 kHz AudioWorklet capture controller for both microphone input and
 * system-audio loopback in the desktop overlay renderer.
 *
 * Each start() gets a monotonic generation id, coalesces concurrent starts,
 * and disposes any stale or partially initialized MediaStream/AudioContext
 * deterministically on stop() or initialization failure.
 */

export interface CaptureTrack {
  stop(): void;
}

export interface CaptureStream {
  getTracks(): CaptureTrack[];
}

export interface CaptureWorkletNode {
  port: { onmessage: ((event: { data: unknown }) => void) | null };
  disconnect(): void;
}

export interface CaptureAudioContext {
  audioWorklet: { addModule(url: string): Promise<void> };
  createMediaStreamSource(stream: CaptureStream): { connect(destination: CaptureWorkletNode): void };
  close(): Promise<void>;
}

export interface WorkletCaptureOptions {
  sampleRate: number;
  workletUrl: string;
  acquire: () => Promise<CaptureStream>;
  onSamples: (samples: Float32Array) => void;
  onError: () => void;
}

type AudioGlobals = {
  AudioContext: new (options: { sampleRate: number }) => CaptureAudioContext;
  AudioWorkletNode: new (context: CaptureAudioContext, name: string) => CaptureWorkletNode;
};

function disposeCapture(
  stream: CaptureStream | null,
  context: CaptureAudioContext | null,
  node: CaptureWorkletNode | null,
): void {
  if (node) {
    node.port.onmessage = null;
    try {
      node.disconnect();
    } catch {
      // Already disconnected.
    }
  }
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
  }
  if (context) {
    void context.close().catch(() => undefined);
  }
}

interface CaptureResources {
  stream: CaptureStream | null;
  context: CaptureAudioContext | null;
  node: CaptureWorkletNode | null;
}

function disposeResources(res: CaptureResources | null): void {
  if (!res) return;
  const { stream, context, node } = res;
  res.stream = null;
  res.context = null;
  res.node = null;
  disposeCapture(stream, context, node);
}

export class WorkletCapture {
  private active: CaptureResources | null = null;
  private pending: CaptureResources | null = null;
  private starting: Promise<void> | null = null;
  private wanted = false;
  private generation = 0;

  constructor(private readonly opts: WorkletCaptureOptions) {}

  start(): Promise<void> {
    if (this.wanted && (this.active || this.starting)) {
      return this.starting ?? Promise.resolve();
    }
    this.wanted = true;
    const gen = ++this.generation;
    const resources: CaptureResources = { stream: null, context: null, node: null };
    this.pending = resources;
    const stale = () => !this.wanted || gen !== this.generation;

    let job: Promise<void> | null = null;
    job = (async () => {
      try {
        const stream = await this.opts.acquire();
        if (stale()) {
          disposeCapture(stream, null, null);
          return;
        }
        resources.stream = stream;
        const { AudioContext: AudioCtx, AudioWorkletNode: WorkletNode } = globalThis as unknown as AudioGlobals;
        resources.context = new AudioCtx({ sampleRate: this.opts.sampleRate });
        await resources.context.audioWorklet.addModule(this.opts.workletUrl);
        if (stale() || !resources.stream || !resources.context) {
          disposeResources(resources);
          return;
        }
        const source = resources.context.createMediaStreamSource(resources.stream);
        const node = new WorkletNode(resources.context, 'mic-chunks');
        resources.node = node;
        node.port.onmessage = (event) => {
          if (!stale() && event.data instanceof Float32Array) this.opts.onSamples(event.data);
        };
        source.connect(node);
        if (stale()) {
          disposeResources(resources);
          return;
        }
        if (this.pending === resources) this.pending = null;
        this.active = resources;
      } catch {
        disposeResources(resources);
        if (!stale()) this.opts.onError();
      } finally {
        if (this.pending === resources) this.pending = null;
        if (this.starting === job) this.starting = null;
      }
    })();

    this.starting = job;
    return job;
  }

  stop(): void {
    this.wanted = false;
    this.generation += 1;
    const pending = this.pending;
    this.pending = null;
    disposeResources(pending);
    const active = this.active;
    this.active = null;
    disposeResources(active);
  }
}
