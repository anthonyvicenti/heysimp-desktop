/**
 * Built-in local neural TTS powered by Kyutai Pocket TTS (INT8) through the
 * bundled `sherpa-onnx-node` native addon (`OfflineTts` with `model.pocket`).
 *
 * Speech synthesis stays completely offline once the model is bundled or
 * downloaded into the app's models folder. Supports built-in preset reference
 * voices and user-imported WAV voice cloning clips.
 */
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, type Stats } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
  type FileHandle,
} from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, resolve, sep } from 'node:path';

import { LIGHT_VOICES, lightVoice, LightVoices, trimQuiet } from './lightVoices';

export interface PocketVoiceInfo {
  id: string;
  name: string;
  kind: 'preset' | 'custom';
  gender?: 'female' | 'male';
  description: string;
  filePath?: string;
}

export type PocketStatus = 'not_installed' | 'downloading' | 'ready' | 'failed';

export interface PocketStatusView {
  status: PocketStatus;
  progress: number;
  note: string;
  modelDir: string;
}

export interface PocketGenerationConfig {
  silenceScale?: number;
  speed?: number;
  sid?: number;
  numSteps?: number;
  referenceAudio?: Float32Array;
  referenceSampleRate?: number;
  referenceText?: string;
  extra?: Record<string, number | string>;
}

export interface PocketGenerateProgress {
  samples: Float32Array;
  progress: number;
}

export interface PocketTtsRequest {
  text: string;
  sid: number;
  speed: number;
  enableExternalBuffer?: boolean;
  generationConfig?: PocketGenerationConfig;
  onProgress?: (info: PocketGenerateProgress) => number | boolean | void;
}

export interface PocketGeneratedAudio {
  samples: Float32Array;
  sampleRate: number;
}

export interface PocketTtsEngine {
  readonly sampleRate?: number;
  generateAsync(request: PocketTtsRequest): Promise<PocketGeneratedAudio>;
}

export interface PocketTtsPorts {
  request?: typeof fetch;
  loadTts?: (config: object) => Promise<PocketTtsEngine>;
  readWave?: (file: string) => { samples: Float32Array; sampleRate: number };
  extractTarBz2?: (archive: string, dest: string) => Promise<void>;
  /** Override base URL for preset reference WAV downloads (tests / mirrors). */
  presetVoicesBaseUrl?: string;
  /** Explicitly enable/disable auto-downloading official Kyutai preset WAVs on demand. */
  downloadPresets?: boolean;
  /** The light voices' engine (tests give a stand-in). */
  light?: LightVoices;
  /** Override ONNX Runtime CPU thread count (defaults to `optimalPocketThreads()`). */
  numThreads?: number;
}

export interface PocketSpeakOptions {
  voiceId?: string;
  speed?: number;
  /** Override flow-matching decode steps (defaults to `DEFAULT_POCKET_NUM_STEPS = 5`). */
  numSteps?: number;
  signal?: AbortSignal;
  /** When true, fail with a clear error instead of falling back to another speaker if a preset sample cannot be fetched. */
  requirePresetSample?: boolean;
  onChunk?: (wavBase64: string, progress: number) => void;
}

const RELEASE_NAME = 'sherpa-onnx-pocket-tts-int8-2026-01-26';
const MODEL_FOLDER_NAME = 'pocket-tts-int8';
export const DEFAULT_POCKET_TTS_URL =
  `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${RELEASE_NAME}.tar.bz2`;
export const DEFAULT_POCKET_VOICES_BASE_URL =
  'https://huggingface.co/kyutai/tts-voices/resolve/main/';
export const DEFAULT_POCKET_VOICE_ID = 'fantine';

const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024; // 300 MB safety cap
const MAX_VOICE_WAV_BYTES = 15 * 1024 * 1024; // 15 MB clip cap
const MIN_VOICE_SECONDS = 0.5;
const MAX_VOICE_SECONDS = 30;
/**
 * Cap reference conditioning audio at 10s during synthesis (matching sherpa-onnx's
 * official Pocket TTS config) so oversized 15–30s clips don't bloat encoder and
 * KV-cache work while preserving full natural prosody.
 */
export const MAX_SYNTHESIS_REF_SECONDS = 10.0;
/**
 * Default flow-matching decode steps for Pocket TTS INT8 (`lm_flow.int8.onnx`).
 * Lowering below 5 under-converges INT8 Euler sampling and sounds grainy; speed
 * gains come losslessly from pre-warming, CPU threading, and sentence streaming.
 */
export const DEFAULT_POCKET_NUM_STEPS = 5;
/**
 * sherpa-onnx shortens every pause to a fifth unless told otherwise, which
 * makes the voice sound chopped. `trimQuiet` takes out only the overlong ones.
 */
const NATURAL_PAUSES = 1;
const REF_SILENCE_THRESHOLD = 0.008;
const REF_LEAD_IN_SECONDS = 0.05;
const REF_FADE_OUT_SECONDS = 0.01;
const MIN_SAMPLE_RATE = 8_000;
const MAX_SAMPLE_RATE = 192_000;
const DEFAULT_OUTPUT_SAMPLE_RATE = 24_000;
const MAX_SPEAK_CHARS = 4_000;
const MAX_VOICE_NAME_CHARS = 40;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const PRESET_DOWNLOAD_TIMEOUT_MS = 30_000;

/**
 * Picks an optimal ONNX Runtime CPU thread count for Pocket TTS (~100M INT8):
 * scales up to 4 threads on multi-core desktops without hitting small-batch
 * thread-sync overhead or starving games/Electron.
 */
export function optimalPocketThreads(logicalCores = availableParallelism()): number {
  const cores = Number.isFinite(logicalCores) && logicalCores > 0 ? Math.floor(logicalCores) : 2;
  return Math.max(2, Math.min(4, Math.floor(cores / 2)));
}

/**
 * Trims oversized reference clips (> `maxSeconds`) down to an active-speech
 * window so Pocket TTS does not waste encoder/KV-cache work on 10–30s clips.
 * Short clips (`<= maxSeconds`) are returned untouched.
 */
export function trimReferenceWave(
  wave: { samples: Float32Array; sampleRate: number },
  maxSeconds = MAX_SYNTHESIS_REF_SECONDS,
): { samples: Float32Array; sampleRate: number } {
  if (!Number.isFinite(maxSeconds) || maxSeconds <= 0 || !Number.isFinite(wave.sampleRate) || wave.sampleRate <= 0) {
    return wave;
  }
  const maxSamples = Math.round(maxSeconds * wave.sampleRate);
  if (wave.samples.length <= maxSamples) return wave;
  let speechStart = 0;
  for (let i = 0; i < wave.samples.length; i++) {
    if (Math.abs(wave.samples[i] ?? 0) >= REF_SILENCE_THRESHOLD) {
      speechStart = i;
      break;
    }
  }
  const leadIn = Math.round(REF_LEAD_IN_SECONDS * wave.sampleRate);
  const start = Math.max(0, Math.min(speechStart - leadIn, wave.samples.length - maxSamples));
  const sliced = wave.samples.slice(start, start + maxSamples);
  // Apply a brief 10ms fade-out when trimming mid-clip so the reference boundary never clicks.
  const fadeSamples = Math.min(sliced.length, Math.round(REF_FADE_OUT_SECONDS * wave.sampleRate));
  if (fadeSamples > 1) {
    const fadeStart = sliced.length - fadeSamples;
    for (let i = 0; i < fadeSamples; i++) {
      sliced[fadeStart + i] = (sliced[fadeStart + i] ?? 0) * ((fadeSamples - 1 - i) / (fadeSamples - 1));
    }
  }
  return {
    samples: sliced,
    sampleRate: wave.sampleRate,
  };
}

const SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

interface PresetVoiceSpec extends PocketVoiceInfo {
  readonly sampleRelPath: string;
}

/**
 * Official Kyutai Pocket TTS preset voices from `kyutai/tts-voices`
 * (CC BY 4.0 and CC0 clips only — each voice has its own distinct reference `.wav`
 * downloaded and cached once under `local/voices/presets/<id>.wav`).
 */
