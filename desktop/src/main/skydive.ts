import type { Rect } from '../lib/geometry';
import type { PlaybackStatus } from '../lib/ipc';
import type { SkydiveSample, watchSkydive } from './skydiveProbe';

const GAP = 8;
const SETTLE_MS = 1000;

/** Both rectangles are in screen DIPs. Prefer either side, then below or above a wide bar. */
export function skydiveBounds(bar: Rect, area: Rect): Rect {
  const width = Math.min(152, area.width);
  const height = Math.min(160, area.height);
  const right = area.x + area.width - width;
  const bottom = area.y + area.height - height;
  const after = bar.x + bar.width + GAP;
  const before = bar.x - width - GAP;
  const below = bar.y + bar.height + GAP;
  const above = bar.y - height - GAP;
  let x = bar.x + (bar.width - width) / 2;
  let y = bar.y + (bar.height - height) / 2;
  if (after <= right) x = after;
  else if (before >= area.x) x = before;
  else if (below <= bottom || (above < area.y && below - bottom <= area.y - above)) y = below;
  else y = above;
  return {
    x: Math.round(Math.min(right, Math.max(area.x, x))),
    y: Math.round(Math.min(bottom, Math.max(area.y, y))),
    width,
    height,
  };
}

interface SkydivePorts {
  watch: typeof watchSkydive;
  /** null restores normal placement. Bounds from the Windows helper use physical pixels. */
  dock(bounds: Rect | null): void;
  visible(): boolean;
  synthesize(text: string, signal: AbortSignal): Promise<string>;
  play(id: string, audio: string): void;
  stop(): void;
  changed(): void;
  now?: () => number;
}

function replyLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim().replace(/^HeySimp says:\s*/i, '').slice(0, 600);
}

/** Only the selected voice sees the line. No chat turn, history, or copied text in status. */
export class SkydiveCompanion {
  private windowId = '';
  private watching?: () => void;
  private retry?: NodeJS.Timeout;
  private generation = 0;
  private enabled = false;
  private read = false;
  private failure = false;
  private candidate = '';
  private since = 0;
  private spoken = '';
  private manual = false;
  private synthesis?: AbortController;
  private clip = '';
  private sequence = 0;
  private message = '';

  constructor(private readonly ports: SkydivePorts) {}

  get active(): boolean {
    return Boolean(this.windowId);
  }

  get status(): string {
    if (this.message) return this.message;
    if (this.failure) return 'Window detection unavailable. Retrying…';
    if (!this.active) return 'Waiting for Skydive to open.';
    return this.read ? 'Following Skydive. Waiting for an accessible reply.' : 'Following Skydive.';
  }

  configure(enabled: boolean, read: boolean): void {
    if (this.enabled === enabled && this.read === (enabled && read)) return;
    this.enabled = enabled;
    this.read = enabled && read;
    this.failure = false;
    this.cancel();
    this.stopWatch();
    if (enabled) this.startWatch();
    else this.detach();
    this.ports.changed();
  }

  private stopWatch(): void {
    ++this.generation;
    clearTimeout(this.retry);
    this.watching?.();
    this.watching = undefined;
  }

  private startWatch(): void {
    const generation = this.generation;
    this.watching = this.ports.watch(this.read, sample => {
      if (generation !== this.generation) return;
      if (this.failure) {
        this.failure = false;
        this.ports.changed();
      }
      this.observe(sample);
    }, () => {
      if (generation !== this.generation) return;
      this.stopWatch();
      this.failure = true;
      this.detach();
      this.ports.changed();
      this.retry = setTimeout(() => this.startWatch(), 10_000);
    });
  }

  private detach(): void {
    if (!this.active) return;
    this.cancel();
    this.windowId = '';
    this.spoken = '';
    this.ports.dock(null);
    this.ports.changed();
  }

  private observe(sample: SkydiveSample | null): void {
    if (!sample) return this.detach();
    const entering = this.windowId !== sample.id;
    if (entering) {
      this.cancel();
      this.windowId = sample.id;
      this.spoken = '';
    }
    this.ports.dock(sample.bounds);
    if (entering) this.ports.changed();

    // Wait for repeated, unchanged observations. A single stale frame can never trigger speech.
    const text = this.read && this.ports.visible() && sample.reply ? replyLine(sample.reply) : '';
    if (!text || text === this.spoken || this.manual) {
      this.candidate = '';
      return;
    }
    const now = this.ports.now?.() ?? Date.now();
    if (this.candidate !== text) {
      this.candidate = text;
      this.since = now;
    } else if (now - this.since >= SETTLE_MS) {
      this.spoken = text;
      void this.say(text);
    }
  }

  /** Explicit tray action only. Never watch or automatically read the clipboard. */
  readCopied(getText: () => string): void {
    if (!this.read) return;
    const line = replyLine(getText().slice(0, 4096));
    if (!line) return this.report('Copy a text reply first.');
    // A manual read supersedes the current candidate. Keep clipboard contents
    // out of the auto-read history and never interrupt it with the same note.
    if (this.candidate) this.spoken = this.candidate;
    void this.say(line, true);
  }

  private report(message: string): void {
    this.message = message;
    this.ports.changed();
  }

  private async say(text: string, manual = false): Promise<void> {
    this.cancel();
    this.manual = manual;
    const controller = new AbortController();
    this.synthesis = controller;
    this.report('Preparing voice…');
    try {
      const audio = await this.ports.synthesize(text, controller.signal);
      if (controller.signal.aborted) return;
      if (!audio) return this.report('Voice unavailable. Check your voice in Settings.');
      this.clip = (this.active ? 'skydive-' : 'copied-') + ++this.sequence;
      this.ports.play(this.clip, audio);
    } catch {
      if (!controller.signal.aborted) this.report('Could not speak the reply. Check your voice in Settings.');
    } finally {
      if (this.synthesis === controller) {
        this.synthesis = undefined;
        if (!this.clip) this.manual = false;
      }
    }
  }

  playback(id: string, status: PlaybackStatus): void {
    if (id !== this.clip || !id) return;
    if (status !== 'started') {
      this.clip = '';
      this.manual = false;
    }
    this.report(status === 'started' ? 'Speaking…' : status === 'failed' ? 'Voice playback failed.' : '');
  }

  cancel(): void {
    this.candidate = '';
    this.manual = false;
    this.synthesis?.abort();
    this.synthesis = undefined;
    if (this.clip) this.ports.stop();
    this.clip = '';
    if (this.message) this.report('');
  }

  close(): void {
    this.stopWatch();
    this.cancel();
  }
}
