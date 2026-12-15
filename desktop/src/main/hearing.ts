/**
 * Hearing them, on this computer: speech to text with sherpa-onnx and the
 * Kroko streaming English model (CC-BY-SA, Banafo: huggingface.co/Banafo/Kroko-ASR),
 * run in a thread of this process (hearingWorker.ts). No sound leaves the
 * computer and it costs nothing.
 *
 * The model (71 MB, four files) is downloaded once, into the app's own folder, the first
 * time live talk or listen-in starts. Sound comes as 16 kHz mono samples; words come back as they are said (`isFinal` false), and each
 * line ends with a pause or a turn on the call (`isFinal` true).
 *
 * The recognising is done in the thread, so the main process only hands
 * samples over and is told what was heard a moment later, in the order the
 * sound was given. What a listener gave before it restarted is never told to
 * it afterwards. If the thread falls seconds behind, the oldest sound still
 * waiting for it goes unheard.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';

import { type FromWorker, SAMPLE_RATE, tidy, type ToWorker } from './audioMath';

export { SAMPLE_RATE, tidy };

const execFileAsync = promisify(execFile);

export const MODEL_NAME = 'sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06';
/**
 * The model's four files, unchanged from the k2-fsa release, as served by
 * heysimp.ai (web-host/worker.js): downloaded one by one, so nothing needs
 * unpacking. (Windows' tar cannot open the release's .tar.bz2: it has no bzip2.)
 * Each is checked against its SHA-256 before it is used.
 */
const MODEL_BASE = process.env.HEYSIMP_MODEL_URL || 'https://heysimp.ai/get/model/kroko-2025-08-06';
const MODEL_PARTS: { name: string; bytes: number; sha256: string }[] = [
  { name: 'encoder.onnx', bytes: 70_092_599, sha256: 'd4881c57449d581e0770fd53fa66c2fdc6cd167d92ece7c715e603defc96d9d4' },
  { name: 'decoder.onnx', bytes: 617_488, sha256: '455ba38466fce8d5a57e7db68a323b684079ca4d9e1dd93a740d9b2429aae3b1' },
  { name: 'joiner.onnx', bytes: 336_817, sha256: 'd406f616736350e2a7df3e39398b78eb2fc1a2ca6973a19d3853fa3227e25b52' },
  { name: 'tokens.txt', bytes: 6_310, sha256: '396dbeb5f4858875690716084f54e90d339679d0ba3e6b5b584f3d7589254d2d' },
];
/** The original release, where heysimp.ai cannot be reached (not on Windows: see above). */
const MODEL_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${MODEL_NAME}.tar.bz2`;
const MODEL_FILES = MODEL_PARTS.map((p) => p.name);
/** The download is about 71 MB; anything far bigger is not it. */
const MAX_DOWNLOAD_BYTES = 120 * 1024 * 1024;
/** The thread is given more sound only while it has less than this unanswered (half a second). */
export const MAX_FLYING_SAMPLES = SAMPLE_RATE / 2;
/** Sound waiting to be given to the thread: at most this much (four seconds). Past it the oldest goes unheard. */
export const MAX_WAITING_SAMPLES = 4 * SAMPLE_RATE;

/** Words heard; a finished line (`isFinal`) also brings its sound when the channel keeps it. */
export type Listener = (text: string, isFinal: boolean, audio?: Float32Array) => void;

/** One file of a model, as heysimp.ai serves it. */
export interface ModelPart {
  name: string;
  bytes: number;
  sha256: string;
}

/**
 * A model's files from `base`, each checked against its size and SHA-256,
 * into `folder/name` (all of them, or none). `what` names it in errors.
 */
export async function downloadChecked(
  base: string,
  parts: readonly ModelPart[],
  folder: string,
  name: string,
  what: string,
  progress?: (fraction: number) => void,
): Promise<void> {
  mkdirSync(folder, { recursive: true });
  const partial = path.join(folder, `${name}.partial`);
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  const total = parts.reduce((sum, p) => sum + p.bytes, 0);
  let done = 0;
  for (const part of parts) {
    let response: Response;
    try {
      response = await fetch(`${base}/${part.name}`, { signal: AbortSignal.timeout(300_000) });
    } catch {
      throw new Error(`Couldn't download ${what}. Check your connection and try again.`);
    }
    if (!response.ok || !response.body) throw new Error(`Couldn't download ${what} (${response.status}). Try again later.`);
    const hash = createHash('sha256');
    let got = 0;
    const counted = Readable.fromWeb(response.body as never);
    counted.on('data', (chunk: Buffer) => {
      got += chunk.length;
      hash.update(chunk);
      if (got > part.bytes) counted.destroy(new Error(`The ${what} download was not what was expected.`));
      else progress?.(Math.min(1, (done + got) / total));
    });
    await pipeline(counted, createWriteStream(path.join(partial, part.name)));
    if (got !== part.bytes || hash.digest('hex') !== part.sha256) {
      rmSync(partial, { recursive: true, force: true });
      throw new Error(`The ${what} download was damaged. Try again.`);
    }
    done += part.bytes;
  }
  const dir = path.join(folder, name);
  rmSync(dir, { recursive: true, force: true });
  renameSync(partial, dir);
}