const PRESET_VOICE_SPECS: readonly PresetVoiceSpec[] = Object.freeze([
  Object.freeze<PresetVoiceSpec>({
    id: 'fantine',
    name: 'Fantine',
    kind: 'preset',
    gender: 'female',
    description: 'British woman, poised and gentle (default)',
    sampleRelPath: 'vctk/p244_023_enhanced.wav',
  }),
  Object.freeze<PresetVoiceSpec>({
    id: 'alba',
    name: 'Alba',
    kind: 'preset',
    gender: 'female',
    description: 'Warm, natural casual voice',
    sampleRelPath: 'alba-mackenna/casual.wav',
  }),
  Object.freeze<PresetVoiceSpec>({
    id: 'eve',
    name: 'Eve',
    kind: 'preset',
    gender: 'female',
    description: 'American woman, bright and clear',
    sampleRelPath: 'vctk/p361_023_enhanced.wav',
  }),
  Object.freeze<PresetVoiceSpec>({
    id: 'mary',
    name: 'Mary',
    kind: 'preset',
    gender: 'female',
    description: 'American woman, relaxed and friendly',
    sampleRelPath: 'vctk/p333_023_enhanced.wav',
  }),
  Object.freeze<PresetVoiceSpec>({
    id: 'jane',
    name: 'Jane',
    kind: 'preset',
    gender: 'female',
    description: 'American woman, crisp and expressive',
    sampleRelPath: 'vctk/p339_023_enhanced.wav',
  }),
  Object.freeze<PresetVoiceSpec>({
    id: 'azelma',
    name: 'Azelma',
    kind: 'preset',
    gender: 'female',
    description: 'Canadian woman, warm and steady',
    sampleRelPath: 'vctk/p303_023_enhanced.wav',
  }),
  Object.freeze<PresetVoiceSpec>({
    id: 'eponine',
    name: 'Eponine',
    kind: 'preset',
    gender: 'female',
    description: 'Scottish woman, clear and lively',
    sampleRelPath: 'vctk/p262_023_enhanced.wav',
  }),
  Object.freeze<PresetVoiceSpec>({
    id: 'anna',
    name: 'Anna',
    kind: 'preset',
    gender: 'female',
    description: 'British woman, soft and calm',
    sampleRelPath: 'vctk/p228_023_enhanced.wav',
  }),
  Object.freeze<PresetVoiceSpec>({
    id: 'marius',
    name: 'Marius',
    kind: 'preset',
    gender: 'male',
    description: 'Natural man, warm and conversational',
    sampleRelPath: 'voice-donations/Selfie.wav',
  }),
  Object.freeze<PresetVoiceSpec>({
    id: 'javert',
    name: 'Javert',
    kind: 'preset',
    gender: 'male',
    description: 'Deep man, calm and composed',
    sampleRelPath: 'voice-donations/Butter.wav',
  }),
  Object.freeze<PresetVoiceSpec>({
    id: 'michael',
    name: 'Michael',
    kind: 'preset',
    gender: 'male',
    description: 'American man, clear and upbeat',
    sampleRelPath: 'vctk/p360_023_enhanced.wav',
  }),
  Object.freeze<PresetVoiceSpec>({
    id: 'charles',
    name: 'Charles',
    kind: 'preset',
    gender: 'male',
    description: 'British man, measured and articulate',
    sampleRelPath: 'vctk/p254_023_enhanced.wav',
  }),
]);

export const DEFAULT_POCKET_VOICES: readonly PocketVoiceInfo[] = Object.freeze([
  ...PRESET_VOICE_SPECS.map(({ id, name, kind, gender, description }) =>
    Object.freeze<PocketVoiceInfo>({ id, name, kind, gender, description }),
  ),
  ...LIGHT_VOICES.map(({ id, name, gender, description }) =>
    Object.freeze<PocketVoiceInfo>({ id, name, kind: 'preset', gender, description }),
  ),
]);

const PRESET_VOICE_BY_ID = new Map<string, PresetVoiceSpec>(PRESET_VOICE_SPECS.map((v) => [v.id, v]));
const PRESET_VOICE_IDS = new Set<string>([...DEFAULT_POCKET_VOICES.map((v) => v.id), 'default']);

interface ResolvedModelFiles {
  lmFlow: string;
  lmMain: string;
  encoder: string;
  decoder: string;
  textConditioner: string;
  vocabJson: string;
  tokenScoresJson: string;
}

const MODEL_FILE_CANDIDATES: ReadonlyArray<{
  key: keyof ResolvedModelFiles;
  candidates: readonly string[];
}> = [
  { key: 'lmFlow', candidates: ['lm_flow.int8.onnx', 'lm_flow.onnx'] },
  { key: 'lmMain', candidates: ['lm_main.int8.onnx', 'lm_main.onnx'] },
  { key: 'encoder', candidates: ['encoder.onnx', 'encoder.int8.onnx'] },
  { key: 'decoder', candidates: ['decoder.int8.onnx', 'decoder.onnx'] },
  { key: 'textConditioner', candidates: ['text_conditioner.onnx', 'text_conditioner.int8.onnx'] },
  { key: 'vocabJson', candidates: ['vocab.json'] },
  { key: 'tokenScoresJson', candidates: ['token_scores.json'] },
];

interface CustomVoiceRecord {
  id: string;
  name: string;
  description: string;
  createdAt: string;
}

interface CachedWave {
  mtimeMs: number;
  size: number;
  wave: { samples: Float32Array; sampleRate: number };
}

type ProgressCallback = (fraction: number) => void;

/**
 * Pure encoder producing a valid 16-bit mono RIFF/WAVE Buffer
 * (44-byte canonical header + clamped int16 PCM payload).
 */
export function encodeWavPcm16(samples: Float32Array, sampleRate: number): Buffer {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || sampleRate > 384_000) {
    throw new Error(`Invalid WAV sample rate: ${String(sampleRate)}.`);
  }
  const rate = Math.round(sampleRate);
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = Buffer.allocUnsafe(44 + dataBytes);

  buffer.write('RIFF', 0, 4, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 4, 'ascii');
  buffer.write('fmt ', 12, 4, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM fmt chunk size
  buffer.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  buffer.writeUInt16LE(1, 22); // NumChannels = 1 (mono)
  buffer.writeUInt32LE(rate, 24); // SampleRate
  buffer.writeUInt32LE(rate * 2, 28); // ByteRate = SampleRate * 1 * 2
  buffer.writeUInt16LE(2, 32); // BlockAlign = 1 * 2
  buffer.writeUInt16LE(16, 34); // BitsPerSample = 16
  buffer.write('data', 36, 4, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < numSamples; i++) {
    const raw = samples[i] ?? 0;
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    const scaled = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    const pcm = Math.max(-32768, Math.min(32767, scaled));
    buffer.writeInt16LE(pcm, 44 + i * 2);
  }

  return buffer;
}

/**
 * Validates a RIFF/WAVE file (16-bit PCM or 32-bit IEEE float, mono or stereo),
 * downmixes stereo to mono Float32Array in [-1, 1], and rejects oversized,
 * malformed, too-short (< 0.5s), or too-long (> 30s) clips.
 */
