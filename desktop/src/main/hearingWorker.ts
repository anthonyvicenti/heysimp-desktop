/**
 * The recogniser's own thread (worker_threads), so that hearing never holds up
 * the main process: scripts/build.mjs builds this file as
 * dist/src/main/hearingWorker.js, and hearing.ts starts it when a model is
 * first wanted. sherpa-onnx, the speech model and the speaker model
 * (voices.ts) are loaded here and nowhere else.
 *
 * The main process sends messages (ToWorker) and gets answers (FromWorker):
 *
 * - `load` / `voices`: load the speech model / the speaker model. Answered
 *   with `loaded` / `voices-loaded`, or `failed` and why.
 * - `hear`: samples for one sound (a stream of the recogniser, by number).
 *   Answered with `heard`: finished lines (with their own sound and
 *   voice prints on the call), then any new words still being spoken.
 * - `restart`: forget what is half heard of a sound. Answered with `heard`,
 *   final and empty: the line is over.
 *
 * Everything with a `seq` is answered exactly once, in the order it came, so
 * the main process always knows which sound an answer is about.
 */
import path from 'node:path';
import { isMainThread, parentPort } from 'node:worker_threads';

import { type FromWorker, type HeardLine, MIN_SPEECH_SECONDS, SAMPLE_RATE, speechOnly, tidy, type ToWorker } from './audioMath';
import { CallLines, type Recognition } from './callLines';

export type { FromWorker, ToWorker };

/** The most samples taken in one go (a second's worth): the window sends about a tenth of that. */
const MAX_CHUNK = SAMPLE_RATE;

export interface Recognizer {
  createStream(): Stream;
  isReady(stream: Stream): boolean;
  decode(stream: Stream): void;
  isEndpoint(stream: Stream): boolean;
  reset(stream: Stream): void;
  getResult(stream: Stream): Recognition;
}
export interface Stream {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void;
}
export interface Extractor {
  createStream(): { acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void; inputFinished(): void };
  isReady(stream: unknown): boolean;
  compute(stream: unknown, enableExternalBuffer?: boolean): Float32Array;
}

/** What loads the models: sherpa-onnx in the thread, stand-ins in tests. */
export interface Models {
  recognizer(dir: string): Recognizer;
  extractor(file: string): Extractor;
}

/** One sound being followed: its place in the speech, and the sound of the line under way (when kept). */
interface Line {
  stream: Stream;
  call: CallLines | null;
}

/** The thread's work: messages in, answers out. */
export class Recognising {
  private recognizer: Recognizer | null = null;
  private extractor: Extractor | null = null;
  private readonly lines = new Map<number, Line>();

  constructor(
    private readonly models: Models,
    /** `transfer`: buffers handed over with the answer, not copied. */
    private readonly post: (message: FromWorker, transfer?: ArrayBuffer[]) => void,
  ) {}

  take(message: ToWorker): void {
    switch (message.type) {
      case 'load':
        try {
          this.recognizer ??= this.models.recognizer(message.dir);
          this.post({ type: 'loaded' });
        } catch (failure) {
          this.post({ type: 'failed', what: 'load', message: reason(failure) });
        }
        break;
      case 'voices':
        try {
          this.extractor ??= this.models.extractor(message.file);
          this.post({ type: 'voices-loaded' });
        } catch (failure) {
          this.post({ type: 'failed', what: 'voices', message: reason(failure) });
        }
        break;
      case 'hear':
        this.hear(message.seq, message.stream, message.samples, message.keepAudio);
        break;
      case 'restart':
        // Its stream goes, with what was half heard and any sound kept; the next samples start another.
        this.lines.delete(message.stream);
        this.post({ type: 'heard', seq: message.seq, lines: [{ text: '', isFinal: true }] });
        break;
    }
  }

