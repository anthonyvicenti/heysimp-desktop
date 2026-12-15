import { cues, readMs } from '../../../engine/lib/captions.ts';
import { cueTimes, type CueTiming } from '../../../engine/lib/faceCues.ts';
import type { ClipFace, PlaybackStatus, SaidPayload } from '../lib/ipc';

/**
 * One owner for the face while a reply plays. Only a matching start can
 * start its clock. A failed clip uses the reading clock from that point.
 */
export class OverlayCues {
  private pending: SaidPayload | ClipFace | null = null;
  private current = '';
  private timers: ReturnType<typeof setTimeout>[] = [];

  constructor(
    private readonly send: (command: Record<string, unknown>) => void,
    private readonly caption: (text: string) => void,
  ) {}

  get active(): boolean { return !!this.current || !!this.pending; }

  clear(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    if (this.current) this.send({ type: 'expression', id: null });
    this.pending = null;
    this.current = '';
  }

  expect(line: SaidPayload | ClipFace): void {
    this.clear();
    this.pending = line;
    if ('audio' in line && !line.audio) this.playback(line.id, 'failed', 0);
  }

  /** A call had no speech, or this clip could not start. Repeated snapshots are common. */
  words(line: ClipFace): void {
    if (line.id === this.current) return;
    this.expect(line);
    this.playback(line.id, 'failed', 0);
  }

  playback(id: string, status: PlaybackStatus, seconds: number): void {
    if (status === 'ended') {
      if (this.current === id || this.pending?.id === id) this.clear();
      return;
    }
    const line = this.pending;
    if (!line || line.id !== id) return;
    this.pending = null;
    this.current = id;
    this.send({ type: 'emotion', emotion: line.emotion });
    if (!('text' in line)) {
      if (line.expression) this.send({ type: 'expression', id: line.expression, key: id });
      return;
    }
    const written = status === 'failed';
    const timing: CueTiming = written
      ? { kind: 'written', since: 0 }
      : { kind: 'voiced', startedAt: 0, durationMs: seconds * 1000 };
    const list = line.expressions ?? [];
    const times = cueTimes(list, line.text, timing);
    const schedule = (after: number, run: () => void) => {
      if (after <= 0) run();
      else this.timers.push(setTimeout(() => { if (this.current === id) run(); }, after));
    };
    if (written) {
      let at = 0;
      for (const text of cues(line.text)) {
        schedule(at, () => this.caption(text));
        at += readMs(text);
      }
      schedule(at + 1500, () => { this.caption(''); this.clear(); });
    }
    times.forEach((at, index) => schedule(at, () =>
      this.send({ type: 'expression', id: list[index]!.id, key: id + ':' + index })));
  }
}