/** The thread as hearing uses it: a worker_threads Worker, or a stand-in in tests. */
export interface HearingThread {
  /** `transfer`: buffers handed over with the message, not copied. */
  postMessage(message: ToWorker, transfer?: ArrayBuffer[]): void;
  on(event: 'message', listener: (message: FromWorker) => void): unknown;
  on(event: 'error', listener: (failure: unknown) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  terminate(): unknown;
}

export interface HearingDeps {
  /** Starts the thread (tests give a stand-in). */
  thread?: () => HearingThread;
  /** The thread stopped by itself after it was ready: nothing is heard until hearing is prepared again. */
  stopped?: (failure: Error) => void;
  log?: (text: string) => void;
}

/**
 * A file of the app as a plain file on disk. In an installed app the code is
 * in an archive (app.asar), and what package.json's "asarUnpack" names is
 * also kept beside it: that copy, when there is one.
 */
export function outsideArchive(file: string, exists: (file: string) => boolean = existsSync): string {
  const beside = file.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  return beside !== file && exists(beside) ? beside : file;
}

/**
 * The thread's own file (scripts/build.mjs), beside the main process's. In an
 * installed app it is kept out of the archive, where the speech module it
 * loads is too, so the thread reads only plain files.
 */
function threadFile(): string {
  return outsideArchive(path.join(__dirname, 'hearingWorker.js'));
}

/** Something given to the thread, until it is answered: samples to hear, or a restart. */
interface Job {
  seq: number;
  channel: Channel;
  /** The samples, until they are handed to the thread; null for a restart. */
  samples: Float32Array | null;
  /** How many samples (none for a restart). */
  count: number;
  /** The channel's restart count when this job was queued; stale results are ignored. */
  restarts: number;
}

/** What a channel needs of Hearing. */
interface Giving {
  ready(): boolean;
  give(channel: Channel, samples: Float32Array | null, restarts: number): Job;
}

/** One independent sound stream on the recogniser (e.g. call audio or microphone). */
export class Channel {
  private listener: Listener | null = null;
  private restarts = 0;
  private lastPartial = '';
  private given = false;

  /** Made by Hearing. */
  constructor(
    readonly id: number,
    readonly keepAudio: boolean,
    private readonly to: Giving,
  ) {}

  /** Where words go, or nowhere (null). */
  setListener(listener: Listener | null): void {
    if (listener === this.listener) return;
    this.listener = listener;
    this.restart();
  }

  /**
   * Samples, 16 kHz mono, -1..1. They are handed over to the thread, not
   * copied: the array is empty afterwards, and must not be used again.
   */
  hear(samples: Float32Array): void {
    if (!this.listener || !this.to.ready() || !samples.length) return;
    this.to.give(this, samples, this.restarts);
    this.given = true;
  }