  /** Samples, 16 kHz mono, -1..1. */
  private hear(seq: number, id: number, samples: Float32Array, keepAudio: boolean): void {
    const recognizer = this.recognizer;
    if (!recognizer) {
      this.post({ type: 'heard', seq, lines: [{ text: '', isFinal: false }] });
      return;
    }
    let line = this.lines.get(id);
    if (!line) {
      line = { stream: recognizer.createStream(), call: keepAudio ? new CallLines() : null };
      this.lines.set(id, line);
    }
    const { stream, call } = line;
    const lines: HeardLine[] = [];
    const extractor = this.extractor;
    const embed = extractor ? (samples: Float32Array) => this.embed(extractor, samples) : null;
    for (let i = 0; i < samples.length;) {
      const chunk = samples.slice(i, i + Math.min(MAX_CHUNK, call?.room ?? MAX_CHUNK));
      i += chunk.length;
      stream.acceptWaveform({ samples: chunk, sampleRate: SAMPLE_RATE });
      if (!call && i < samples.length) continue;
      while (recognizer.isReady(stream)) recognizer.decode(stream);
      const result = recognizer.getResult(stream);
      const endpoint = recognizer.isEndpoint(stream);
      if (call) {
        if (call.add(chunk, result, endpoint, embed, lines)) recognizer.reset(stream);
      } else {
        lines.push({ text: tidy(result.text), isFinal: endpoint });
        if (endpoint) recognizer.reset(stream);
      }
    }
    const transfer: ArrayBuffer[] = [];
    for (const heard of lines) {
      if (!heard.audio) continue;
      transfer.push(heard.audio.buffer as ArrayBuffer);
      if (!embed) continue;
      const speech = speechOnly(heard.audio, MIN_SPEECH_SECONDS);
      heard.print = speech.length ? embed(speech) : null;
      if (heard.print) transfer.push(heard.print.buffer as ArrayBuffer);
    }
    this.post({ type: 'heard', seq, lines }, transfer);
  }

  private embed(extractor: Extractor, speech: Float32Array): Float32Array | null {
    try {
      const stream = extractor.createStream();
      stream.acceptWaveform({ samples: speech, sampleRate: SAMPLE_RATE });
      stream.inputFinished();
      if (!extractor.isReady(stream)) return null;
      // Electron refuses the native module's shared buffers: a copy.
      return extractor.compute(stream, false);
    } catch {
      return null;
    }
  }
}

function reason(failure: unknown): string {
  return failure instanceof Error && failure.message ? failure.message : String(failure);
}

/** sherpa-onnx itself: a native module, loaded when the first model is. */
function sherpa(): Models {
  const load = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('sherpa-onnx-node') as {
      OnlineRecognizer: new (config: unknown) => Recognizer;
      SpeakerEmbeddingExtractor: new (config: unknown) => Extractor;
    };
  return {
    recognizer: (dir) =>
      new (load().OnlineRecognizer)({
        featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
        modelConfig: {
          transducer: {
            encoder: path.join(dir, 'encoder.onnx'),
            decoder: path.join(dir, 'decoder.onnx'),
            joiner: path.join(dir, 'joiner.onnx'),
          },
          tokens: path.join(dir, 'tokens.txt'),
          numThreads: 2,
          provider: 'cpu',
          debug: 0,
        },
        decodingMethod: 'greedy_search',
        enableEndpoint: true,
        // A pause this long after speech ends a stretch of it; the call adds its own short wait.
        rule1MinTrailingSilence: 2.4,
        rule2MinTrailingSilence: 0.6,
        rule3MinUtteranceLength: 30,
      }),
    extractor: (file) => new (load().SpeakerEmbeddingExtractor)({ model: file, numThreads: 1, debug: false, provider: 'cpu' }),
  };
}

// Run as the thread (not when a test imports this file for Recognising).
if (!isMainThread && parentPort) {
  const port = parentPort;
  const work = new Recognising(sherpa(), (message, transfer = []) => {
    try {
      port.postMessage(message, transfer);
    } catch {
      // A buffer that can't be handed over is copied.
      port.postMessage(message);
    }
  });
  port.on('message', (message: ToWorker) => work.take(message));
}
