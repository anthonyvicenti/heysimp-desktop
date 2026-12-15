/**
 * Plays a clip of the character's voice inside the avatar page, and says how
 * loud it is right now so the mouth can follow it.
 *
 * A replay and a call both play here (`play`): the page has the sound, so it
 * measures the level directly.
 *
 * Sound handed to the phone is heard a moment later (a tenth of a second or
 * more). Everything here keeps to when it is heard: the level is measured
 * that much late, and `started` and `ended` are said that much late, so her
 * mouth, her face and the captions do not run ahead of her voice.
 */
import { bytesOfBase64, firstSoundAt, loudness, MAX_OUTPUT_DELAY_SECONDS, outputDelay } from './clipAudio';
import type { PlaybackStatus } from './protocol';

/** Enough samples for a steady level at any sample rate (about 20 ms). */
const LEVEL_WINDOW = 1024;
/** If the browser will not start audio in this time, it is not going to. */
const RESUME_TIMEOUT_MS = 1500;

export class VoicePlayer {
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  /** Holds the sound back, on its way to being measured, by as long as it takes to be heard. */
  private delay: DelayNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  /** The clip asked for and not yet finished: being decoded, or playing. */
  private current: string | null = null;
  /** Bumped on every play and stop, so a slow decode cannot start a stale clip. */
  private generation = 0;
  /** Waiting for the start, or the end, of a clip to be heard. */
  private heardTimers: ReturnType<typeof setTimeout>[] = [];
  private delayNoted = false;
  private readonly window = new Float32Array(LEVEL_WINDOW);
  private readonly report: (id: string, status: PlaybackStatus, seconds?: number) => void;

  /** `seconds` comes with `started`: how much sound is about to be heard. */
  constructor(report: (id: string, status: PlaybackStatus, seconds?: number) => void) {
    this.report = report;
  }

  /** True while sound is coming out, or about to. */
  get playing(): boolean {
    return this.source !== null;
  }

  /**
   * Play a clip, in place of whatever was playing. Every clip gets exactly one
   * last word: ended or failed.
   */
  async play(id: string, base64: string): Promise<void> {
    this.stop();
    const generation = ++this.generation;
    this.current = id;
    try {
      const context = this.audio();
      if (context.state !== 'running') await resumeOrGiveUp(context);
      const buffer = await context.decodeAudioData(bytesOfBase64(base64).buffer);
      if (generation !== this.generation) return; // Stopped or replaced while decoding.

      const lag = outputDelay(context.baseLatency, context.outputLatency);
      this.delay!.delayTime.value = lag;
      this.note(context, lag);

      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.connect(this.delay!);
      source.onended = () => {
        if (this.source !== source) return;
        // The last of it is still on its way out of the speaker.
        this.whenHeard(lag, () => {
          if (this.source !== source) return;
          this.source = null;
          this.current = null;
          source.disconnect();
          this.report(id, 'ended');
        });
      };
      this.source = source;
      const from = firstSoundAt(buffer.getChannelData(0), buffer.sampleRate);
      source.start(0, from);
      this.whenHeard(lag, () => {
        if (this.source === source) this.report(id, 'started', Math.max(0, buffer.duration - from));
      });
    } catch {
      if (generation !== this.generation) return;
      this.current = null;
      this.report(id, 'failed');
    }
  }

  stop(): void {
    this.generation += 1;
    for (const timer of this.heardTimers) clearTimeout(timer);
    this.heardTimers = [];
    const id = this.current;
    const source = this.source;
    this.current = null;
    this.source = null;
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
      source.disconnect();
    }
    if (id !== null) this.report(id, 'ended');
  }

  /** Loudness of what is being heard this instant. 0 when nothing is. */
  level(): number {
    if (!this.source || !this.analyser) return 0;
    this.analyser.getFloatTimeDomainData(this.window);
    return loudness(this.window);
  }

  private whenHeard(lag: number, then: () => void): void {
    const timer = setTimeout(() => {
      this.heardTimers = this.heardTimers.filter((waiting) => waiting !== timer);
      then();
    }, lag * 1000);
    this.heardTimers.push(timer);
  }

  /** Once, for the logs: whether the lip-sync is working from a measured delay or an assumed one. */
  private note(context: AudioContext, lag: number): void {
    if (this.delayNoted) return;
    this.delayNoted = true;
    const measured = context.outputLatency > 0 ? 'reported by the phone' : 'assumed';
    console.info(`[avatar] sound is heard ${Math.round(lag * 1000)} ms after it is played (${measured})`);
  }

  /** Made on first use: most sessions never replay anything. */
  private audio(): AudioContext {
    if (!this.context) {
      const context = new AudioContext();
      // The clip goes straight to the speaker. A copy, held back by as long as
      // that takes to be heard, goes to the analyser, which ends in a muted
      // output only so that the browser keeps it running.
      const delay = context.createDelay(MAX_OUTPUT_DELAY_SECONDS + 0.1);
      const analyser = context.createAnalyser();
      analyser.fftSize = LEVEL_WINDOW;
      const mute = context.createGain();
      mute.gain.value = 0;
      delay.connect(analyser);
      analyser.connect(mute);
      mute.connect(context.destination);
      this.context = context;
      this.delay = delay;
      this.analyser = analyser;
    }
    return this.context;
  }
}

function resumeOrGiveUp(context: AudioContext): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('audio did not start')), RESUME_TIMEOUT_MS);
    context.resume().then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