  /** Forget anything half heard. */
  restart(): void {
    this.restarts += 1;
    this.lastPartial = '';
    if (!this.given || !this.to.ready()) return;
    this.given = false;
    this.to.give(this, null, this.restarts);
  }

  /** @internal The thread's answer to a job of this channel. */
  heard(job: Job, text: string, isFinal: boolean, audio?: Float32Array): void {
    const listener = this.listener;
    if (!listener || job.restarts !== this.restarts) return;
    if (isFinal) {
      this.lastPartial = '';
      if (text) listener(text, true, audio);
      return;
    }
    if (text && text !== this.lastPartial) {
      this.lastPartial = text;
      listener(text, false);
    }
  }

  /** @internal The thread is gone, and its stream with it. */
  forget(): void {
    this.lastPartial = '';
    this.given = false;
  }
}

export class Hearing {
  private thread: HearingThread | null = null;
  /** The speech model is loaded in the thread. */
  private loaded = false;
  /** The speaker model is too. */
  private voices = false;
  private preparing: Promise<void> | null = null;
  /** What the thread was asked to load, until it says how that went. */
  private readonly asked = new Map<'load' | 'voices', { resolve: () => void; reject: (failure: Error) => void }>();
  private seq = 0;
  /** Given to the thread and not answered yet, in order. */
  private flying: Job[] = [];
  private flyingSamples = 0;
  /** Not given to the thread yet: it has enough to get through. */
  private waiting: Job[] = [];
  private waitingSamples = 0;
  /** Sound has gone unheard because the thread fell behind (said once in the log, until it has caught up). */
  private behind = false;
  private readonly channels: Channel[] = [];
  private readonly giving: Giving = {
    ready: () => this.loaded,
    give: (channel, samples, restarts) => this.give(channel, samples, restarts),
  };
  /** Default channel (for direct `hear`/`setListener`/`restart` callers). */
  private readonly defaultChannel = this.channel(false);
  /** Each finished line's voice print, by the line's sound (for voices.ts). */
  private readonly prints = new WeakMap<Float32Array, Float32Array | null>();

  constructor(
    private readonly folder: string,
    private readonly deps: HearingDeps = {},
  ) {}

  get ready(): boolean {
    return this.loaded;
  }

  /** Download the model if need be, and load it. `progress` gets 0..1 while downloading. */
  prepare(progress?: (fraction: number) => void): Promise<void> {
    if (this.loaded) return Promise.resolve();
    this.preparing ??= this.load(progress).finally(() => {
      this.preparing = null;
    });
    return this.preparing;
  }

  /** Another sound to follow, on the same model; `keepAudio` to have each finished line's sound too. */
  channel(keepAudio = false): Channel {
    const channel = new Channel(this.channels.length, keepAudio, this.giving);
    this.channels.push(channel);
    return channel;
  }

  setListener(listener: Listener | null): void {
    this.defaultChannel.setListener(listener);
  }

  hear(samples: Float32Array): void {
    this.defaultChannel.hear(samples);
  }

  restart(): void {
    this.defaultChannel.restart();
  }

  /**
   * The speaker model (voices.ts), loaded beside the speech model (never by
   * itself: there would be no lines to tell apart): from then each kept line
   * comes with its voice print.
   */
  async loadVoices(file: string): Promise<void> {
    if (this.voices) return;
    if (!this.loaded) throw new Error('Her hearing is not ready.');
    await this.ask('voices', { type: 'voices', file });
  }

  /** Lines' voice prints are being worked out. */
  get tellsVoices(): boolean {
    return this.voices;
  }

  /** The voice print that came with a finished line's sound, or null (too little speech, or no speaker model then). */
  printOf(audio: Float32Array): Float32Array | null {
    return this.prints.get(audio) ?? null;
  }

  /**
   * Ends the thread and lets its models go: when nothing listens any more,
   * and on quitting. `prepare` brings it back.
   */
  close(): void {
    this.end(new Error('Her hearing was switched off.'));
  }

