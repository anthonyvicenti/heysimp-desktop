/**
 * Account-independent English speech. Bundled mode always stays offline.
 * The portable app ships the same three files outside the asar. Neither audio
 * nor transcripts go to the download host. Model weights © 2022 OpenAI (MIT),
 * ONNX conversion by csukuangfj for sherpa-onnx.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { SAMPLE_RATE, tidy } from './audioMath';

const source = 'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-tiny.en/resolve/d026532c022fa99fd789d6b32446a1df7b6bfc43/';
const folderName = 'whisper-tiny.en-d026532';
const encoder = 'tiny.en-encoder.int8.onnx';
const decoder = 'tiny.en-decoder.int8.onnx';
const tokens = 'tiny.en-tokens.txt';
interface Part { name: string; bytes: number; sha256: string }
const model: readonly Part[] = [
  { name: tokens, bytes: 835_554, sha256: '306cd27f03c1a714eca7108e03d66b7dc042abe8c258b44c199a7ed9838dd930' },
  { name: encoder, bytes: 12_937_772, sha256: '0ce578b827c94a961aacb8fa14b02f096504b337e5c94be37c36238cbe3e8bc6' },
  { name: decoder, bytes: 89_853_865, sha256: '06c0e6ff6348d427e51839219d1c886c18cfdf411e629e33f5e1679bff9c1527' },
];
export const WHISPER_BYTES = model.reduce((sum, part) => sum + part.bytes, 0);
type Progress = (fraction: number) => void;
const noProgress = () => {};

async function inspect(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

async function matches(file: string, part: Part, signal: AbortSignal): Promise<boolean> {
  const stat = await inspect(file);
  if (!stat?.isFile() || stat.size !== part.bytes) return false;
  const hash = createHash('sha256');
  for await (const block of createReadStream(file, { signal })) hash.update(block);
  return hash.digest('hex') === part.sha256;
}

// A partial download is never loaded by native code. A resumed response must
// start at our saved byte. Servers ignoring Range are allowed to start over.
async function download(file: string, part: Part, request: typeof fetch, signal: AbortSignal, report: Progress) {
  const temp = file + '.part';
  const prior = await inspect(temp);
  if (prior && (!prior.isFile() || prior.nlink !== 1)) throw Error('Choose a private speech model folder.');
  let received = prior?.size ?? 0;
  if (received >= part.bytes) {
    if (received === part.bytes && await matches(temp, part, signal)) return rename(temp, file);
    await unlink(temp);
    received = 0;
  }
  for (;;) {
    signal.throwIfAborted();
    const headers: Record<string, string> = { 'Accept-Encoding': 'identity' };
    if (received) headers.Range = 'bytes=' + received + '-';
    const response = await request(source + part.name, { headers, signal, credentials: 'omit' });
    if (response.status === 200) received = 0;
    const range = 'bytes ' + received + '-' + (part.bytes - 1) + '/' + part.bytes;
    if (!response.body || (response.status !== 200 &&
        (response.status !== 206 || response.headers.get('content-range') !== range))) {
      await response.body?.cancel();
      throw Error('Could not download Whisper. Check the connection and retry.');
    }
    const resumed = received > 0;
    const reader = response.body.getReader();
    try {
      const output = await open(temp, resumed ? 'a' : 'w', 0o600);
      try {
        while (true) {
          const { done, value } = await reader.read();
          signal.throwIfAborted();
          if (done) break;
          if (received + value.byteLength > part.bytes) throw Error('Unexpected Whisper model size.');
          await output.writeFile(value);
          received += value.byteLength;
          report(received);
        }
      } finally { await output.close(); }
    } finally { await reader.cancel().catch(noProgress); }
    if (received < part.bytes) throw Error('Whisper download interrupted. Retry to resume.');
    if (await matches(temp, part, signal)) {
      signal.throwIfAborted();
      return rename(temp, file);
    }
    await unlink(temp);
    if (!resumed) throw Error('Whisper file verification failed. Retry the download.');
    // A stale or damaged prefix can never pass. Retry it once without Range.
    received = 0;
  }
}

interface Stream { acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void }
interface Recognizer {
  createStream(): Stream;
  decodeAsync(stream: Stream): Promise<{ text: string }>;
}

async function loadWhisper(dir: string): Promise<Recognizer> {
  // Both asynchronous methods run in the native add-on's worker pool.
  const { OfflineRecognizer } = require('sherpa-onnx-node') as {
    OfflineRecognizer: { createAsync(config: object): Promise<Recognizer> };
  };
  return OfflineRecognizer.createAsync({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      whisper: { encoder: join(dir, encoder), decoder: join(dir, decoder), language: 'en', task: 'transcribe' },
      tokens: join(dir, tokens), provider: 'cpu', numThreads: 2, debug: false,
    },
  });
}

// Both programs are fixed. Only enabled System.Speech voices can render a
// clip. Write UTF-8 bytes directly so names survive any Windows console locale.
const speechSetup = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
`;
const systemVoices = speechSetup + `
try {
  $items = @(
    foreach ($item in $voice.GetInstalledVoices()) {
      if ($item.Enabled) {
        $info = $item.VoiceInfo
        [pscustomobject]@{
          name = $info.Name
          female = ($info.Gender -eq [System.Speech.Synthesis.VoiceGender]::Female)
          english = ($info.Culture.TwoLetterISOLanguageName -eq 'en')
          current = ($voice.Voice.Name -ceq $info.Name)
        }
      }
    }
  )
  $json = ConvertTo-Json -InputObject $items -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  [Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
} finally {
  $voice.Dispose()
}`;

// A memory stream keeps audio off disk and prevents playback ahead of the
// avatar. Voice names and plain text arrive only as JSON through stdin.
const systemVoice = speechSetup + `
$audio = New-Object System.IO.MemoryStream
try {
  $reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
  $request = ConvertFrom-Json -InputObject ($reader.ReadToEnd())
  $name = [string]$request.name
  $voice.SelectVoice($name)
  if (-not [string]::Equals($name, $voice.Voice.Name, [System.StringComparison]::Ordinal)) { throw 'Voice unavailable' }
  $voice.SetOutputToWaveStream($audio)
  $voice.Speak([string]$request.text)
  $voice.SetOutputToNull()
  $bytes = $audio.ToArray()
  [Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
} finally {
  $voice.Dispose()
  $audio.Dispose()
}`;

function installedNames(bytes: Buffer): string[] {
  const entries: unknown = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(entries)) throw Error('Invalid voice list.');
  const ranked: { name: string; priority: number }[] = [];
  for (const entry of entries as unknown[]) {
    if (!entry || typeof entry !== 'object') continue;
    const { name, female, english, current } = entry as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim() || name.length > 256 || /[\u0000-\u001f]/.test(name)) continue;
    // Choose Zira when available. Keep the system default if there are no
    // feminine voices, and offer every other enabled voice as an override.
    const preference = female === true && /\bzira\b/i.test(name) ? 0 : current === true ? 1 : english === true ? 2 : 3;
    ranked.push({ name, priority: (female === true ? 0 : 4) + preference });
  }
  ranked.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  return [...new Set(ranked.map(item => item.name))];
}

const maxWave = 12 * 1024 * 1024;
function runSystemVoice(program: string, args: string[], text: string, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(program, args,
      { shell: false, windowsHide: true, timeout: 30_000, encoding: 'buffer', maxBuffer: maxWave, signal },
      (error, bytes) => {
        if (signal.aborted) reject(signal.reason);
        else if (error) reject(Error('Could not speak. Check the installed Windows speech voices.'));
        else resolve(bytes);
      });
    child.stdin?.on('error', () => child.kill());
    child.stdin?.end(text, 'utf8');
  });
}

interface Ports {
  request?: typeof fetch;
  parts?: readonly Part[];
  load?: typeof loadWhisper;
  renderWave?: typeof runSystemVoice;
}

/** Share one instance across a call and push-to-talk. Closing it drops the model and cancels outstanding work. */
export class LocalSpeech {
  private readonly cache: string;
  private readonly bundled?: string;
  private readonly ports: Ports;
  private session = new AbortController();
  private preparing?: Promise<void>;
  private recognizer?: Recognizer;
  private decoding?: Promise<string>;
  private queued = false;
  private speaking?: AbortController;
  private voiceNames?: string[];

