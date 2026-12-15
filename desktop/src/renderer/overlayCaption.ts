/** One temporary bubble. Only the source currently showing can take it down.
 * The full reply stays in conversation history. */
type Source = 'writing' | 'live' | 'voice' | 'text';
const TEXT_MS = 5000;
const WAIT_FOR_AUDIO_MS = 9000;

export class OverlayCaption {
  private source: Source | null = null;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly draw: (text: string) => void) {}

  clear(source?: Source): void {
    if (source && source !== this.source) return;
    clearTimeout(this.timer);
    this.source = null;
    this.draw('');
  }

  show(source: Source, text: string): void {
    if (!text) return this.clear(source);
    this.source = source;
    this.draw(text);
    this.expireAfter(source === 'text' ? TEXT_MS : source === 'voice' ? WAIT_FOR_AUDIO_MS : 0);
  }

  /** Playback normally clears the line. Bound the wait if the frame disappears. */
  playing(seconds: number): void {
    if (this.source === 'voice' && Number.isFinite(seconds) && seconds > 0) {
      this.expireAfter(seconds * 1000 + 1000);
    }
  }

  finished(failed: boolean): void {
    if (this.source !== 'voice') return;
    if (!failed) return this.clear();
    // If audio failed, give them the same reading time as a silent reply.
    this.source = 'text';
    this.expireAfter(TEXT_MS);
  }

  private expireAfter(ms: number): void {
    clearTimeout(this.timer);
    if (ms > 0) this.timer = setTimeout(() => this.clear(), ms);
  }
}