  private async load(progress?: (fraction: number) => void): Promise<void> {
    const dir = path.join(this.folder, MODEL_NAME);
    if (!MODEL_FILES.every((f) => existsSync(path.join(dir, f)))) {
      try {
        await downloadChecked(MODEL_BASE, MODEL_PARTS, this.folder, MODEL_NAME, 'her speech model', progress);
      } catch (failure) {
        if (process.platform === 'win32') throw failure;
        await this.download(progress);
      }
    }
    // Loaded only when wanted: a thread, a native module, and a second to load the model.
    await this.ask('load', { type: 'load', dir });
  }

  // --- the thread ------------------------------------------------------------------------------

  /** Asks the thread (started if need be) to load a model; rejects with why it could not. */
  private ask(what: 'load' | 'voices', message: ToWorker): Promise<void> {
    return new Promise((resolve, reject) => {
      let thread: HearingThread;
      try {
        thread = this.start();
      } catch (failure) {
        reject(failure instanceof Error ? failure : new Error(String(failure)));
        return;
      }
      this.asked.set(what, { resolve, reject });
      thread.postMessage(message);
    });
  }

  private start(): HearingThread {
    if (this.thread) return this.thread;
    const thread = this.deps.thread ? this.deps.thread() : (new Worker(threadFile()) as HearingThread);
    this.thread = thread;
    thread.on('message', (message) => {
      if (this.thread === thread) this.from(message);
    });
    thread.on('error', (failure) => this.stopped(thread, failure instanceof Error ? failure : new Error(String(failure))));
    thread.on('exit', () => this.stopped(thread, new Error('Her hearing stopped unexpectedly. Try again.')));
    return thread;
  }

  private from(message: FromWorker): void {
    switch (message.type) {
      case 'loaded':
        this.loaded = true;
        this.settle('load');
        break;
      case 'voices-loaded':
        this.voices = true;
        this.settle('voices');
        break;
      case 'failed':
        // Without the speech model the thread is no use: a new one is started when it is next prepared.
        if (message.what === 'load') this.end(new Error(message.message));
        else this.settle('voices', new Error(message.message));
        break;
      case 'heard':
        this.answered(message);
        break;
    }
  }

  private settle(what: 'load' | 'voices', failure?: Error): void {
    const asked = this.asked.get(what);
    this.asked.delete(what);
    if (failure) asked?.reject(failure);
    else asked?.resolve();
  }

  /** The thread stopped by itself: it failed to start, or crashed. */
  private stopped(thread: HearingThread, failure: Error): void {
    if (this.thread !== thread) return;
    const wasReady = this.loaded;
    this.end(failure);
    // While still getting ready, whoever asked for that is told (prepare rejects).
    if (wasReady) this.deps.stopped?.(failure);
  }

  /** The thread is no more: nothing is loaded, nothing waits, and whoever asked for a model is told why not. */
  private end(failure: Error): void {
    const thread = this.thread;
    this.thread = null;
    this.loaded = false;
    this.voices = false;
    this.flying = [];
    this.flyingSamples = 0;
    this.waiting = [];
    this.waitingSamples = 0;
    this.behind = false;
    for (const channel of this.channels) channel.forget();
    const asked = [...this.asked.values()];
    this.asked.clear();
    for (const one of asked) one.reject(failure);
    void thread?.terminate();
  }

  // --- sound to the thread, and what it heard back --------------------------------------------------

  private give(channel: Channel, samples: Float32Array | null, restarts: number): Job {
    const job: Job = { seq: (this.seq += 1), channel, samples, count: samples?.length ?? 0, restarts };
    this.waiting.push(job);
    this.waitingSamples += job.count;
    // The thread is seconds behind: the oldest sound waiting for it goes unheard (restarts are kept).
    while (this.waitingSamples > MAX_WAITING_SAMPLES) {
      const oldest = this.waiting.findIndex((j) => j.count > 0);
      const dropped = this.waiting[oldest];
      if (!dropped || dropped === job) break;
      this.waiting.splice(oldest, 1);
      this.waitingSamples -= dropped.count;
      if (!this.behind) {
        this.behind = true;
        this.deps.log?.('hearing: the recogniser fell behind; the oldest sound waiting for it goes unheard');
      }
    }
    this.pump();
    return job;
  }