  constructor(folder: string, bundledFolder?: string, ports: Ports = {}) {
    this.cache = join(folder, folderName);
    this.bundled = bundledFolder;
    this.ports = ports;
  }

  get ready(): boolean { return !!this.recognizer; }

  /** Synchronous check for whether all Whisper model files are present on disk. */
  isInstalled(): boolean {
    if (this.ready) return true;
    const directory = this.bundled ?? this.cache;
    if (!directory) return false;
    const parts = this.ports.parts ?? model;
    return parts.every((part) => existsSync(join(directory, part.name)));
  }

  async prepare(progress: Progress = noProgress, signal?: AbortSignal): Promise<void> {
    const active = this.signal(signal);
    active.throwIfAborted();
    if (this.ready) { progress(1); return; }
    const joined = this.preparing !== undefined;
    if (!this.preparing) {
      // Tie the shared download/load to instance lifetime, not one caller's abort,
      // so Caller A cancelling cannot fail Caller B.
      const lifetime = this.signal(undefined);
      const task = this.install(progress, lifetime).finally(() => {
        if (this.preparing === task) this.preparing = undefined;
      });
      this.preparing = task;
    }
    await new Promise<void>((resolve, reject) => {
      if (active.aborted) { reject(active.reason ?? new DOMException('Aborted', 'AbortError')); return; }
      const onAbort = () => reject(active.reason ?? new DOMException('Aborted', 'AbortError'));
      active.addEventListener('abort', onAbort, { once: true });
      this.preparing!.then(
        () => { active.removeEventListener('abort', onAbort); resolve(); },
        (err) => { active.removeEventListener('abort', onAbort); reject(err); },
      );
    });
    active.throwIfAborted();
    if (joined) progress(1);
  }

