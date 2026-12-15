/**
 * Windows: the call's sound only, for listen-in.
 *
 * Recording the whole computer's sound (Electron's loopback) brings in
 * everything else that plays: a game's music, its announcer, a video. So the
 * call app is found (Discord, Teams, Zoom, Slack…) and only its sound, with
 * its child processes', is recorded, through Windows' own per-app capture
 * (WASAPI process loopback, by the MIT-licensed `loopback-capture` package;
 * Windows 10 2004 or later). With no call app running (a call in the
 * browser), everything is recorded but this app, so at least her own voice
 * stays out.
 *
 * It comes as 48 kHz 16-bit stereo; the recogniser takes 16 kHz mono floats.
 */
import { execFile } from 'node:child_process';

import { SAMPLE_RATE } from './hearing';

/** Call apps by their program name, the likeliest first. */
export const CALL_APPS: readonly { exe: string; name: string }[] = [
  { exe: 'discord.exe', name: 'Discord' },
  { exe: 'discordptb.exe', name: 'Discord' },
  { exe: 'discordcanary.exe', name: 'Discord' },
  { exe: 'ms-teams.exe', name: 'Teams' },
  { exe: 'teams.exe', name: 'Teams' },
  { exe: 'zoom.exe', name: 'Zoom' },
  { exe: 'slack.exe', name: 'Slack' },
  { exe: 'whatsapp.exe', name: 'WhatsApp' },
  { exe: 'whatsapp.root.exe', name: 'WhatsApp' },
  { exe: 'telegram.exe', name: 'Telegram' },
  { exe: 'signal.exe', name: 'Signal' },
  { exe: 'skype.exe', name: 'Skype' },
  { exe: 'mumble.exe', name: 'Mumble' },
  { exe: 'teamspeak.exe', name: 'TeamSpeak' },
  { exe: 'ts3client_win64.exe', name: 'TeamSpeak' },
];

export interface RunningProcess {
  pid: number;
  parent: number;
  exe: string;
}

/**
 * The call app to listen to: the top process of the first app in CALL_APPS
 * that is running (its children, where the sound may play, come with it).
 */
export function pickCallApp(processes: readonly RunningProcess[]): { pid: number; name: string } | null {
  for (const app of CALL_APPS) {
    const same = processes.filter((p) => p.exe.toLowerCase() === app.exe);
    if (!same.length) continue;
    const pids = new Set(same.map((p) => p.pid));
    const tops = same.filter((p) => !pids.has(p.parent));
    // The top with the most of its own under it.
    const under = (top: RunningProcess) => same.filter((p) => p.parent === top.pid).length;
    const top = [...tops].sort((a, b) => under(b) - under(a))[0] ?? same[0]!;
    return { pid: top.pid, name: app.name };
  }
  return null;
}

/** Windows' process list, for pickCallApp: only the call apps' processes. */
export function runningCallApps(): Promise<RunningProcess[]> {
  const names = [...new Set(CALL_APPS.map((a) => a.exe))].map((e) => `'${e}'`).join(',');
  const script = `$n=@(${names}); Get-CimInstance Win32_Process | Where-Object { $n -contains $_.Name.ToLower() } | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 10_000 }, (error, stdout) => {
      if (error) {
        resolve([]);
        return;
      }
      resolve(readProcessList(String(stdout)));
    });
  });
}

export function readProcessList(text: string): RunningProcess[] {
  const found: RunningProcess[] = [];
  for (const row of text.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(row);
    if (match) found.push({ pid: Number(match[1]), parent: Number(match[2]), exe: match[3]! });
  }
  return found;
}

/** 48 kHz 16-bit stereo in, 16 kHz mono floats out, a tenth of a second at a time. */
export class Downmix {
  private readonly ratio = 48_000 / SAMPLE_RATE;
  private readonly tenth = SAMPLE_RATE / 10;
  private carrySum = 0;
  private carryCount = 0;
  private out = new Float32Array(SAMPLE_RATE / 10);
  private outLen = 0;

  constructor(private readonly onSamples: (samples: Float32Array) => void) {}

  take(chunk: Buffer): void {
    const frames = Math.floor(chunk.length / 4);
    for (let i = 0; i < frames; i += 1) {
      const left = chunk.readInt16LE(i * 4);
      const right = chunk.readInt16LE(i * 4 + 2);
      this.carrySum += (left + right) / 65_536;
      this.carryCount += 1;
      if (this.carryCount === this.ratio) {
        // The average of each three: a plain low-pass before keeping one in three.
        this.out[this.outLen++] = this.carrySum / this.ratio;
        this.carrySum = 0;
        this.carryCount = 0;
        if (this.outLen === this.tenth) {
          this.onSamples(this.out);
          this.out = new Float32Array(this.tenth);
          this.outLen = 0;
        }
      }
    }
  }

  reset(): void {
    this.carrySum = 0;
    this.carryCount = 0;
    this.outLen = 0;
  }
}

interface Capture {
  start(processId: number, callback: (chunk: Buffer) => void): void;
  startSystemAudio(callback: (chunk: Buffer) => void, excludeProcessId?: number): void;
  stop(): void;
}

function newCapture(): Capture | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const loopback = require('loopback-capture') as { LoopbackCapture: new () => Capture };
    return new loopback.LoopbackCapture();
  } catch {
    return null;
  }
}

/** What listen-in is hearing: one app, or everything but this one. */
export type CallSource = { kind: 'app'; name: string } | { kind: 'all-but-us' };

export class CallAppSound {
  private capture: Capture | null = null;
  private starting = false;
  private generation = 0;
  private readonly downmix: Downmix;

  constructor(
    onSamples: (samples: Float32Array) => void,
    private readonly find: () => Promise<RunningProcess[]> = runningCallApps,
    private readonly make: () => Capture | null = newCapture,
  ) {
    this.downmix = new Downmix(onSamples);
  }

  get running(): boolean {
    return this.capture !== null;
  }

  /** Starts recording: the call app's sound if one runs, else all but ours; null when neither could start. */
  async start(allButUs = false): Promise<CallSource | null> {
    if (this.capture || this.starting) return null;
    const capture = this.make();
    if (!capture) return null;
    this.starting = true;
    const generation = ++this.generation;
    const take = (chunk: Buffer) => {
      if (generation === this.generation) this.downmix.take(chunk);
    };
    this.downmix.reset();
    try {
      const app = allButUs ? null : pickCallApp(await this.find());
      if (generation !== this.generation) return null;
      if (app) {
        try {
          capture.start(app.pid, take);
          this.capture = capture;
          return { kind: 'app', name: app.name };
        } catch {
          // Too old a Windows for per-app capture: all but ours is tried next, and fails the same way.
        }
      }
      try {
        capture.startSystemAudio(take, process.pid);
        this.capture = capture;
        return { kind: 'all-but-us' };
      } catch {
        return null;
      }
    } finally {
      if (generation === this.generation) this.starting = false;
    }
  }

  stop(): void {
    this.generation += 1;
    this.starting = false;
    const capture = this.capture;
    this.capture = null;
    try {
      capture?.stop();
    } catch {
      // Stopping is best effort.
    }
    this.downmix.reset();
  }
}
