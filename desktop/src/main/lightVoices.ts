/**
 * The light local voices: Phonon 31M (Gradium, Apache 2.0) and Pocket TTS 18M
 * (Kyutai, CC BY 4.0). Both run on the processor alone, through one small
 * WebAssembly engine in a thread of its own (lightVoiceWorker.ts), and make a
 * line sooner than the full Pocket TTS model. They cannot copy a voice clip.
 *
 * A model is downloaded once, the first time one of its voices is picked.
 * Only the model in use is kept in memory.
 */
import { existsSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { downloadChecked, outsideArchive, type ModelPart } from './hearing';
import type { FromLightWorker, LightWorkerData, ToLightWorker } from './lightVoiceWorker';

interface LightModel {
  folder: string;
  base: string;
  weights: ModelPart;
  tokenizer: ModelPart;
  /** The engine's settings for the model: a file that comes with it, or written out here. */
  config: ModelPart | object;
}

/** Not in Kyutai's download: the same shapes as its english_18m_2026-10.yaml, in the engine's words. */
const POCKET_18M_CONFIG = {
  languages: ['en'],
  flow_lm: {
    d_model: 512, num_heads: 8, num_layers: 8, dim_feedforward: 512, max_period: 10_000, n_bins: 4_000,
    lut_dim: 512, flow_dim: 192, flow_depth: 4, ldim: 32, flow_type: 'drifting', z_dim: 64,
  },
  mimi: {
    channels: 1, sample_rate: 24_000, frame_rate: 12.5, dimension: 128, inner_dim: 32, quantizer_dimension: 32,
    quantizer_output_dimension: 128, n_filters: 32, n_residual_layers: 1, ratios: [6, 5, 4], kernel_size: 3,
    last_kernel_size: 3, residual_kernel_size: 3, dilation_base: 2, compress: 2, transformer_d_model: 128,
    transformer_num_heads: 4, transformer_num_layers: 12, transformer_layer_scale: 0.01, transformer_context: 50,
    transformer_max_period: 10_000, transformer_dim_feedforward: 384,
  },
  lsd_decode_steps: 1,
  eos_threshold: -1,
  model_id: null,
};

const PHONON: LightModel = {
  folder: 'phonon-31m-en',
  base: 'https://huggingface.co/gradium/phonon-31m-en/resolve/92741c5b07d085ff840e26fea8ce43110b87852f',
  weights: { name: 'model.q8.gguf', bytes: 64_512_352, sha256: 'a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae' },
  tokenizer: { name: 'tokenizer.json', bytes: 277_967, sha256: '691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936' },
  config: { name: 'config.json', bytes: 4_634, sha256: 'b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85' },
};
const POCKET_18M: LightModel = {
  folder: 'pocket-tts-18m',
  base: 'https://huggingface.co/kyutai/pocket-tts-without-voice-cloning/resolve/0fc18535ef60b43603130f82832a2b6dbbe6b04b/languages/english_18m_2026-10',
  weights: { name: 'model.safetensors', bytes: 111_728_528, sha256: '599329dcea2f2a8d17b575e1c6e11b78822453c9073040d55c26faadf4883188' },
  tokenizer: { name: 'tokenizer.json', bytes: 245_020, sha256: 'f498428e1eafee50492f7be13dc9bfafcfc12e508cd0eb1b01c92ecd5d8c6687' },
  config: POCKET_18M_CONFIG,
};

export interface LightVoice {
  id: string;
  name: string;
  gender: 'female' | 'male';
  description: string;
  /** The full Pocket TTS voice to speak with until this one is downloaded. */
  standIn: string;
}
interface LightVoiceSpec extends LightVoice {
  model: LightModel;
  sample: ModelPart;
}

const pocket18m = (id: string, name: string, bytes: number, sha256: string): LightVoiceSpec => ({
  id: `pocket18m-${id}`,
  name: `Pocket 18M · ${name}`,
  gender: 'female',
  description: `${name}, quicker and lighter (116 MB download)`,
  standIn: id,
  model: POCKET_18M,
  sample: { name: `embeddings/${id}.safetensors`, bytes, sha256 },
});

/** Pocket 18M has the voices the starter characters use. */
const VOICES: readonly LightVoiceSpec[] = [
  {
    id: 'phonon',
    name: 'Phonon',
    gender: 'female',
    description: 'Natural and light (65 MB download)',
    standIn: 'fantine',
    model: PHONON,
    sample: { name: 'default-voice.safetensors', bytes: 256_136, sha256: 'dc537478eaadc1a5257fcda2e3501ab81e14c111a5d95a5838f350db2afd0f1a' },
  },
  pocket18m('fantine', 'Fantine', 4_295_064, '8d696e34736e9405659307543f510433a82482bfe81cca11a4f55b4f2427b791'),
  pocket18m('eve', 'Eve', 4_098_456, '2c586e8153137a129dd79d9e4405bb7fc98a499f7026dcb60f7fa59d27a082d3'),
  pocket18m('jane', 'Jane', 4_884_888, '5893d033a611f18b3b12fd6deb199532373e136244c92d993da0d26c61fce4ca'),
  pocket18m('alba', 'Alba', 4_163_992, '11554cbe9f3d3a3e10722932df9952bb44928e534f7af3200524659166b5627a'),
  pocket18m('anna', 'Anna', 5_081_496, 'd4c2f3660183b58d6fedd428ad59ba07ff4ea9f26a16295aba127e281c746450'),
];
const BY_ID = new Map(VOICES.map((voice) => [voice.id, voice]));

export const LIGHT_VOICES: readonly LightVoice[] = VOICES.map(
  ({ id, name, gender, description, standIn }) => Object.freeze({ id, name, gender, description, standIn }),
);

export function lightVoice(id: string | undefined): LightVoice | undefined {
  return id === undefined ? undefined : BY_ID.get(id);
}

/** Two helpers read twice as fast as one thread; more gain little and take cores from a game. */
export function lightHelpers(cores = availableParallelism()): number {
  return cores >= 6 ? 2 : 1;
}

/** Dashes and curly quotes were not in the models' training: said as a pause, and as plain quotes. */
export function plainForVoice(text: string): string {
  return text.replace(/\s*[–—]+\s*/g, ', ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').trim();
}

/** Seconds of quiet kept before the first word, after the last one, and at most between two. */
const LEAD = 0.05;
const TAIL = 0.15;
const LONGEST_PAUSE = 0.45;

/**
 * Takes out quiet nobody wants to wait for. These models start a line with up
 * to 0.7 s of it, and now and then stop for two seconds between sentences.
 * Pauses of a normal length are left as they were spoken.
 */
export function trimQuiet(samples: Float32Array, sampleRate: number): Float32Array {
  const step = Math.round(sampleRate / 100);
  const levels: number[] = [];
  for (let at = 0; at < samples.length; at += step) {
    let power = 0;
    const end = Math.min(at + step, samples.length);
    for (let i = at; i < end; i += 1) power += (samples[i] ?? 0) ** 2;
    levels.push(Math.sqrt(power / (end - at)));
  }
  const quiet = levels.reduce((a, b) => Math.max(a, b), 0) * 0.02;
  const steps = (time: number): number => Math.round(time * 100);
  const keep: [number, number][] = [];
  let from = -1;
  let last = -1;
  levels.forEach((level, i) => {
    if (level <= quiet) return;
    if (from < 0) from = Math.max(0, i - steps(LEAD));
    else if (i - last - 1 > steps(LONGEST_PAUSE)) {
      const half = Math.floor(steps(LONGEST_PAUSE) / 2);
      keep.push([from, last + 1 + half]);
      from = i - half;
    }
    last = i;
  });
  if (last < 0) return samples;
  keep.push([from, last + 1 + steps(TAIL)]);
  const parts = keep.map(([a, b]) => samples.subarray(a * step, b * step));
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The thread as used here: a worker_threads Worker, or a stand-in in tests. */
export interface LightThread {
  postMessage(message: ToLightWorker): void;
  on(event: 'message', listener: (message: FromLightWorker) => void): unknown;
  on(event: 'error', listener: (failure: Error) => void): unknown;
  on(event: 'exit', listener: () => void): unknown;
  terminate(): unknown;
}
export interface LightVoicesPorts {
  thread?: (data: LightWorkerData) => LightThread;
  download?: typeof downloadChecked;
}

interface Waiting {
  resolve: (samples: Float32Array) => void;
  reject: (failure: Error) => void;
}
interface Running {
  model: LightModel;
  thread: LightThread;
  ready: Promise<number>;
  lines: Map<number, Waiting>;
}

function startThread(data: LightWorkerData): LightThread {
  return new Worker(outsideArchive(path.join(__dirname, 'lightVoiceWorker.js')), { workerData: data });
}

export class LightVoices {
  private running?: Running;
  private lastId = 0;
  private readonly downloads = new Map<string, Promise<void>>();

  /** `folder`: where the app keeps its models. */
  constructor(private readonly folder: string, private readonly ports: LightVoicesPorts = {}) {}

  isInstalled(id: string): boolean {
    const voice = BY_ID.get(id);
    return !!voice && this.missing(voice).length === 0;
  }

  /** Downloads what the voice still needs. Callers that ask at once share the download. */
  async install(id: string): Promise<void> {
    const voice = this.voice(id);
    // Looks again after each part: someone else may have fetched the next one meanwhile.
    for (let next = this.missing(voice)[0]; next; next = this.missing(voice)[0]) {
      const { folder, base, parts } = next;
      let task = this.downloads.get(folder);
      if (!task) {
        task = (this.ports.download ?? downloadChecked)(base, parts, this.folder, folder, `the ${voice.name} voice`)
          .finally(() => this.downloads.delete(folder));
        this.downloads.set(folder, task);
      }
      await task;
    }
  }

  /** Loads the voice's model, so that the first line comes as soon as the rest. */
  async warmup(id: string): Promise<void> {
    await this.speak('Hi.', id);
  }

  async speak(text: string, id: string, signal?: AbortSignal): Promise<{ samples: Float32Array; sampleRate: number }> {
    signal?.throwIfAborted();
    const voice = this.voice(id);
    if (!this.isInstalled(id)) throw new Error(`The ${voice.name} voice is not downloaded yet.`);
    const running = this.start(voice.model);
    const line = this.lastId += 1;
    let stop = (): void => {};
    try {
      const samples = await new Promise<Float32Array>((resolve, reject) => {
        running.lines.set(line, { resolve, reject });
        stop = () => {
          if (running.lines.has(line)) running.thread.postMessage({ type: 'cancel', id: line });
          reject(signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
        };
        signal?.addEventListener('abort', stop, { once: true });
        running.thread.postMessage({ type: 'speak', id: line, text: plainForVoice(text), voiceFile: this.sampleFile(voice) });
      });
      if (!samples.length) throw new Error(`The ${voice.name} voice returned no sound.`);
      const sampleRate = await running.ready;
      return { samples: trimQuiet(samples, sampleRate), sampleRate };
    } finally {
      running.lines.delete(line);
      signal?.removeEventListener('abort', stop);
    }
  }

  close(): void {
    if (this.running) this.end(this.running, new DOMException('The voice was closed.', 'AbortError'));
  }

  private voice(id: string): LightVoiceSpec {
    const voice = BY_ID.get(id);
    if (!voice) throw new Error('Unknown light voice.');
    return voice;
  }

  /** Each voice's sample has a folder of its own, since a download replaces its whole folder. */
  private sampleFolder(voice: LightVoiceSpec): string {
    return `${voice.model.folder}-${path.basename(voice.sample.name, '.safetensors')}`;
  }

  private sampleFile(voice: LightVoiceSpec): string {
    return path.join(this.folder, this.sampleFolder(voice), path.basename(voice.sample.name));
  }

  private missing(voice: LightVoiceSpec): { folder: string; base: string; parts: ModelPart[] }[] {
    const { model, sample } = voice;
    const there = (file: string, part: ModelPart): boolean => existsSync(file) && statSync(file).size === part.bytes;
    const parts = [model.weights, model.tokenizer, ...('sha256' in model.config ? [model.config] : [])];
    const slash = sample.name.lastIndexOf('/');
    return [
      ...(parts.every((part) => there(path.join(this.folder, model.folder, part.name), part))
        ? [] : [{ folder: model.folder, base: model.base, parts }]),
      ...(there(this.sampleFile(voice), sample) ? [] : [{
        folder: this.sampleFolder(voice),
        base: slash < 0 ? model.base : `${model.base}/${sample.name.slice(0, slash)}`,
        parts: [{ ...sample, name: sample.name.slice(slash + 1) }],
      }]),
    ];
  }

  private start(model: LightModel): Running {
    if (this.running?.model === model) return this.running;
    this.close();
    const file = (name: string): string => path.join(this.folder, model.folder, name);
    const thread = (this.ports.thread ?? startThread)({
      weights: file(model.weights.name),
      tokenizer: file(model.tokenizer.name),
      config: 'sha256' in model.config ? file(model.config.name) : JSON.stringify(model.config),
      helpers: lightHelpers(),
    });
    const lines = new Map<number, Waiting>();
    const ready = new Promise<number>((resolve) => {
      thread.on('message', (message) => {
        if (message.type === 'ready') resolve(message.sampleRate);
        else if (message.type === 'spoken') lines.get(message.id)?.resolve(message.samples);
        else lines.get(message.id)?.reject(new Error(message.message));
      });
    });
    const running: Running = { model, thread, ready, lines };
    thread.on('error', (failure) => this.end(running, failure));
    thread.on('exit', () => this.end(running, new Error('The voice stopped. Try again.')));
    this.running = running;
    return running;
  }

  /** Fails what was still to be said. The next line starts a new thread. */
  private end(running: Running, failure: Error): void {
    if (this.running === running) this.running = undefined;
    for (const line of running.lines.values()) line.reject(failure);
    running.lines.clear();
    void running.thread.terminate();
  }
}
