/**
 * The thread that makes the light voices speak (lightVoices.ts). It runs the
 * `phonon-tts` WebAssembly build, which was written for a browser's web
 * workers: the few browser names it needs are given to it here. The same file
 * is also the start of the engine's helper threads.
 */
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData, type MessagePort } from 'node:worker_threads';

export interface LightWorkerData {
  /** The engine's own page script to run, for a helper thread. */
  helper?: string;
  weights?: string;
  tokenizer?: string;
  /** The model's settings: a file, or the JSON itself. */
  config?: string;
  /** Threads beside this one. */
  helpers?: number;
}
export type ToLightWorker =
  | { type: 'speak'; id: number; text: string; voiceFile: string }
  | { type: 'cancel'; id: number };
export type FromLightWorker =
  | { type: 'ready'; sampleRate: number }
  | { type: 'spoken'; id: number; samples: Float32Array }
  | { type: 'failed'; id: number; message: string };

interface Model {
  add_voice(bytes: Uint8Array): number;
  flush(): Promise<unknown>;
  generation_step(): Promise<Float32Array | undefined>;
  next_chunk(): number | undefined;
  sample_rate(): number;
  start_generation(voice: number, text: string, temperature: number, seed: bigint): number;
  stop_generation(): void;
}
interface Engine {
  default(options: { module_or_path: Uint8Array }): Promise<unknown>;
  initThreadPool(helpers: number): Promise<unknown>;
  start_cpu_pool(helpers: number): number;
  Model: {
    load(weights: Uint8Array, tokenizer: Uint8Array, config: Uint8Array, quant: string, lang: string,
      rewrites: string, conditions: string[], device: string): Promise<Model>;
  };
}

/** What both models were tuned for, and the engine's own fixed seed: the same line always sounds the same. */
const TEMPERATURE = 0.3;
const SEED = 4242424242424242n;

type Listener = (event: { data: unknown }) => void;

/** `addEventListener('message')` as a browser has it, over a Node port or worker. */
function listening(target: Pick<MessagePort, 'on' | 'off'>) {
  const added = new Map<Listener, (data: unknown) => void>();
  return {
    addEventListener(type: string, listener: Listener): void {
      if (type !== 'message') return;
      const heard = (data: unknown): void => listener({ data });
      added.set(listener, heard);
      target.on('message', heard);
    },
    removeEventListener(_type: string, listener: Listener): void {
      const heard = added.get(listener);
      if (heard) target.off('message', heard);
      added.delete(listener);
    },
  };
}

/** The web worker the engine starts for each helper thread. */
class HelperThread {
  private readonly thread: Worker;
  readonly addEventListener: (type: string, listener: Listener) => void;
  readonly removeEventListener: (type: string, listener: Listener) => void;

  constructor(url: URL | string) {
    const data: LightWorkerData = { helper: String(url) };
    this.thread = new Worker(__filename, { workerData: data });
    // Without this an error here would only end the thread, and loading would wait for ever.
    this.thread.on('error', (failure) => { setImmediate(() => { throw failure; }); });
    const { addEventListener, removeEventListener } = listening(this.thread as unknown as MessagePort);
    this.addEventListener = addEventListener;
    this.removeEventListener = removeEventListener;
  }

  postMessage(message: unknown): void {
    this.thread.postMessage(message);
  }
}

async function runHelper(port: MessagePort, url: string): Promise<void> {
  Object.assign(globalThis, { self: globalThis, postMessage: (m: unknown) => port.postMessage(m), ...listening(port) });
  await import(url);
}

async function loadEngine(helpers: number): Promise<Engine> {
  // The engine's script also listens for its helper's first message when it is loaded here, where none comes.
  Object.assign(globalThis, { self: globalThis, Worker: HelperThread, addEventListener: () => {}, removeEventListener: () => {} });
  const script = require.resolve('phonon-tts/raw-threads');
  const engine = (await import(pathToFileURL(script).href)) as Engine;
  await engine.default({ module_or_path: await readFile(path.join(path.dirname(script), 'phonon_tts_bg.wasm')) });
  await engine.initThreadPool(helpers);
  engine.start_cpu_pool(helpers);
  return engine;
}

async function runVoice(port: MessagePort, data: Required<Omit<LightWorkerData, 'helper'>>): Promise<void> {
  const engine = await loadEngine(data.helpers);
  const [weights, tokenizer, config] = await Promise.all([
    readFile(data.weights),
    readFile(data.tokenizer),
    data.config.startsWith('{') ? Buffer.from(data.config) : readFile(data.config),
  ]);
  const model = await engine.Model.load(weights, tokenizer, config, 'q8', 'en', 'default', [], 'cpu');
  const voices = new Map<string, number>();
  const cancelled = new Set<number>();

  const speak = async (id: number, text: string, voiceFile: string): Promise<Float32Array | null> => {
    let voice = voices.get(voiceFile);
    if (voice === undefined) {
      voice = model.add_voice(await readFile(voiceFile));
      await model.flush();
      voices.set(voiceFile, voice);
    }
    const frames: Float32Array[] = [];
    let length = 0;
    model.start_generation(voice, text, TEMPERATURE, SEED);
    while (model.next_chunk() !== undefined) {
      for (;;) {
        // Lets a `cancel` in between two frames.
        await nextTurn();
        if (cancelled.has(id)) {
          model.stop_generation();
          return null;
        }
        const frame = await model.generation_step();
        if (!frame) break;
        frames.push(frame);
        length += frame.length;
      }
    }
    const samples = new Float32Array(length);
    let at = 0;
    for (const frame of frames) {
      samples.set(frame, at);
      at += frame.length;
    }
    return samples;
  };

  const send = (message: FromLightWorker, transfer: ArrayBuffer[] = []): void => port.postMessage(message, transfer);
  let tail = Promise.resolve();
  port.on('message', (message: ToLightWorker) => {
    if (message.type === 'cancel') {
      cancelled.add(message.id);
      return;
    }
    const { id, text, voiceFile } = message;
    tail = tail.then(async () => {
      try {
        const samples = cancelled.has(id) ? null : await speak(id, text, voiceFile);
        if (samples) send({ type: 'spoken', id, samples }, [samples.buffer as ArrayBuffer]);
      } catch (failure) {
        send({ type: 'failed', id, message: failure instanceof Error ? failure.message : String(failure) });
      } finally {
        cancelled.delete(id);
      }
    });
  });
  send({ type: 'ready', sampleRate: model.sample_rate() });
}

if (!isMainThread && parentPort) {
  const data = workerData as LightWorkerData;
  const run = data.helper
    ? runHelper(parentPort, data.helper)
    : runVoice(parentPort, data as Required<Omit<LightWorkerData, 'helper'>>);
  // Ends the thread, which tells whoever started it.
  run.catch((failure: unknown) => { setImmediate(() => { throw failure; }); });
}