  private async install(progress: Progress, signal: AbortSignal) {
    const parts = this.ports.parts ?? model;
    const total = parts.reduce((sum, part) => sum + part.bytes, 0);
    let finished = 0;
    let sent = -1;
    const report = (bytes: number) => {
      // A large download may arrive in thousands of small blocks. Leave the
      // last percent for creating the recognizer before the mic can be used.
      const percent = Math.floor(99 * (finished + bytes) / total);
      if (percent > sent) { sent = percent; progress(percent / 100); }
    };
    report(0);
    const bundled = this.bundled;
    if (bundled !== undefined && (!bundled || !(await inspect(bundled))?.isDirectory())) {
      throw Error('The included Whisper folder is missing. Extract a fresh copy of the app.');
    }
    const directory = bundled ?? this.cache;
    if (!bundled) await mkdir(directory, { recursive: true, mode: 0o700 });
    for (const part of parts) {
      signal.throwIfAborted();
      const file = join(directory, part.name);
      if (!await matches(file, part, signal)) {
        if (bundled) throw Error('The included Whisper files are incomplete or damaged. Extract a fresh copy of the app.');
        const timeout = AbortSignal.timeout(10 * 60_000);
        await download(file, part, this.ports.request ?? fetch, AbortSignal.any([signal, timeout]), report);
      }
      finished += part.bytes;
      report(0);
    }
    signal.throwIfAborted();
    const recognizer = await (this.ports.load ?? loadWhisper)(directory);
    signal.throwIfAborted();
    this.recognizer = recognizer;
    progress(1);
  }

  private signal(signal?: AbortSignal) {
    return signal ? AbortSignal.any([this.session.signal, signal]) : this.session.signal;
  }

  async transcribe(samples: Float32Array, signal?: AbortSignal): Promise<string> {
    const active = this.signal(signal);
    active.throwIfAborted();
    if (!(samples instanceof Float32Array) || samples.length > maxSamples) throw Error('Use up to 30 seconds of speech.');
    if (!samples.every(Number.isFinite)) throw Error('Invalid microphone samples.');
    if (!hasSpeech(samples)) return '';
    if (this.queued) throw Error('Whisper is still listening to the last line. Try again in a moment.');
    if (this.decoding) {
      this.queued = true;
      try { await this.decoding.catch(noProgress); }
      finally { this.queued = false; }
      active.throwIfAborted();
    }
    const decoding = this.decode(samples, active);
    this.decoding = decoding;
    try { return await decoding; }
    finally { if (this.decoding === decoding) this.decoding = undefined; }
  }

  private async decode(samples: Float32Array, signal: AbortSignal): Promise<string> {
    await this.prepare(noProgress, signal);
    signal.throwIfAborted();
    const recognizer = this.recognizer!;
    const stream = recognizer.createStream();
    stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
    const answer = await recognizer.decodeAsync(stream);
    signal.throwIfAborted();
    return tidy(answer.text);
  }

  private async readVoices(signal: AbortSignal): Promise<string[]> {
    if (!this.ports.renderWave && process.platform !== 'win32') return [];
    try {
      const bytes = await this.voiceCommand(systemVoices, '', signal);
      signal.throwIfAborted();
      const names = installedNames(bytes);
      this.voiceNames = names;
      return [...names];
    } catch {
      signal.throwIfAborted();
      throw Error('Could not list installed Windows voices.');
    }
  }

  /** Refresh when the chooser opens. Preserve the exact installed names. */
  voices(): Promise<string[]> { return this.readVoices(this.session.signal); }

  private voiceCommand(script: string, input: string, signal: AbortSignal) {
    const program = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const args = ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', script];
    return (this.ports.renderWave ?? runSystemVoice)(program, args, input, signal);
  }