export function parseWavMono(bytes: Buffer): { samples: Float32Array; sampleRate: number } {
  if (!Buffer.isBuffer(bytes)) {
    throw new Error('Invalid WAV data: expected a binary buffer.');
  }
  if (bytes.byteLength > MAX_VOICE_WAV_BYTES) {
    throw new Error('Voice WAV file is too large (maximum 15 MB).');
  }
  if (bytes.byteLength < 44) {
    throw new Error('Invalid WAV file: header is truncated.');
  }
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Invalid WAV file: expected a RIFF/WAVE header.');
  }

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let hasFmt = false;

  let dataOffset = -1;
  let dataLength = 0;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = bytes.toString('ascii', offset, offset + 4);
    const chunkSize = bytes.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;

    if (chunkStart + chunkSize > bytes.byteLength) {
      throw new Error(`Invalid WAV file: truncated "${chunkId}" chunk.`);
    }

    if (chunkId === 'fmt ') {
      if (chunkSize < 16) {
        throw new Error('Invalid WAV file: fmt chunk is too small.');
      }
      let formatTag = bytes.readUInt16LE(chunkStart);
      numChannels = bytes.readUInt16LE(chunkStart + 2);
      sampleRate = bytes.readUInt32LE(chunkStart + 4);
      blockAlign = bytes.readUInt16LE(chunkStart + 12);
      bitsPerSample = bytes.readUInt16LE(chunkStart + 14);

      if (formatTag === 0xfffe && chunkSize >= 40) {
        // WAVE_FORMAT_EXTENSIBLE: first 2 bytes of SubFormat GUID identify PCM (1) or IEEE float (3).
        formatTag = bytes.readUInt16LE(chunkStart + 24);
      }

      audioFormat = formatTag;
      hasFmt = true;
    } else if (chunkId === 'data' && dataOffset === -1) {
      dataOffset = chunkStart;
      dataLength = chunkSize;
    }

    // RIFF chunks are word-aligned (padded by 1 byte when chunkSize is odd).
    const paddedSize = chunkSize + (chunkSize % 2);
    offset = chunkStart + paddedSize;
  }

  if (!hasFmt || dataOffset === -1) {
    throw new Error('Invalid WAV file: missing fmt or data chunk.');
  }

  const isPcm16 = audioFormat === 1 && bitsPerSample === 16;
  const isFloat32 = audioFormat === 3 && bitsPerSample === 32;
  if (!isPcm16 && !isFloat32) {
    throw new Error(
      `Unsupported WAV format (expected 16-bit PCM or 32-bit float; got format ${audioFormat}, ${bitsPerSample}-bit).`,
    );
  }
  if (numChannels !== 1 && numChannels !== 2) {
    throw new Error(`Unsupported WAV channel count (${numChannels}; expected mono or stereo).`);
  }
  if (sampleRate < MIN_SAMPLE_RATE || sampleRate > MAX_SAMPLE_RATE) {
    throw new Error(
      `Unsupported WAV sample rate (${sampleRate} Hz; expected ${MIN_SAMPLE_RATE}-${MAX_SAMPLE_RATE} Hz).`,
    );
  }

  const bytesPerSample = bitsPerSample / 8;
  const expectedBlockAlign = numChannels * bytesPerSample;
  if (blockAlign !== expectedBlockAlign) {
    throw new Error('Invalid WAV file: inconsistent block alignment.');
  }
  if (dataLength < expectedBlockAlign || dataLength % expectedBlockAlign !== 0) {
    throw new Error('Invalid WAV file: audio data length is empty or misaligned.');
  }

  const frameCount = dataLength / expectedBlockAlign;
  const durationSeconds = frameCount / sampleRate;
  if (durationSeconds < MIN_VOICE_SECONDS) {
    throw new Error(
      `Voice clip is too short (${durationSeconds.toFixed(2)}s; minimum is ${MIN_VOICE_SECONDS}s).`,
    );
  }
  if (durationSeconds > MAX_VOICE_SECONDS) {
    throw new Error(
      `Voice clip is too long (${durationSeconds.toFixed(1)}s; maximum is ${MAX_VOICE_SECONDS}s).`,
    );
  }

  const samples = new Float32Array(frameCount);
  if (isPcm16) {
    if (numChannels === 1) {
      for (let i = 0; i < frameCount; i++) {
        samples[i] = bytes.readInt16LE(dataOffset + i * 2) / 32768;
      }
    } else {
      for (let i = 0; i < frameCount; i++) {
        const pos = dataOffset + i * 4;
        const left = bytes.readInt16LE(pos) / 32768;
        const right = bytes.readInt16LE(pos + 2) / 32768;
        samples[i] = (left + right) * 0.5;
      }
    }
  } else {
    if (numChannels === 1) {
      for (let i = 0; i < frameCount; i++) {
        const value = bytes.readFloatLE(dataOffset + i * 4);
        if (!Number.isFinite(value)) {
          throw new Error('Invalid WAV file: contains non-finite audio samples.');
        }
        samples[i] = Math.max(-1, Math.min(1, value));
      }
    } else {
      for (let i = 0; i < frameCount; i++) {
        const pos = dataOffset + i * 8;
        const left = bytes.readFloatLE(pos);
        const right = bytes.readFloatLE(pos + 4);
        if (!Number.isFinite(left) || !Number.isFinite(right)) {
          throw new Error('Invalid WAV file: contains non-finite audio samples.');
        }
        samples[i] = Math.max(-1, Math.min(1, (left + right) * 0.5));
      }
    }
  }

  return { samples, sampleRate };
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.name === 'AbortError';
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = () => {
      promise.catch(() => {});
      rejectPromise(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolvePromise(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        rejectPromise(err);
      },
    );
  });
}

function isRegularFileSync(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveModelFiles(dir: string): ResolvedModelFiles | null {
  if (!dir) return null;
  try {
    if (!statSync(dir).isDirectory()) return null;
  } catch {
    return null;
  }

  const found: Partial<ResolvedModelFiles> = {};
  for (const { key, candidates } of MODEL_FILE_CANDIDATES) {
    let matched: string | undefined;
    for (const candidate of candidates) {
      const full = join(dir, candidate);
      if (isRegularFileSync(full)) {
        matched = full;
        break;
      }
    }
    if (!matched) return null;
    found[key] = matched;
  }
  return found as ResolvedModelFiles;
}

function resolveDownloadUrl(): string {
  const raw = process.env.HEYSIMP_POCKET_TTS_URL?.trim();
  const target = raw || DEFAULT_POCKET_TTS_URL;
  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    throw new Error('Invalid HEYSIMP_POCKET_TTS_URL.');
  }
  const isHttps = parsed.protocol === 'https:';
  const isLoopbackHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]');
  if (!isHttps && !isLoopbackHttp) {
    throw new Error('Pocket TTS download URL must use HTTPS (or loopback HTTP).');
  }
  return parsed.toString();
}

function isSafeArchiveEntry(entry: string): boolean {
  if (!entry || entry.includes('\0')) return false;
  if (entry.startsWith('/') || entry.startsWith('\\')) return false;
  if (/^[a-zA-Z]:/.test(entry)) return false;
  const segments = entry.split(/[\\/]/);
  return !segments.some((segment) => segment === '..');
}

function execFileText(
  program: string,
  args: readonly string[],
  signal: AbortSignal,
  timeoutMs: number,
  maxBuffer: number,
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal.aborted) {
      rejectPromise(abortError(signal));
      return;
    }
    execFile(
      program,
      [...args],
      { shell: false, windowsHide: true, timeout: timeoutMs, maxBuffer, encoding: 'utf8', signal },
      (error, stdout) => {
        if (signal.aborted) {
          rejectPromise(abortError(signal));
        } else if (error) {
          rejectPromise(error);
        } else {
          resolvePromise(stdout);
        }
      },
    );
  });
}

async function defaultExtractTarBz2(archivePath: string, destDir: string, signal: AbortSignal): Promise<void> {
  let listing: string;
  try {
    listing = await execFileText('tar', ['-tjf', archivePath], signal, 60_000, 4 * 1024 * 1024);
  } catch (err) {
    if (isAbortError(err, signal)) throw abortError(signal);
    throw new Error('Could not inspect Pocket TTS archive. Ensure tar with bzip2 support is available.');
  }
  const entries = listing
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (entries.length === 0) {
    throw new Error('Downloaded Pocket TTS archive is empty.');
  }
  for (const entry of entries) {
    if (!isSafeArchiveEntry(entry)) {
      throw new Error(`Downloaded Pocket TTS archive contains an unsafe path: ${entry}`);
    }
  }
  try {
    await execFileText('tar', ['-xjf', archivePath, '-C', destDir], signal, 180_000, 1024 * 1024);
  } catch (err) {
    if (isAbortError(err, signal)) throw abortError(signal);
    throw new Error('Could not extract Pocket TTS model archive.');
  }
}

