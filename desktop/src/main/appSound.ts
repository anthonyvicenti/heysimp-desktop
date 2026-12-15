/**
 * The computer's own sound (a Discord call, a meeting), for listen-in.
 *
 * On Linux the window cannot hear it: Chromium leaves the speakers' "monitor"
 * out of its list of microphones. So this process records it with the sound
 * system's own tool: `pw-record` on PipeWire (checked on this machine, 9 Dec
 * 2026: speech played to the speakers, even muted, came back word for word),
 * else `parec` on PulseAudio. Both write 16 kHz mono 32-bit float samples.
 *
 * On Windows and macOS the window captures it instead (Electron's system
 * sound loopback), and this is not used.
 */
import { type ChildProcessByStdio, spawn } from 'node:child_process';
import type { Readable } from 'node:stream';

import { SAMPLE_RATE } from './hearing';

/** A tenth of a second at a time, as the microphone comes. */
const CHUNK_SAMPLES = SAMPLE_RATE / 10;
type Recording = ChildProcessByStdio<null, Readable, Readable>;

interface Recorder {
  command: string;
  args: string[];
}

const RECORDERS: Recorder[] = [
  {
    command: 'pw-record',
    args: ['-P', '{ stream.capture.sink=true node.name=heysimp-listen-in }', '--rate', String(SAMPLE_RATE), '--channels', '1', '--format', 'f32', '-'],
  },
  {
    command: 'parec',
    args: ['-d', '@DEFAULT_MONITOR@', '--format=float32le', `--rate=${SAMPLE_RATE}`, '--channels=1', '--raw', '--client-name=HeySimp listen-in'],
  },
];

export class AppSound {
  private child: Recording | null = null;
  private pending: Buffer = Buffer.alloc(0);
  private generation = 0;

  constructor(
    private readonly onSamples: (samples: Float32Array) => void,
    private readonly open: (command: string, args: string[]) => Recording =
      (command, args) => spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] }),
  ) {}

  /** Starts recording; resolves false when no recorder could start. */
  async start(): Promise<boolean> {
    if (process.platform !== 'linux') return false;
    if (this.child) return true;
    const generation = ++this.generation;
    for (const recorder of RECORDERS) {
      const started = await this.tryRecorder(recorder);
      if (generation !== this.generation) return false;
      if (started) return true;
    }
    return false;
  }

  stop(): void {
    this.generation += 1;
    const child = this.child;
    this.child = null;
    if (child) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => {
        if (child.exitCode === null) {
          try { child.kill('SIGKILL'); } catch { /* Already gone. */ }
        }
      }, 2_000);
      timer.unref?.();
    }
    this.pending = Buffer.alloc(0);
  }

  private tryRecorder(recorder: Recorder): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (worked: boolean) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(worked);
      };
      let timer: NodeJS.Timeout | null = null;
      let child: Recording;
      try {
        child = this.open(recorder.command, recorder.args);
      } catch {
        settle(false);
        return;
      }
      // stop() must own the recorder even before it produces its first sample.
      this.child = child;
      child.on('error', () => {
        if (this.child === child) this.child = null;
        settle(false);
      });
      child.on('exit', () => {
        if (this.child === child) this.child = null;
        settle(false);
      });
      child.stderr.resume();
      child.stdout.on('data', (data: Buffer) => {
        if (this.child !== child) return;
        settle(true);
        this.take(data);
      });
      // A recorder that started but has said nothing yet (silence still comes as zeros) is given a moment.
      timer = setTimeout(() => settle(this.child === child && child.exitCode === null), 1500);
    });
  }

  private take(data: Buffer): void {
    const combined = this.pending.length ? Buffer.concat([this.pending, data]) : data;
    const bytes = CHUNK_SAMPLES * 4;
    let offset = 0;
    while (combined.length - offset >= bytes) {
      const samples = new Float32Array(CHUNK_SAMPLES);
      for (let i = 0; i < CHUNK_SAMPLES; i += 1) samples[i] = combined.readFloatLE(offset + i * 4);
      offset += bytes;
      this.onSamples(samples);
    }
    // Copy the small remainder so we never pin the larger incoming slab.
    this.pending = offset < combined.length ? Buffer.from(combined.subarray(offset)) : Buffer.alloc(0);
  }
}