  async speak(text: string, signal?: AbortSignal, name?: string): Promise<string> {
    if (typeof text !== 'string' || !text.trim() || text.length > 2500) throw Error('Choose a shorter line to speak.');
    signal?.throwIfAborted();
    this.speaking?.abort();
    const voice = this.speaking = new AbortController();
    const active = AbortSignal.any([this.signal(signal), voice.signal]);
    try {
      if (!this.ports.renderWave && process.platform !== 'win32') {
        throw Error('Local speech output needs a Windows system voice.');
      }
      const names = this.voiceNames?.length ? this.voiceNames : await this.readVoices(active);
      active.throwIfAborted();
      if (!names.length) throw Error('Install a Windows speech voice first.');
      const selected = name === undefined || name === '' ? names[0]! : name;
      if (!names.includes(selected)) throw Error('That voice is unavailable. Choose another Windows voice.');
      const bytes = await this.voiceCommand(systemVoice, JSON.stringify({ name: selected, text }), active);
      active.throwIfAborted();
      if (bytes.length <= 44 || bytes.length > maxWave || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
          bytes.toString('ascii', 8, 12) !== 'WAVE') throw Error('Windows did not return a playable voice clip.');
      return bytes.toString('base64');
    } catch (error) {
      active.throwIfAborted();
      this.voiceNames = undefined;
      throw error;
    } finally {
      if (this.speaking === voice) this.speaking = undefined;
    }
  }

  close(): void {
    this.session.abort();
    this.session = new AbortController();
    this.recognizer = undefined;
    this.voiceNames = undefined;
  }
}

const frame = SAMPLE_RATE / 50; // 20 ms
const maxSamples = 30 * SAMPLE_RATE;
const lead = 10 * frame;
const minVoiced = 6;
const silence = 23;

// Ignore DC offsets and broadband hiss. Fricatives need not start a
// sentence on their own: the lead-in still includes them with the next vowel.
function activity(samples: Float32Array): number {
  let power = 0, sum = 0, crossings = 0;
  let last = 0;
  for (const sample of samples) {
    power += sample * sample;
    sum += sample;
    if (last * sample < 0) crossings++;
    last = sample;
  }
  if (crossings > samples.length / 3) return 0;
  const mean = sum / samples.length;
  return Math.sqrt(Math.max(0, power / samples.length - mean * mean));
}

export function hasSpeech(samples: Float32Array): boolean {
  const levels: number[] = [];
  for (let i = 0; i + frame <= samples.length; i += frame) {
    const energy = activity(samples.subarray(i, i + frame));
    if (energy >= 0.006) levels.push(energy);
  }
  // Repeated tones or steady fan noise can otherwise make Whisper invent a sentence.
  // Ignore the edges of a tone, where a frame is only partly filled.
  if (levels.length < minVoiced) return false;
  levels.sort((a, b) => a - b);
  const trim = Math.max(1, Math.floor(levels.length / 10));
  return levels[levels.length - trim - 1]! > levels[trim]! * 1.15;
}

/** Bounded 16 kHz mono splitter. Keep a short lead-in, then end after 460 ms of quiet. */
export class LocalUtterances {
  private readonly onLine: (samples: Float32Array) => void;
  private readonly partial?: (samples: Float32Array) => void;
  private readonly line = new Float32Array(maxSamples);
  private nextPartial = 30;
  private used = 0;
  private voiced = 0;
  private quiet = 0;

  constructor(onLine: (samples: Float32Array) => void, partial?: (samples: Float32Array) => void) {
    this.onLine = onLine;
    this.partial = partial;
  }
  get active(): boolean { return this.voiced >= minVoiced; }

  accept(samples: Float32Array): void {
    let offset = 0;
    while (offset < samples.length) {
      const size = Math.min(frame - this.used % frame, samples.length - offset);
      this.line.set(samples.subarray(offset, offset + size), this.used);
      this.used += size;
      offset += size;
      if (this.used % frame) continue;
      const loud = activity(this.line.subarray(this.used - frame, this.used)) >= (this.voiced ? 0.006 : 0.01);
      if (loud) { this.voiced++; this.quiet = 0; }
      else if (this.voiced) this.quiet++;
      else if (this.used > lead) {
        this.line.copyWithin(0, this.used - lead, this.used);
        this.used = lead;
      }
      if (this.quiet >= silence || this.used === maxSamples) this.flush();
      else if (this.partial && this.voiced >= this.nextPartial) {
        this.nextPartial = this.voiced + 60;
        this.partial(this.line.slice(0, this.used));
      }
    }
  }

  flush(): void {
    const samples = this.active && hasSpeech(this.line.subarray(0, this.used))
      ? this.line.slice(0, this.used) : undefined;
    this.reset();
    if (samples) this.onLine(samples);
  }

  reset(): void {
    this.line.fill(0, 0, this.used);
    this.used = this.voiced = this.quiet = 0;
    this.nextPartial = 30;
  }
}