async function assertNoSymlinks(rootDir: string): Promise<void> {
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(current, entry.name);
      const st = await lstat(full);
      if (st.isSymbolicLink()) {
        throw new Error(`Pocket TTS archive contains disallowed symbolic link: ${entry.name}`);
      }
      if (st.isDirectory()) {
        stack.push(full);
      }
    }
  }
}

async function writeAll(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    if (bytesWritten <= 0) {
      throw new Error('Failed writing Pocket TTS model archive to disk.');
    }
    offset += bytesWritten;
  }
}

async function loadNativePocketTts(config: object): Promise<PocketTtsEngine> {
  const { OfflineTts } = require('sherpa-onnx-node') as {
    OfflineTts: { createAsync(cfg: object): Promise<PocketTtsEngine> };
  };
  return OfflineTts.createAsync(config);
}

function firstWavInDirSync(dir: string): string | undefined {
  if (!dir || !existsSync(dir)) return undefined;
  try {
    const entries = readdirSync(dir).sort((a, b) => a.localeCompare(b));
    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith('.wav')) continue;
      const full = join(dir, entry);
      if (isRegularFileSync(full)) return full;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function makeSyntheticFallbackWave(): { samples: Float32Array; sampleRate: number } {
  const sampleRate = DEFAULT_OUTPUT_SAMPLE_RATE;
  const length = sampleRate; // 1.0 second
  const samples = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    // Low-level smooth harmonic fallback (-54 dB) for environments without a bundled WAV.
    samples[i] = 0.002 * Math.sin((2 * Math.PI * 220 * i) / sampleRate);
  }
  return { samples, sampleRate };
}

function cleanVoiceName(name: string): string {
  if (typeof name !== 'string' || CONTROL_CHARS.test(name)) {
    throw new Error('Voice name must be 1 to 40 plain-text characters.');
  }
  const cleaned = name.trim().replace(/\s+/g, ' ');
  if (cleaned.length < 1 || cleaned.length > MAX_VOICE_NAME_CHARS) {
    throw new Error(`Voice name must be between 1 and ${MAX_VOICE_NAME_CHARS} characters.`);
  }
  return cleaned;
}

function makeCustomVoiceId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const suffix = randomBytes(4).toString('hex');
  return `custom-${slug || 'voice'}-${suffix}`;
}

function ensureInsideDir(dir: string, targetPath: string): string {
  const resolvedDir = resolve(dir);
  const resolvedTarget = resolve(targetPath);
  const prefix = resolvedDir.endsWith(sep) ? resolvedDir : resolvedDir + sep;
  if (!resolvedTarget.startsWith(prefix)) {
    throw new Error('Invalid voice path.');
  }
  return resolvedTarget;
}

/**
 * Local Pocket TTS engine controller.
 *
 * Handles model installation/extraction, preset & custom voice management,
 * reference WAV loading, and serialized non-blocking synthesis via
 * `sherpa-onnx-node`.
 */
export class PocketTts {
  private readonly modelsRoot: string;
  private readonly cacheDir: string;
  private readonly voicesDir: string;
  private readonly customVoicesDir: string;
  private readonly presetsVoicesDir: string;
  private readonly customMetaPath: string;
  private readonly bundledDir?: string;
  private readonly ports: PocketTtsPorts;

  private session = new AbortController();
  private tts?: PocketTtsEngine;
  private preparing?: Promise<void>;
  private prepareController?: AbortController;
  private prepareWaiters = 0;
  private readonly progressListeners = new Set<ProgressCallback>();

  private statusState: PocketStatus = 'not_installed';
  private statusProgress = 0;
  private statusNote = '';

  private speakTail: Promise<void> = Promise.resolve();
  private voiceStoreTail: Promise<void> = Promise.resolve();
  private readonly waveCache = new Map<string, CachedWave>();
  private readonly presetDownloads = new Map<string, Promise<string | undefined>>();
  private readonly presetBaseUrl: string;
  private readonly shouldDownloadPresets: boolean;
  private readonly light: LightVoices;

  constructor(modelsRoot: string, voicesDir: string, bundledDir?: string, ports: PocketTtsPorts = {}) {
    this.modelsRoot = modelsRoot;
    this.cacheDir = join(modelsRoot, MODEL_FOLDER_NAME);
    this.voicesDir = voicesDir;
    this.customVoicesDir = join(voicesDir, 'custom');
    this.presetsVoicesDir = join(voicesDir, 'presets');
    this.customMetaPath = join(this.customVoicesDir, 'voices.json');
    this.bundledDir = bundledDir;
    this.ports = ports;
    this.light = ports.light ?? new LightVoices(modelsRoot);
    const base = (ports.presetVoicesBaseUrl ?? DEFAULT_POCKET_VOICES_BASE_URL).trim();
    this.presetBaseUrl = base ? (base.endsWith('/') ? base : `${base}/`) : '';
    // Auto-download official Kyutai reference WAVs in production and whenever a
    // custom `request` port is supplied; stay offline in unit tests that stub
    // only `loadTts` without mocking network requests.
    this.shouldDownloadPresets = ports.downloadPresets ?? (Boolean(ports.request) || !ports.loadTts);
  }

  get ready(): boolean {
    return this.tts !== undefined;
  }

  /** Checks whether all required Pocket TTS model files exist on disk without loading native code. */
  isInstalled(): boolean {
    return this.resolveInstalledModel() !== null;
  }

  statusView(): PocketStatusView {
    const modelDir = this.activeModelDir();
    if (this.statusState === 'downloading') {
      return {
        status: 'downloading',
        progress: this.statusProgress,
        note: this.statusNote || 'Preparing Pocket TTS model...',
        modelDir,
      };
    }
    if (this.ready) {
      return {
        status: 'ready',
        progress: 1,
        note: 'Pocket TTS ready.',
        modelDir,
      };
    }
    if (this.isInstalled()) {
      if (this.statusState === 'failed') {
        return {
          status: 'failed',
          progress: 0,
          note: this.statusNote || 'Pocket TTS failed to load.',
          modelDir,
        };
      }
      return {
        status: 'ready',
        progress: 1,
        note: 'Pocket TTS ready.',
        modelDir,
      };
    }
    if (this.statusState === 'failed') {
      return {
        status: 'failed',
        progress: this.statusProgress,
        note: this.statusNote || 'Pocket TTS preparation failed.',
        modelDir,
      };
    }
    return {
      status: 'not_installed',
      progress: 0,
      note: 'Pocket TTS model not installed.',
      modelDir,
    };
  }

  /**
   * Downloads and extracts Pocket TTS if missing, then loads `OfflineTts` once.
   * Concurrent calls share the same underlying operation.
   */
  async prepare(progress?: ProgressCallback, signal?: AbortSignal): Promise<void> {
    const active = this.combineSignal(signal);
    active.throwIfAborted();
    if (this.ready) {
      progress?.(1);
      return;
    }

    if (!this.preparing) {
      const controller = new AbortController();
      this.prepareController = controller;
      const taskSignal = AbortSignal.any([this.session.signal, controller.signal]);
      const task = this.installAndLoad(taskSignal).finally(() => {
        if (this.preparing === task) {
          this.preparing = undefined;
          this.prepareController = undefined;
        }
      });
      // Prevent unhandled rejection if every caller aborts before the task settles.
      task.catch(() => {});
      this.preparing = task;
    }

    const task = this.preparing;
    this.prepareWaiters += 1;
    if (progress) {
      this.progressListeners.add(progress);
      if (this.statusState === 'downloading') {
        progress(this.statusProgress);
      }
    }

    try {
      await raceAbort(task, active);
    } finally {
      this.prepareWaiters = Math.max(0, this.prepareWaiters - 1);
      if (progress) this.progressListeners.delete(progress);
      if (this.prepareWaiters === 0 && this.preparing === task && active.aborted) {
        this.prepareController?.abort(active.reason);
      }
    }

    active.throwIfAborted();
  }

