import type { Hearing, Listener } from './hearing';
import { hasSpeech, type LocalSpeech, LocalUtterances } from './localSpeech';

type Ears = Pick<Hearing, 'ready' | 'prepare' | 'setListener' | 'restart' | 'hear'>;
type Speech = Pick<LocalSpeech, 'ready' | 'prepare' | 'transcribe'>;

/**
 * Whisper works on clips. A preview during a long line lets LiveTalk judge
 * interruptions against the words playing now. LiveTalk keeps its listener
 * when a preview cuts in, so the final result can still finish the same turn.
 */
export class WhisperTalk implements Ears {
  private readonly speech: Speech;
  private readonly notice: (text: string) => void;
  private readonly lines = new LocalUtterances(
    samples => this.submit(samples, true),
    samples => this.submit(samples, false),
  );
  private listener: Listener | null = null;
  private session = new AbortController();
  private decoding = false;
  private pending?: Float32Array;
  private partial = '';
  private warned = false;

  constructor(speech: Speech, notice: (text: string) => void) {
    this.speech = speech;
    this.notice = notice;
  }

  get ready(): boolean { return this.speech.ready; }

  prepare(progress?: (fraction: number) => void): Promise<void> {
    return this.speech.prepare(progress, this.session.signal);
  }

  setListener(listener: Listener | null): void {
    if (listener && listener === this.listener) return;
    this.restart();
    this.listener = listener;
  }

  hear(samples: Float32Array): void {
    // Take a copy in the splitter before the listen-in worker transfers the same buffer.
    if (this.listener && this.ready) this.lines.accept(samples);
  }

  restart(): void {
    this.session.abort();
    this.session = new AbortController();
    this.pending = undefined;
    this.lines.reset();
    this.partial = '';
    this.warned = false;
  }

  close(): void {
    // The caller may still be using the same model for push-to-talk.
    this.setListener(null);
  }

  private submit(samples: Float32Array, final: boolean) {
    if (this.decoding) {
      // Skip speculative work when behind. Keep at most one waiting utterance.
      if (final) this.pending = samples;
      return;
    }
    if (!final && !hasSpeech(samples)) return;
    void this.read(samples, final, this.session.signal);
  }

  private async read(samples: Float32Array, final: boolean, signal: AbortSignal) {
    this.decoding = true;
    try {
      const words = (await this.speech.transcribe(samples, signal)).trim();
      if (signal.aborted || !this.listener || (!final && this.pending)) return;
      this.warned = false;
      const previous = this.partial;
      if (final) this.partial = '';
      // Avoid turning non-speech labels or repeated fragments into a new turn.
      if (!/[a-z0-9]/i.test(words) || /^(?:\[[^\]]*\]|\([^)]*\)|<\|[^|]*\|>|♪.*♪)[.!?]*$/i.test(words)
          || /\b(.{2,48}?)(?:\s+\1){5}/i.test(words)) {
        if (final && previous) this.listener('', true);
        return;
      }
      if (!final && previous === words) return;
      if (!final) this.partial = words;
      this.listener(words, final);
    } catch {
      if (!signal.aborted && final && this.partial) {
        this.partial = '';
        this.listener?.('', true);
      }
      if (!signal.aborted && !this.warned) {
        this.warned = true;
        this.notice('Whisper could not hear that line. Try speaking again or restart live talk.');
      }
    } finally {
      this.decoding = false;
      const next = this.pending;
      this.pending = undefined;
      if (next && this.listener && this.ready) this.submit(next, true);
    }
  }
}