  /** Gives the thread what waits, while it has little enough unanswered. */
  private pump(): void {
    const thread = this.thread;
    if (!thread) return;
    for (let job = this.waiting[0]; job && !(job.count > 0 && this.flyingSamples >= MAX_FLYING_SAMPLES); job = this.waiting[0]) {
      this.waiting.shift();
      this.waitingSamples -= job.count;
      this.flying.push(job);
      this.flyingSamples += job.count;
      this.send(thread, job);
    }
    if (!this.waiting.length) this.behind = false;
  }

  private send(thread: HearingThread, job: Job): void {
    const samples = job.samples;
    job.samples = null;
    if (!samples) {
      thread.postMessage({ type: 'restart', seq: job.seq, stream: job.channel.id });
      return;
    }
    // Handed over, not copied, when the samples are all of their buffer.
    const whole = samples.buffer instanceof ArrayBuffer && samples.byteOffset === 0 && samples.byteLength === samples.buffer.byteLength;
    const own = whole ? samples : samples.slice();
    const message: ToWorker = { type: 'hear', seq: job.seq, stream: job.channel.id, samples: own, keepAudio: job.channel.keepAudio };
    try {
      thread.postMessage(message, [own.buffer as ArrayBuffer]);
    } catch {
      // A buffer that can't be handed over is copied.
      thread.postMessage(message);
    }
  }

  private answered(message: Extract<FromWorker, { type: 'heard' }>): void {
    const job = this.flying[0];
    // The thread answers each thing once, in the order given: anything else is not an answer to what flies.
    if (!job || job.seq !== message.seq) return;
    this.flying.shift();
    this.flyingSamples -= job.count;
    this.pump();
    for (const line of message.lines) {
      if (!this.loaded) break; // A listener may close hearing on the first line.
      if (line.audio && line.print !== undefined) this.prints.set(line.audio, line.print);
      job.channel.heard(job, line.text, line.isFinal, line.audio);
    }
  }

  private async download(progress?: (fraction: number) => void): Promise<void> {
    mkdirSync(this.folder, { recursive: true });
    const archive = path.join(this.folder, `${MODEL_NAME}.tar.bz2.part`);
    const response = await fetch(MODEL_URL, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) throw new Error(`The speech model could not be downloaded (${response.status}).`);
    const total = Number(response.headers.get('content-length') ?? 0);
    if (total > MAX_DOWNLOAD_BYTES) throw new Error('The speech model download was not what was expected.');
    let got = 0;
    const counted = Readable.fromWeb(response.body as never);
    counted.on('data', (chunk: Buffer) => {
      got += chunk.length;
      if (got > MAX_DOWNLOAD_BYTES) counted.destroy(new Error('The speech model download was too big.'));
      else if (total > 0) progress?.(Math.min(1, got / total));
    });
    await pipeline(counted, createWriteStream(archive));
    const unpacking = path.join(this.folder, 'unpacking');
    rmSync(unpacking, { recursive: true, force: true });
    mkdirSync(unpacking, { recursive: true });
    // tar comes with Linux, macOS and Windows 10 and later, and reads .tar.bz2.
    await execFileAsync('tar', ['-xjf', archive, '-C', unpacking], { timeout: 120_000 });
    const unpacked = path.join(unpacking, MODEL_NAME);
    if (!MODEL_FILES.every((f) => existsSync(path.join(unpacked, f)))) {
      throw new Error('The speech model download was not what was expected.');
    }
    const dir = path.join(this.folder, MODEL_NAME);
    rmSync(dir, { recursive: true, force: true });
    renameSync(unpacked, dir);
    rmSync(unpacking, { recursive: true, force: true });
    rmSync(archive, { force: true });
  }
}