  /** Whether this voice speaks by itself, without the full Pocket TTS model. */
  usesLight(voiceId?: string): boolean {
    const id = voiceId?.trim();
    return id !== undefined && this.light.isInstalled(id);
  }

  /**
   * Background pre-warm when the Pocket TTS model is already installed on disk:
   * loads the ONNX engine and pre-caches the requested voice reference WAV in
   * memory so the first reply speaks immediately without a cold load stall.
   * Never triggers an unsolicited download when the model is not yet installed.
   */
  async warmup(voiceId?: string, signal?: AbortSignal): Promise<void> {
    const lightId = voiceId?.trim();
    if (lightId && this.light.isInstalled(lightId)) {
      await this.light.warmup(lightId);
      return;
    }
    if (!this.isInstalled()) return;
    const active = this.combineSignal(signal);
    active.throwIfAborted();
    if (!this.ready) {
      await this.prepare(undefined, active);
    }
    active.throwIfAborted();
    const target = voiceId?.trim();
    const safeVoice = target && SAFE_ID_PATTERN.test(target) ? target : DEFAULT_POCKET_VOICE_ID;
    await this.resolveReferenceWave(safeVoice, active, false).catch((err) => {
      if (isAbortError(err, active)) throw abortError(active);
    });
  }

  /**
   * Lists built-in preset voices (with `filePath` populated whenever a reference
   * `.wav` is found on disk) followed by custom voices stored under `voicesDir/custom/`.
   */
  listVoices(): PocketVoiceInfo[] {
    const presets: PocketVoiceInfo[] = DEFAULT_POCKET_VOICES.map((preset) => {
      const filePath = this.findPresetVoicePath(preset.id);
      return filePath ? { ...preset, filePath } : { ...preset };
    });

    const custom = this.readCustomVoiceEntries();
    return [...presets, ...custom];
  }

  /**
   * Imports a validated WAV reference clip into `voicesDir/custom/<id>.wav` (mode 0o600)
   * and persists its metadata to `voicesDir/custom/voices.json`.
   */
  async importVoice(name: string, wavFilePath: string): Promise<PocketVoiceInfo> {
    const cleanedName = cleanVoiceName(name);
    if (typeof wavFilePath !== 'string' || !wavFilePath.trim() || wavFilePath.includes('\0')) {
      throw new Error('Provide a valid WAV file path.');
    }

    let sourceStat: Stats;
    try {
      sourceStat = await stat(wavFilePath);
    } catch {
      throw new Error('Voice WAV file could not be found.');
    }
    if (!sourceStat.isFile()) {
      throw new Error('Voice path must point to a WAV file.');
    }
    if (sourceStat.size > MAX_VOICE_WAV_BYTES) {
      throw new Error('Voice WAV file is too large (maximum 15 MB).');
    }

    const bytes = await readFile(wavFilePath);
    const parsed = parseWavMono(bytes);
    const durationSec = parsed.samples.length / parsed.sampleRate;

    return this.withVoiceStoreLock(async () => {
      await mkdir(this.customVoicesDir, { recursive: true, mode: 0o700 });

      let id = makeCustomVoiceId(cleanedName);
      while (PRESET_VOICE_IDS.has(id) || existsSync(join(this.customVoicesDir, `${id}.wav`))) {
        id = makeCustomVoiceId(cleanedName);
      }

      const destPath = ensureInsideDir(this.customVoicesDir, join(this.customVoicesDir, `${id}.wav`));
      const tempWav = `${destPath}.tmp-${randomUUID()}`;
      try {
        await writeFile(tempWav, bytes, { mode: 0o600 });
        await chmod(tempWav, 0o600).catch(() => {});
        await rename(tempWav, destPath);
      } catch (err) {
        await unlink(tempWav).catch(() => {});
        throw err;
      }

      const description = `Custom voice (${durationSec.toFixed(1)}s reference clip).`;
      const records = this.readCustomMetadataRecords().filter((record) => record.id !== id);
      records.push({
        id,
        name: cleanedName,
        description,
        createdAt: new Date().toISOString(),
      });
      await this.writeCustomMetadataRecords(records);
      this.waveCache.delete(destPath);

      return {
        id,
        name: cleanedName,
        kind: 'custom',
        description,
        filePath: destPath,
      };
    });
  }

  /**
   * Deletes a custom voice by ID. Refuses built-in preset IDs and rejects
   * path-traversal or malformed IDs.
   */
  async deleteVoice(id: string): Promise<boolean> {
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('Invalid voice ID.');
    }
    const trimmed = id.trim();
    if (PRESET_VOICE_IDS.has(trimmed.toLowerCase())) {
      throw new Error(`Cannot delete built-in preset voice "${trimmed}".`);
    }
    if (!SAFE_ID_PATTERN.test(trimmed)) {
      throw new Error('Invalid voice ID.');
    }

    return this.withVoiceStoreLock(async () => {
      const wavPath = ensureInsideDir(this.customVoicesDir, join(this.customVoicesDir, `${trimmed}.wav`));
      const records = this.readCustomMetadataRecords();
      const hadRecord = records.some((record) => record.id === trimmed);
      let hadFile = false;

      try {
        const st = await lstat(wavPath);
        if (st.isFile() || st.isSymbolicLink()) {
          await unlink(wavPath);
          hadFile = true;
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }

      this.waveCache.delete(wavPath);

      if (hadRecord) {
        const next = records.filter((record) => record.id !== trimmed);
        await this.writeCustomMetadataRecords(next);
      }

      return hadFile || hadRecord;
    });
  }

  /**
   * Synthesizes `text` serially using Pocket TTS and returns a base64-encoded
   * 16-bit mono RIFF/WAVE clip.
   */
  async speak(text: string, options: PocketSpeakOptions = {}): Promise<string> {
    if (typeof text !== 'string') {
      throw new Error('Speech text must be a string.');
    }
    const cleaned = text.trim();
    if (!cleaned || cleaned.length > MAX_SPEAK_CHARS) {
      throw new Error(`Choose between 1 and ${MAX_SPEAK_CHARS} characters to speak.`);
    }

    const speed = options.speed ?? 1.0;
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2.0) {
      throw new Error('Speech speed must be between 0.5 and 2.0.');
    }

    const rawNumSteps = options.numSteps;
    const numSteps = typeof rawNumSteps === 'number' && Number.isFinite(rawNumSteps)
      ? Math.max(1, Math.min(10, Math.round(rawNumSteps)))
      : DEFAULT_POCKET_NUM_STEPS;

    let requestedVoiceId = options.voiceId?.trim();
    if (requestedVoiceId !== undefined && requestedVoiceId !== '' && !SAFE_ID_PATTERN.test(requestedVoiceId)) {
      throw new Error('Invalid voice ID.');
    }

    const active = this.combineSignal(options.signal);
    active.throwIfAborted();

    const light = lightVoice(requestedVoiceId);
    if (light) {
      if (!this.light.isInstalled(light.id)) {
        const download = this.installLight(light.id);
        // A preview waits to hear the real voice. A reply is spoken in the closest voice meanwhile.
        if (options.requirePresetSample) await raceAbort(download, active);
        else download.catch(() => {});
      }
      if (this.light.isInstalled(light.id)) {
        try {
          const { samples, sampleRate } = await this.light.speak(cleaned, light.id, active);
          return encodeWavPcm16(samples, sampleRate).toString('base64');
        } catch (err) {
          // Say the line in the closest full voice when there is one, instead of not at all.
          if (active.aborted || options.requirePresetSample || !this.isInstalled()) throw err;
        }
      }
      requestedVoiceId = light.standIn;
    }

    // Reserve a FIFO slot in the serial queue so native ONNX synthesis calls never overlap.
    const previous = this.speakTail;
    let releaseSlot!: () => void;
    this.speakTail = new Promise<void>((resolveSlot) => {
      releaseSlot = resolveSlot;
    });

    try {
      await raceAbort(previous, active);
    } catch (err) {
      previous.then(releaseSlot, releaseSlot);
      throw err;
    }

    if (active.aborted) {
      releaseSlot();
      throw abortError(active);
    }

    let nativeStarted = false;

    try {
      if (!this.ready) {
        await this.prepare(undefined, active);
      }
      active.throwIfAborted();

      const tts = this.tts;
      if (!tts) {
        throw new Error('Pocket TTS engine is not loaded.');
      }

      const reference = await this.resolveReferenceWave(
        requestedVoiceId || DEFAULT_POCKET_VOICE_ID,
        active,
        options.requirePresetSample === true,
      );
      active.throwIfAborted();

      let chunkError: unknown;
      const chunkSampleRate =
        tts.sampleRate && Number.isFinite(tts.sampleRate) && tts.sampleRate > 0
          ? tts.sampleRate
          : DEFAULT_OUTPUT_SAMPLE_RATE;

      const generatePromise = tts.generateAsync({
        text: cleaned,
        sid: 0,
        speed,
        // Electron's V8 sandbox forbids external C++ ArrayBuffers (`TTS settlement failed`);
        // copy into a V8-owned ArrayBuffer instead.
        enableExternalBuffer: false,
        generationConfig: {
          referenceAudio: reference.wave.samples,
          referenceSampleRate: reference.wave.sampleRate,
          speed,
          numSteps,
          silenceScale: NATURAL_PAUSES,
          extra: {
            max_reference_audio_len: MAX_SYNTHESIS_REF_SECONDS,
            // The default of 500 frames is 40 s of sound. A line that misses its own end
            // would hold up the voice for about 15 s. Speech needs up to 1.5 a character.
            max_frames: Math.min(500, 40 + Math.ceil(cleaned.length * 2.5)),
          },
        },
        onProgress: (info) => {
          if (active.aborted) return 0;
          if (options.onChunk && info.samples && info.samples.length > 0) {
            try {
              const wavBase64 = encodeWavPcm16(info.samples, chunkSampleRate).toString('base64');
              const progress = Number.isFinite(info.progress)
                ? Math.max(0, Math.min(1, info.progress))
                : 0;
              options.onChunk(wavBase64, progress);
            } catch (err) {
              chunkError = err;
              return 0;
            }
          }
          return 1;
        },
      });

      // Only release the native synthesis slot once `generateAsync` truly settles,
      // even if the caller aborts early. Using `.then(fn, fn)` avoids unhandled rejections.
      nativeStarted = true;
      generatePromise.then(releaseSlot, releaseSlot);

      let generated: PocketGeneratedAudio;
      try {
        generated = await raceAbort(generatePromise, active);
      } catch (err) {
        if (isAbortError(err, active)) throw abortError(active);
        if (reference.syntheticFallback) {
          throw new Error(
            'Pocket TTS requires a reference voice WAV clip. Import a voice sample or install a preset voice first.',
          );
        }
        throw err;
      }

      active.throwIfAborted();
      if (chunkError !== undefined) throw chunkError;

      if (!generated || !(generated.samples instanceof Float32Array) || generated.samples.length === 0) {
        if (reference.syntheticFallback) {
          throw new Error(
            'Pocket TTS requires a reference voice WAV clip. Import a voice sample or install a preset voice first.',
          );
        }
        throw new Error('Pocket TTS returned empty audio.');
      }

      const outputRate =
        Number.isFinite(generated.sampleRate) && generated.sampleRate > 0
          ? generated.sampleRate
          : chunkSampleRate;
      return encodeWavPcm16(trimQuiet(generated.samples, outputRate), outputRate).toString('base64');
    } finally {
      if (!nativeStarted) {
        releaseSlot();
      }
    }
  }

  /** Aborts in-flight downloads and synthesis and releases the loaded ONNX engine. */
  close(): void {
    const reason = new DOMException('Pocket TTS was closed.', 'AbortError');
    this.session.abort(reason);
    this.prepareController?.abort(reason);
    this.session = new AbortController();
    this.tts = undefined;
    this.light.close();
    this.waveCache.clear();
    this.statusState = 'not_installed';
    this.statusProgress = 0;
    this.statusNote = '';
  }

  // --- internal helpers ------------------------------------------------------------------------

  private combineSignal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([this.session.signal, signal]) : this.session.signal;
  }

  private async installLight(id: string): Promise<void> {
    if (!this.shouldDownloadPresets) throw new Error('Voice downloads are off.');
    await this.light.install(id);
  }

  private emitProgress(fraction: number, note?: string): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
    if (clamped >= this.statusProgress || this.statusState !== 'downloading') {
      this.statusProgress = clamped;
    }
    if (note !== undefined) this.statusNote = note;
    for (const listener of this.progressListeners) {
      try {
        listener(this.statusProgress);
      } catch {
        // Keep other listeners and installation running if one callback throws.
      }
    }
  }

  private activeModelDir(): string {
    if (this.bundledDir && resolveModelFiles(this.bundledDir)) {
      return this.bundledDir;
    }
    return this.cacheDir;
  }

  private resolveInstalledModel(): { dir: string; files: ResolvedModelFiles } | null {
    if (this.bundledDir) {
      const bundledFiles = resolveModelFiles(this.bundledDir);
      if (bundledFiles) return { dir: this.bundledDir, files: bundledFiles };
    }
    const cachedFiles = resolveModelFiles(this.cacheDir);
    if (cachedFiles) return { dir: this.cacheDir, files: cachedFiles };
    return null;
  }

  private async installAndLoad(signal: AbortSignal): Promise<void> {
    this.statusState = 'downloading';
    this.statusProgress = 0;
    this.statusNote = 'Checking Pocket TTS model...';
    this.emitProgress(0, 'Checking Pocket TTS model...');

    try {
      let installed = this.resolveInstalledModel();
      if (!installed) {
        await this.downloadAndExtract(signal);
        installed = this.resolveInstalledModel();
        if (!installed) {
          throw new Error('Pocket TTS model files were not found after extraction.');
        }
      }

      signal.throwIfAborted();
      this.emitProgress(0.95, 'Loading Pocket TTS model...');

      const rawThreads = this.ports.numThreads;
      const numThreads = typeof rawThreads === 'number' && Number.isFinite(rawThreads)
        ? Math.max(1, Math.min(8, Math.round(rawThreads)))
        : optimalPocketThreads();

      const config = {
        model: {
          pocket: {
            lmFlow: installed.files.lmFlow,
            lmMain: installed.files.lmMain,
            encoder: installed.files.encoder,
            decoder: installed.files.decoder,
            textConditioner: installed.files.textConditioner,
            vocabJson: installed.files.vocabJson,
            tokenScoresJson: installed.files.tokenScoresJson,
            voiceEmbeddingCacheCapacity: 16,
          },
          numThreads,
          provider: 'cpu',
          debug: false,
        },
        maxNumSentences: 1,
        silenceScale: NATURAL_PAUSES,
      };

      const loader = this.ports.loadTts ?? loadNativePocketTts;
      const engine = await raceAbort(loader(config), signal);
      signal.throwIfAborted();

      this.tts = engine;
      this.statusState = 'ready';
      this.statusProgress = 1;
      this.statusNote = 'Pocket TTS ready.';
      this.emitProgress(1, 'Pocket TTS ready.');

      // Best-effort warm-up of the default official voice sample (~936 KB) so
      // the very first spoken reply already uses Alba's real reference voice.
      if (this.shouldDownloadPresets && !this.findPresetVoicePath(DEFAULT_POCKET_VOICE_ID)) {
        void this.ensurePresetVoice(DEFAULT_POCKET_VOICE_ID, signal).catch(() => undefined);
      }
    } catch (err) {
      if (isAbortError(err, signal)) {
        if (this.statusState === 'downloading') {
          this.statusState = 'not_installed';
          this.statusProgress = 0;
          this.statusNote = '';
        }
        throw abortError(signal);
      }
      const message = err instanceof Error ? err.message : String(err);
      this.statusState = 'failed';
      this.statusNote = message;
      throw err;
    }
  }

  private async downloadAndExtract(signal: AbortSignal): Promise<void> {
    const url = resolveDownloadUrl();
    const requestFn = this.ports.request ?? fetch;
    await mkdir(this.modelsRoot, { recursive: true, mode: 0o700 });

    const runId = randomUUID();
    const archivePart = join(this.modelsRoot, `.pocket-tts-${runId}.tar.bz2.part`);
    const unpackDir = join(this.modelsRoot, `.pocket-tts-unpack-${runId}`);
    const backupDir = join(this.modelsRoot, `.pocket-tts-old-${runId}`);
    let movedOldToBackup = false;

    try {
      signal.throwIfAborted();
      this.emitProgress(0.01, 'Downloading Pocket TTS model...');

      const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
      const response = await raceAbort(
        requestFn(url, { signal: fetchSignal, credentials: 'omit' }),
        signal,
      );
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`Could not download Pocket TTS model (HTTP ${response.status}).`);
      }

      const rawLength = response.headers.get('content-length');
      const expectedLength = rawLength ? Number(rawLength) : 0;
      if (Number.isFinite(expectedLength) && expectedLength > MAX_DOWNLOAD_BYTES) {
        await response.body.cancel().catch(() => {});
        throw new Error('Pocket TTS model download exceeds the 300 MB safety limit.');
      }

      let received = 0;
      const reader = response.body.getReader();
      try {
        const handle = await open(archivePart, 'w', 0o600);
        try {
          while (true) {
            const { done, value } = await raceAbort(reader.read(), signal);
            signal.throwIfAborted();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            received += value.byteLength;
            if (received > MAX_DOWNLOAD_BYTES) {
              throw new Error('Pocket TTS model download exceeds the 300 MB safety limit.');
            }
            await writeAll(handle, value);
            if (Number.isFinite(expectedLength) && expectedLength > 0) {
              this.emitProgress(Math.min(0.85, (received / expectedLength) * 0.85), 'Downloading Pocket TTS model...');
            } else {
              const approx = 0.8 * (1 - Math.exp(-received / (60 * 1024 * 1024)));
              this.emitProgress(Math.max(0.02, approx), 'Downloading Pocket TTS model...');
            }
          }
        } finally {
          await handle.close();
        }
      } finally {
        await reader.cancel().catch(() => {});
      }

      if (received === 0) {
        throw new Error('Pocket TTS model download was empty.');
      }

      signal.throwIfAborted();
      this.emitProgress(0.88, 'Extracting Pocket TTS model...');

      await mkdir(unpackDir, { recursive: true, mode: 0o700 });
      if (this.ports.extractTarBz2) {
        await raceAbort(this.ports.extractTarBz2(archivePart, unpackDir), signal);
      } else {
        await defaultExtractTarBz2(archivePart, unpackDir, signal);
      }
      signal.throwIfAborted();

      const extractedDir = await this.locateExtractedModelDir(unpackDir);
      if (!extractedDir) {
        throw new Error('Downloaded Pocket TTS archive is missing required model files.');
      }
      await assertNoSymlinks(extractedDir);

      // Atomic swap into `this.cacheDir` with rollback on failure.
      if (existsSync(this.cacheDir)) {
        await rename(this.cacheDir, backupDir);
        movedOldToBackup = true;
      }
      try {
        await rename(extractedDir, this.cacheDir);
      } catch (err) {
        if (movedOldToBackup && existsSync(backupDir) && !existsSync(this.cacheDir)) {
          await rename(backupDir, this.cacheDir).catch(() => {});
          movedOldToBackup = false;
        }
        throw err;
      }

      if (movedOldToBackup) {
        await rm(backupDir, { recursive: true, force: true }).catch(() => {});
        movedOldToBackup = false;
      }
      this.emitProgress(0.92, 'Pocket TTS model extracted.');
    } finally {
      await rm(archivePart, { force: true }).catch(() => {});
      await rm(unpackDir, { recursive: true, force: true }).catch(() => {});
      if (movedOldToBackup) {
        await rm(backupDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  private async locateExtractedModelDir(unpackDir: string): Promise<string | null> {
    if (resolveModelFiles(unpackDir)) return unpackDir;
    const expectedSubdir = join(unpackDir, RELEASE_NAME);
    if (resolveModelFiles(expectedSubdir)) return expectedSubdir;

    const entries = await readdir(unpackDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const candidate = join(unpackDir, entry.name);
      if (resolveModelFiles(candidate)) return candidate;
    }
    return null;
  }

  /**
   * Ensures an official Kyutai Pocket TTS preset reference `.wav` is cached on
   * local disk under `voicesDir/presets/<id>.wav`. Returns the local file path,
   * or `undefined` if unknown or unreachable while offline.
   */
  async ensurePresetVoice(presetId: string, signal?: AbortSignal): Promise<string | undefined> {
    const normalized = presetId.trim().toLowerCase();
    const id = !normalized || normalized === 'default' ? DEFAULT_POCKET_VOICE_ID : normalized;
    if (lightVoice(id)) {
      await this.installLight(id);
      await this.light.warmup(id);
      return undefined;
    }
    const spec = PRESET_VOICE_BY_ID.get(id);
    if (!spec) return undefined;

    const existing = this.findPresetVoicePath(id);
    if (existing) return existing;
    if (!this.shouldDownloadPresets || !this.presetBaseUrl) return undefined;

    const active = this.combineSignal(signal);
    active.throwIfAborted();

    let inflight = this.presetDownloads.get(id);
    if (!inflight) {
      inflight = this.downloadPresetVoice(spec, this.session.signal).finally(() => {
        if (this.presetDownloads.get(id) === inflight) {
          this.presetDownloads.delete(id);
        }
      });
      inflight.catch(() => {});
      this.presetDownloads.set(id, inflight);
    }

    return raceAbort(inflight, active);
  }

  private async downloadPresetVoice(spec: PresetVoiceSpec, signal: AbortSignal): Promise<string | undefined> {
    let parsed: URL;
    try {
      parsed = new URL(spec.sampleRelPath, this.presetBaseUrl);
    } catch {
      return undefined;
    }
    const isHttps = parsed.protocol === 'https:';
    const isLoopbackHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]');
    if (!isHttps && !isLoopbackHttp) return undefined;

    const requestFn = this.ports.request ?? fetch;
    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(PRESET_DOWNLOAD_TIMEOUT_MS)]);
    const response = await raceAbort(
      requestFn(parsed.toString(), { signal: fetchSignal, credentials: 'omit' }),
      signal,
    );
    if (!response.ok) return undefined;

    const rawLength = response.headers.get('content-length');
    const expectedLength = rawLength ? Number(rawLength) : 0;
    if (Number.isFinite(expectedLength) && expectedLength > MAX_VOICE_WAV_BYTES) {
      await response.body?.cancel().catch(() => {});
      return undefined;
    }

    const bytes = Buffer.from(await raceAbort(response.arrayBuffer(), signal));
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_VOICE_WAV_BYTES) return undefined;

    // Validate WAV header, format, sample rate, and clip duration before saving.
    parseWavMono(bytes);

    await mkdir(this.presetsVoicesDir, { recursive: true, mode: 0o700 });
    const destPath = ensureInsideDir(this.presetsVoicesDir, join(this.presetsVoicesDir, `${spec.id}.wav`));
    const tempPath = `${destPath}.tmp-${randomUUID()}`;
    try {
      await writeFile(tempPath, bytes, { mode: 0o600 });
      await chmod(tempPath, 0o600).catch(() => {});
      await rename(tempPath, destPath);
    } catch (err) {
      await unlink(tempPath).catch(() => {});
      throw err;
    }

    this.waveCache.delete(destPath);
    return destPath;
  }

  private findPresetVoicePath(presetId: string): string | undefined {
    const modelDir = this.activeModelDir();
    const candidates: string[] = [
      join(this.presetsVoicesDir, `${presetId}.wav`),
    ];

    if (this.bundledDir) {
      candidates.push(
        join(this.bundledDir, 'voices', `${presetId}.wav`),
        join(this.bundledDir, 'presets', `${presetId}.wav`),
        join(this.bundledDir, `${presetId}.wav`),
      );
    }

    candidates.push(
      join(modelDir, 'voices', `${presetId}.wav`),
      join(modelDir, 'presets', `${presetId}.wav`),
      join(modelDir, `${presetId}.wav`),
    );

    if (presetId === 'default') {
      const defaultNames = ['fantine.wav', 'alba.wav', 'bria.wav', 'en.wav'];
      for (const fileName of defaultNames) {
        candidates.push(join(this.presetsVoicesDir, fileName));
        if (this.bundledDir) candidates.push(join(this.bundledDir, fileName));
        candidates.push(join(modelDir, fileName));
      }
    }

    for (const candidate of candidates) {
      if (isRegularFileSync(candidate)) return candidate;
    }

    if (presetId === 'default') {
      return this.findBundledModelFallbackWav();
    }
    return undefined;
  }

  private findBundledModelFallbackWav(): string | undefined {
    const modelDir = this.activeModelDir();
    const searchDirs: string[] = [];
    if (this.bundledDir) {
      searchDirs.push(
        this.bundledDir,
        join(this.bundledDir, 'voices'),
        join(this.bundledDir, 'presets'),
        join(this.bundledDir, 'test_wavs'),
      );
    }
    searchDirs.push(
      modelDir,
      join(modelDir, 'voices'),
      join(modelDir, 'presets'),
      join(modelDir, 'test_wavs'),
      this.presetsVoicesDir,
    );

    for (const dir of searchDirs) {
      const found = firstWavInDirSync(dir);
      if (found) return found;
    }
    return undefined;
  }

  private async resolveReferenceWave(
    voiceId: string,
    signal: AbortSignal,
    requirePresetSample = false,
  ): Promise<{ wave: { samples: Float32Array; sampleRate: number }; syntheticFallback: boolean }> {
    const requested = voiceId.trim().toLowerCase() || DEFAULT_POCKET_VOICE_ID;
    let wavPath: string | undefined;

    // 1. Custom voice lookup (when not a built-in preset).
    if (!PRESET_VOICE_IDS.has(requested)) {
      const customPath = ensureInsideDir(this.customVoicesDir, join(this.customVoicesDir, `${requested}.wav`));
      if (isRegularFileSync(customPath)) {
        wavPath = customPath;
      }
    }

    // 2. Named official preset voice lookup (check disk first, then cache from Kyutai if missing).
    const directSpec = PRESET_VOICE_BY_ID.get(requested);
    if (!wavPath && directSpec) {
      wavPath = this.findPresetVoicePath(directSpec.id);
      if (!wavPath && this.shouldDownloadPresets) {
        try {
          wavPath = await this.ensurePresetVoice(directSpec.id, signal);
        } catch (err) {
          if (isAbortError(err, signal)) throw abortError(signal);
        }
      }
      if (!wavPath && requirePresetSample) {
        throw new Error(
          `Could not download the ${directSpec.name} voice sample. Check your internet connection or import a .wav clip.`,
        );
      }
    }

    // 3. Explicit `'default'` or legacy voice IDs (e.g. saved character voice names).
    if (!wavPath && !directSpec) {
      wavPath = this.findPresetVoicePath(requested);
      if (!wavPath && this.shouldDownloadPresets) {
        try {
          wavPath = await this.ensurePresetVoice(DEFAULT_POCKET_VOICE_ID, signal);
        } catch (err) {
          if (isAbortError(err, signal)) throw abortError(signal);
        }
      }
    }

    // 4. Offline fallback to default Kyutai sample or bundled model `.wav`.
    if (!wavPath) {
      wavPath = this.findPresetVoicePath(DEFAULT_POCKET_VOICE_ID)
        ?? this.findPresetVoicePath('default')
        ?? this.findBundledModelFallbackWav();
    }

    if (!wavPath) {
      return { wave: makeSyntheticFallbackWave(), syntheticFallback: true };
    }

    signal.throwIfAborted();
    const wave = await this.loadReferenceWaveFile(wavPath);
    return { wave, syntheticFallback: false };
  }

  private async loadReferenceWaveFile(filePath: string): Promise<{ samples: Float32Array; sampleRate: number }> {
    if (this.ports.readWave) {
      return trimReferenceWave(this.ports.readWave(filePath));
    }

    const st = await stat(filePath);
    if (!st.isFile()) {
      throw new Error('Reference voice path is not a regular file.');
    }
    if (st.size > MAX_VOICE_WAV_BYTES) {
      throw new Error('Reference voice WAV file is too large (maximum 15 MB).');
    }

    const cached = this.waveCache.get(filePath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.wave;
    }

    const bytes = await readFile(filePath);
    const wave = trimReferenceWave(parseWavMono(bytes));
    this.waveCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, wave });
    return wave;
  }

  private readCustomMetadataRecords(): CustomVoiceRecord[] {
    if (!existsSync(this.customMetaPath)) return [];
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.customMetaPath, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      const records: CustomVoiceRecord[] = [];
      for (const item of parsed as unknown[]) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const id = typeof obj.id === 'string' ? obj.id.trim() : '';
        const name = typeof obj.name === 'string' ? obj.name.trim() : '';
        const description =
          typeof obj.description === 'string' && obj.description.trim()
            ? obj.description.trim()
            : 'Custom imported voice.';
        const createdAt = typeof obj.createdAt === 'string' ? obj.createdAt : '';
        if (!id || !name || PRESET_VOICE_IDS.has(id) || !SAFE_ID_PATTERN.test(id)) continue;
        records.push({ id, name, description, createdAt });
      }
      return records;
    } catch {
      return [];
    }
  }

  private async writeCustomMetadataRecords(records: readonly CustomVoiceRecord[]): Promise<void> {
    await mkdir(this.customVoicesDir, { recursive: true, mode: 0o700 });
    const tempPath = `${this.customMetaPath}.tmp-${randomUUID()}`;
    const payload = JSON.stringify(records, null, 2) + '\n';
    try {
      await writeFile(tempPath, payload, { encoding: 'utf8', mode: 0o600 });
      await chmod(tempPath, 0o600).catch(() => {});
      await rename(tempPath, this.customMetaPath);
    } catch (err) {
      await unlink(tempPath).catch(() => {});
      throw err;
    }
  }

  private readCustomVoiceEntries(): PocketVoiceInfo[] {
    if (!existsSync(this.customVoicesDir)) return [];
    const byId = new Map<string, PocketVoiceInfo>();

    for (const record of this.readCustomMetadataRecords()) {
      const filePath = join(this.customVoicesDir, `${record.id}.wav`);
      if (!isRegularFileSync(filePath)) continue;
      byId.set(record.id, {
        id: record.id,
        name: record.name,
        kind: 'custom',
        description: record.description,
        filePath,
      });
    }

    try {
      const files = readdirSync(this.customVoicesDir).sort((a, b) => a.localeCompare(b));
      for (const file of files) {
        if (!file.toLowerCase().endsWith('.wav')) continue;
        const stem = file.slice(0, -4);
        if (!SAFE_ID_PATTERN.test(stem) || PRESET_VOICE_IDS.has(stem) || byId.has(stem)) continue;
        const filePath = join(this.customVoicesDir, file);
        if (!isRegularFileSync(filePath)) continue;
        byId.set(stem, {
          id: stem,
          name: stem,
          kind: 'custom',
          description: 'Custom imported voice.',
          filePath,
        });
      }
    } catch {
      // Ignore unreadable custom voices directory.
    }

    return [...byId.values()];
  }

  private async withVoiceStoreLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.voiceStoreTail;
    let release!: () => void;
    this.voiceStoreTail = new Promise<void>((resolveLock) => {
      release = resolveLock;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}
