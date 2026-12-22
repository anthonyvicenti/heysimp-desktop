/**
 * Unified local LLM runtime supporting BOTH:
 * - Ollama (loopback HTTP API: auto-detect, 1-click streaming pull, streaming chat + vision)
 * - Built-in `llama-server` sidecar (self-contained llama.cpp binary + GGUF downloads,
 *   ephemeral loopback port, SSE streaming, automatic idle & game-friendly VRAM sleep)
 */
import { type ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, rm, unlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';

import {
  DEFAULT_LOCAL_LLM_BACKEND,
  findModelOptionByGguf,
  type HardwareModelOption,
  type LocalLlmBackend,
  type ReleaseAssetRef,
  selectLlamaCppAsset,
  splitSpeakableSentences,
} from '../lib/hardware';
import { listOllama, validateUrl } from './customProvider';

export interface LocalLlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: string[];
}

export interface LocalLlmStatus {
  backend: LocalLlmBackend;
  state: 'idle' | 'downloading' | 'starting' | 'ready' | 'error';
  progress: number;
  note: string;
  activeModel: string;
  ollamaRunning: boolean;
  ollamaUrl: string;
  ollamaModels: string[];
  llamaServerInstalled: boolean;
  installedGgufs: string[];
  gameFriendlySleep: boolean;
}

export interface LocalLlmPorts {
  request?: typeof fetch;
  spawn?: typeof nodeSpawn;
  idleMs?: number;
  onStatus?: (status: LocalLlmStatus) => void;
  llamaReleaseApiUrl?: string;
  platform?: string;
  arch?: string;
}

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
// Use the releases list (not `/releases/latest`) because ggml-org/llama.cpp tags
// stable releases like `v1.2.0` with only `nightly-tag.txt` and publishes the
// prebuilt `bNNNN` binary releases as GitHub prereleases.
const DEFAULT_LLAMA_RELEASE_API = 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=15';
const DEFAULT_IDLE_MS = 10 * 60_000;
const GAME_FRIENDLY_IDLE_MS = 3 * 60_000;
const DEFAULT_CHAT_MAX_TOKENS = 384;
const MAX_GGUF_BYTES = 40 * 1024 ** 3; // 40 GB safety cap
const MAX_RUNTIME_ARCHIVE_BYTES = 250 * 1024 ** 2; // 250 MB safety cap
const MAX_RUNTIME_EXTRACTED_BYTES = 512 * 1024 ** 2; // 512 MB total extracted safety cap
const SAFE_GGUF_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,160}\.gguf$/;
const MMPROJ_PREFIX = /^mmproj-/i;
const SECONDARY_SHARD_RE = /-(?:0000[2-9]|000[1-9]\d|00[1-9]\d{2}|0[1-9]\d{3}|[1-9]\d{4})-of-\d{5}\.gguf$/i;
const SAFE_OLLAMA_MODEL = /^[a-z0-9][a-z0-9._/-]*(?::[a-z0-9][a-z0-9._-]*)?$/i;
const SAFE_RUNTIME_FILE = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/;

function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
}

function validateReleaseDownloadUrl(raw: string): string {
  const url = new URL(raw);
  const local = isLoopbackHost(url.hostname);
  if (local && (url.protocol === 'http:' || url.protocol === 'https:')) return url.href;
  const trustedGitHub =
    url.protocol === 'https:' &&
    ((url.hostname === 'github.com' && url.pathname.startsWith('/ggml-org/llama.cpp/releases/download/')) ||
      url.hostname.endsWith('.githubusercontent.com'));
  if (!trustedGitHub) {
    throw new Error('Blocked untrusted llama-server download URL.');
  }
  return url.href;
}

function validateReleaseApiUrl(raw: string): string {
  const url = new URL(raw);
  const local = isLoopbackHost(url.hostname);
  if (local && (url.protocol === 'http:' || url.protocol === 'https:')) return url.href;
  if (url.protocol !== 'https:' || url.hostname !== 'api.github.com') {
    throw new Error('Blocked untrusted llama.cpp release metadata URL.');
  }
  return url.href;
}

function isAllowedRuntimeFile(basename: string, platform: string): boolean {
  if (!SAFE_RUNTIME_FILE.test(basename)) return false;
  const lower = basename.toLowerCase();
  if (platform === 'win32') {
    return lower === 'llama-server.exe' || lower.endsWith('.dll');
  }
  if (platform === 'darwin') {
    return lower === 'llama-server' || lower.endsWith('.dylib') || lower.endsWith('.metal') || lower.endsWith('.metallib');
  }
  return lower === 'llama-server' || /\.so(\.[0-9]+)*$/i.test(lower);
}

function safeArchiveBasename(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0') || rawPath.startsWith('/') || rawPath.startsWith('\\')) return null;
  const segments = rawPath.replace(/\\/g, '/').split('/').filter((s) => s.length > 0 && s !== '.');
  if (!segments.length || segments.some((s) => s === '..' || s.includes(':'))) return null;
  const base = segments.at(-1) ?? '';
  return SAFE_RUNTIME_FILE.test(base) ? base : null;
}

/** Pure-Node safe ZIP extractor (stored + deflate) filtered to llama-server runtime files. */
export function extractZipRuntimeFiles(archive: Buffer, platform: string): Map<string, Buffer> {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the tail.
  const minEocd = Math.max(0, archive.length - 65_557);
  let eocd = -1;
  for (let i = archive.length - 22; i >= minEocd; i--) {
    if (archive.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('Invalid ZIP archive (missing central directory).');

  const cdEntries = archive.readUInt16LE(eocd + 10);
  const cdSize = archive.readUInt32LE(eocd + 12);
  const cdOffset = archive.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > archive.length) throw new Error('Corrupted ZIP central directory.');

  const files = new Map<string, Buffer>();
  let totalOut = 0;
  let pos = cdOffset;

  for (let i = 0; i < cdEntries; i++) {
    if (pos + 46 > archive.length || archive.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('Corrupted ZIP entry header.');
    }
    const method = archive.readUInt16LE(pos + 10);
    const compSize = archive.readUInt32LE(pos + 20);
    const uncompSize = archive.readUInt32LE(pos + 24);
    const nameLen = archive.readUInt16LE(pos + 28);
    const extraLen = archive.readUInt16LE(pos + 30);
    const commentLen = archive.readUInt16LE(pos + 32);
    const extAttr = archive.readUInt32LE(pos + 38);
    const localOffset = archive.readUInt32LE(pos + 42);
    const nameEnd = pos + 46 + nameLen;
    if (nameEnd > archive.length) throw new Error('Truncated ZIP filename.');
    const entryName = archive.subarray(pos + 46, nameEnd).toString('utf8');
    pos = nameEnd + extraLen + commentLen;

    // Skip directories and Unix symlinks.
    const unixMode = (extAttr >>> 16) & 0o170000;
    if (entryName.endsWith('/') || unixMode === 0o120000) continue;

    const base = safeArchiveBasename(entryName);
    if (!base || !isAllowedRuntimeFile(base, platform)) continue;
    if (uncompSize > MAX_RUNTIME_EXTRACTED_BYTES || totalOut + uncompSize > MAX_RUNTIME_EXTRACTED_BYTES) {
      throw new Error('llama-server archive exceeds maximum extracted size.');
    }

    if (localOffset + 30 > archive.length || archive.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('Corrupted ZIP local file header.');
    }
    const localNameLen = archive.readUInt16LE(localOffset + 26);
    const localExtraLen = archive.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > archive.length) throw new Error('Truncated ZIP entry data.');

    const rawSlice = archive.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(rawSlice);
    } else if (method === 8) {
      data = inflateRawSync(rawSlice, { maxOutputLength: MAX_RUNTIME_EXTRACTED_BYTES - totalOut });
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}).`);
    }
    totalOut += data.byteLength;
    if (totalOut > MAX_RUNTIME_EXTRACTED_BYTES) {
      throw new Error('llama-server archive exceeds maximum extracted size.');
    }
    files.set(base, data);
  }
  return files;
}

/** Pure-Node safe TAR.GZ extractor filtered to llama-server runtime files. */
export function extractTarGzRuntimeFiles(archive: Buffer, platform: string): Map<string, Buffer> {
  const tar = gunzipSync(archive, { maxOutputLength: MAX_RUNTIME_EXTRACTED_BYTES });
  const files = new Map<string, Buffer>();
  let totalOut = 0;
  let offset = 0;
  let pendingLongName = '';

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((b) => b === 0)) break;

    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = sizeText ? parseInt(sizeText, 8) : 0;
    if (!Number.isFinite(size) || size < 0 || offset + size > tar.length) {
      throw new Error('Corrupted tar archive header.');
    }
    const typeflag = String.fromCharCode(header[156] ?? 0);
    const body = tar.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;

    if (typeflag === 'L') {
      pendingLongName = body.toString('utf8').replace(/\0.*$/, '');
      continue;
    }

    const fullName = pendingLongName || (prefix ? `${prefix}/${rawName}` : rawName);
    pendingLongName = '';

    // Regular files only (skip directories, symlinks '2', hardlinks '1', PAX headers 'x'/'g').
    if (typeflag !== '0' && typeflag !== '\0') continue;

    const base = safeArchiveBasename(fullName);
    if (!base || !isAllowedRuntimeFile(base, platform)) continue;
    totalOut += body.byteLength;
    if (totalOut > MAX_RUNTIME_EXTRACTED_BYTES) {
      throw new Error('llama-server archive exceeds maximum extracted size.');
    }
    files.set(base, Buffer.from(body));
  }
  return files;
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      server.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error('Could not bind a local port for llama-server.'));
      });
    });
  });
}

function validateModelDownloadUrl(raw: string): string {
  const url = new URL(raw);
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('Model downloads must use HTTPS (or loopback HTTP for tests).');
  }
  return url.href;
}

async function hasGgufMagic(file: string): Promise<boolean> {
  try {
    const fh = await open(file, 'r');
    try {
      const head = Buffer.alloc(4);
      const { bytesRead } = await fh.read(head, 0, 4, 0);
      return bytesRead === 4 && head.toString('ascii') === 'GGUF';
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

export interface LlamaServerArgOptions {
  port: number;
  modelPath: string;
  /** Optional companion multimodal projector GGUF path (`--mmproj`) for vision models. */
  mmprojPath?: string;
  ctxSize: number;
  gpuLayers: number;
  /** Disable hidden chain-of-thought reasoning tokens (default: true for fast conversational turns). */
  disableReasoning?: boolean;
  /** Use only widely-supported legacy flags when an older llama-server binary rejects newer flags. */
  compatibleOnly?: boolean;
}

/**
 * Builds the CLI arguments for the managed local `llama-server` sidecar.
 *
 * Uses single-slot (`-np 1`) + Flash Attention (`-fa on`) + q8_0 KV cache on GPU
 * so 4–6 GB models like Gemma 4 E4B fit cleanly inside 8 GB GPUs without wasting
 * 4× KV slots, and disables hidden reasoning tokens by default so thinking models
 * (Gemma 4, Qwen3/3.5) respond immediately instead of burning hundreds of invisible tokens.
 */
export function buildLlamaServerArgs(opts: LlamaServerArgOptions): string[] {
  const ctxSize = String(Math.max(1024, Math.min(32768, Math.round(opts.ctxSize))));
  const gpuLayers = Math.max(0, Math.round(opts.gpuLayers));
  const args = [
    '--host', '127.0.0.1',
    '--port', String(opts.port),
    '--model', opts.modelPath,
    ...(opts.mmprojPath ? ['--mmproj', opts.mmprojPath] : []),
    '--ctx-size', ctxSize,
    '-ngl', String(gpuLayers),
    '-np', '1',
  ];
  if (opts.compatibleOnly) return args;
  args.push('-fa', 'on');
  if (gpuLayers > 0) {
    args.push('-ctk', 'q8_0', '-ctv', 'q8_0');
  }
  if (opts.disableReasoning !== false) {
    args.push('--reasoning', 'off', '--reasoning-budget', '0');
  }
  return args;
}

function isUnknownFlagStderr(stderr: string): boolean {
  return /(?:unknown|unrecognized|invalid)\s+(?:argument|option|flag|param)/i.test(stderr);
}

export class LocalLlm {
  private readonly llmDir: string;
  private readonly binDir: string;
  private readonly request: typeof fetch;
  private readonly spawnFn: typeof nodeSpawn;
  private readonly idleMs: number;
  private readonly onStatus?: (status: LocalLlmStatus) => void;
  private readonly releaseApiUrl: string;
  private readonly platform: string;
  private readonly arch: string;

  private backend: LocalLlmBackend = DEFAULT_LOCAL_LLM_BACKEND;
  private state: LocalLlmStatus['state'] = 'idle';
  private progress = 0;
  private note = '';
  private activeModel = '';
  private ollamaUrl = DEFAULT_OLLAMA_URL;
  private ollamaRunning = false;
  private ollamaModels: string[] = [];
  private gameFriendlySleep = true;

  private serverProcess: ChildProcess | null = null;
  private serverPort = 0;
  private serverModel = '';
  private serverMmproj = '';
  private serverReady = false;
  private startingServer: { model: string; mmproj: string; promise: Promise<number> } | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private installingServer: Promise<string> | null = null;
  private readonly mmprojDownloads = new Map<string, Promise<string>>();
  private lifetime = new AbortController();

  constructor(modelsDir: string, ports: LocalLlmPorts = {}) {
    this.llmDir = path.join(modelsDir, 'llm');
    this.binDir = path.join(this.llmDir, 'bin');
    this.request = ports.request ?? fetch;
    this.spawnFn = ports.spawn ?? nodeSpawn;
    this.idleMs = ports.idleMs ?? DEFAULT_IDLE_MS;
    this.onStatus = ports.onStatus;
    this.releaseApiUrl = ports.llamaReleaseApiUrl ?? DEFAULT_LLAMA_RELEASE_API;
    this.platform = ports.platform ?? process.platform;
    this.arch = ports.arch ?? process.arch;
  }

  private emit(): void {
    this.onStatus?.(this.status());
  }

  private setState(state: LocalLlmStatus['state'], note = '', progress = this.progress): void {
    this.state = state;
    this.note = note;
    this.progress = Math.max(0, Math.min(1, progress));
    this.emit();
  }

  setBackend(backend: LocalLlmBackend): void {
    if (this.backend !== backend) {
      this.backend = backend;
      this.emit();
    }
  }

  setGameFriendlySleep(enabled: boolean): void {
    this.gameFriendlySleep = enabled;
    if (enabled && this.serverProcess) this.touchIdle();
    this.emit();
  }

  llamaServerBinaryPath(): string {
    const name = this.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
    return path.join(this.binDir, name);
  }

  hasLlamaServer(): boolean {
    return existsSync(this.llamaServerBinaryPath());
  }

  listInstalledGgufs(): string[] {
    if (!existsSync(this.llmDir)) return [];
    try {
      return readdirSync(this.llmDir)
        .filter((f) => {
          if (!SAFE_GGUF_NAME.test(f) || MMPROJ_PREFIX.test(f) || SECONDARY_SHARD_RE.test(f)) return false;
          const opt = findModelOptionByGguf(f);
          if (opt?.extraShards?.length) {
            return opt.extraShards.every((shard) => existsSync(path.join(this.llmDir, shard.filename)));
          }
          return true;
        })
        .sort();
    } catch {
      return [];
    }
  }

  /** Returns the on-disk path of the companion vision projector (`mmproj-*.gguf`) for a GGUF model, if installed. */
  installedMmprojFor(ggufFilename: string): string | null {
    const option = findModelOptionByGguf(ggufFilename);
    const mmprojFilename = option?.mmprojFilename;
    if (!mmprojFilename || !SAFE_GGUF_NAME.test(mmprojFilename)) return null;
    const candidate = path.join(this.llmDir, mmprojFilename);
    return existsSync(candidate) ? candidate : null;
  }

  status(): LocalLlmStatus {
    return {
      backend: this.backend,
      state: this.state,
      progress: this.progress,
      note: this.note,
      activeModel: this.activeModel,
      ollamaRunning: this.ollamaRunning,
      ollamaUrl: this.ollamaUrl,
      ollamaModels: [...this.ollamaModels],
      llamaServerInstalled: this.hasLlamaServer(),
      installedGgufs: this.listInstalledGgufs(),
      gameFriendlySleep: this.gameFriendlySleep,
    };
  }

  // --- Ollama --------------------------------------------------------------------------------

  async checkOllama(url = this.ollamaUrl, signal?: AbortSignal): Promise<{ running: boolean; models: string[] }> {
    const cleanUrl = validateUrl(url, true);
    this.ollamaUrl = cleanUrl;
    try {
      const active = signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal;
      const models = await listOllama(cleanUrl, active, this.request);
      this.ollamaRunning = true;
      this.ollamaModels = models;
      if (this.backend === 'ollama' && models.length && this.state === 'idle') {
        this.activeModel = this.activeModel && models.includes(this.activeModel) ? this.activeModel : models[0]!;
        this.state = 'ready';
      }
      this.emit();
      return { running: true, models };
    } catch {
      this.ollamaRunning = false;
      this.ollamaModels = [];
      this.emit();
      return { running: false, models: [] };
    }
  }

  async pullOllamaModel(
    model: string,
    url = this.ollamaUrl,
    progress?: (fraction: number, note: string) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const cleanModel = model.trim();
    if (!SAFE_OLLAMA_MODEL.test(cleanModel)) throw new Error('Choose a valid Ollama model tag.');
    const cleanUrl = validateUrl(url, true);
    this.ollamaUrl = cleanUrl;
    const active = signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal;
    this.setState('downloading', `Downloading ${cleanModel} in Ollama…`, 0);
    progress?.(0, `Downloading ${cleanModel}…`);

    try {
      const response = await this.request(`${cleanUrl}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: cleanModel, stream: true }),
        signal: active,
        credentials: 'omit',
        redirect: 'error',
      });
      if (!response.ok || !response.body) {
        throw new Error('Could not start Ollama download. Make sure Ollama is running.');
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          active.throwIfAborted();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            let chunk: Record<string, unknown>;
            try { chunk = JSON.parse(trimmed) as Record<string, unknown>; } catch { continue; }
            if (typeof chunk.error === 'string' && chunk.error) throw new Error(chunk.error);
            const label = typeof chunk.status === 'string' ? chunk.status : 'Downloading…';
            const total = typeof chunk.total === 'number' && chunk.total > 0 ? chunk.total : 0;
            const completed = typeof chunk.completed === 'number' && chunk.completed >= 0 ? chunk.completed : 0;
            const frac = total > 0 ? Math.min(0.99, completed / total) : this.progress;
            this.setState('downloading', `${cleanModel}: ${label}`, frac);
            progress?.(frac, label);
          }
        }
      } finally {
        reader.releaseLock();
      }
      this.activeModel = cleanModel;
      await this.checkOllama(cleanUrl, active);
      this.setState('ready', `${cleanModel} ready.`, 1);
      progress?.(1, `${cleanModel} ready.`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Ollama model download failed.';
      this.setState('error', msg, 0);
      throw error;
    }
  }

  async chatStreamOllama(
    url: string,
    model: string,
    messages: readonly LocalLlmMessage[],
    options: {
      signal?: AbortSignal;
      onDelta?: (chunk: string) => void;
      onSentence?: (sentence: string) => void;
      thinking?: boolean;
      maxTokens?: number;
    } = {},
  ): Promise<string> {
    const cleanUrl = validateUrl(url, true);
    const cleanModel = model.trim();
    if (!SAFE_OLLAMA_MODEL.test(cleanModel)) throw new Error('Choose a valid local Ollama model.');
    const active = options.signal ? AbortSignal.any([this.lifetime.signal, options.signal]) : this.lifetime.signal;
    const maxTokens = options.maxTokens ?? DEFAULT_CHAT_MAX_TOKENS;
    const body: Record<string, unknown> = {
      model: cleanModel,
      messages,
      stream: true,
      ...(options.thinking !== true ? { think: false } : {}),
      ...(Number.isFinite(maxTokens) && maxTokens > 0 ? { options: { num_predict: Math.round(maxTokens) } } : {}),
    };
    const response = await this.request(`${cleanUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: active,
      credentials: 'omit',
      redirect: 'error',
    });
    if (!response.ok || !response.body) {
      throw new Error('Ollama did not reply. Check that it is running with your selected model.');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let lineBuf = '';
    let sentenceBuf = '';
    let full = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        active.throwIfAborted();
        if (done) break;
        lineBuf += decoder.decode(value, { stream: true });
        const lines = lineBuf.split('\n');
        lineBuf = lines.pop() ?? '';
        for (const raw of lines) {
          const trimmed = raw.trim();
          if (!trimmed) continue;
          let obj: Record<string, unknown>;
          try { obj = JSON.parse(trimmed) as Record<string, unknown>; } catch { continue; }
          if (typeof obj.error === 'string' && obj.error) throw new Error(obj.error);
          const msg = obj.message && typeof obj.message === 'object' ? (obj.message as Record<string, unknown>) : null;
          const delta = typeof msg?.content === 'string' ? msg.content : '';
          if (delta) {
            full += delta;
            options.onDelta?.(delta);
            if (options.onSentence) {
              sentenceBuf += delta;
              const split = splitSpeakableSentences(sentenceBuf, false);
              sentenceBuf = split.remainder;
              for (const s of split.sentences) options.onSentence(s);
            }
          }
        }
      }
      if (options.onSentence && sentenceBuf.trim()) {
        const flushed = splitSpeakableSentences(sentenceBuf, true);
        for (const s of flushed.sentences) options.onSentence(s);
      }
    } finally {
      reader.releaseLock();
    }
    const out = full.trim();
    if (!out) throw new Error('The local model returned an empty reply.');
    return out;
  }

  // --- Built-in llama-server sidecar ---------------------------------------------------------

  /**
   * Automatically downloads and extracts the official `ggml-org/llama.cpp`
   * prebuilt `llama-server` binary + runtime libraries matching this PC's OS,
   * CPU arch, and GPU into `models/llm/bin/`. Safe no-op if already installed.
   */
  async ensureLlamaServer(
    opts: { preferGpu?: boolean; progress?: (fraction: number, note: string) => void; signal?: AbortSignal } = {},
  ): Promise<string> {
    const existing = this.llamaServerBinaryPath();
    if (existsSync(existing)) return existing;
    if (this.installingServer) return this.installingServer;

    const run = this.installLlamaServer(opts).finally(() => {
      if (this.installingServer === run) this.installingServer = null;
    });
    this.installingServer = run;
    return run;
  }

  private async installLlamaServer(
    opts: { preferGpu?: boolean; progress?: (fraction: number, note: string) => void; signal?: AbortSignal },
  ): Promise<string> {
    const active = opts.signal ? AbortSignal.any([this.lifetime.signal, opts.signal]) : this.lifetime.signal;
    const apiUrl = validateReleaseApiUrl(this.releaseApiUrl);
    this.setState('downloading', 'Finding local AI engine for your PC…', 0.02);
    opts.progress?.(0.02, 'Finding local AI engine for your PC…');

    try {
      const metaRes = await this.request(apiUrl, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'HeySimp-Desktop' },
        signal: active,
        credentials: 'omit',
      });
      if (!metaRes.ok) {
        const hint = metaRes.status === 403 || metaRes.status === 429
          ? ' (GitHub rate limit — wait a few minutes and retry)'
          : '';
        throw new Error(`Could not look up local AI engine release (HTTP ${metaRes.status})${hint}.`);
      }
      const payload = (await metaRes.json()) as unknown;
      const releases = Array.isArray(payload) ? payload : [payload];
      let chosen: ReleaseAssetRef | null = null;
      for (const entry of releases) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as { draft?: unknown; assets?: unknown };
        if (rec.draft === true) continue;
        const rawAssets = Array.isArray(rec.assets) ? rec.assets : [];
        const assets: ReleaseAssetRef[] = rawAssets
          .filter((a): a is ReleaseAssetRef => (
            Boolean(a) &&
            typeof a === 'object' &&
            typeof (a as ReleaseAssetRef).name === 'string' &&
            typeof (a as ReleaseAssetRef).browser_download_url === 'string'
          ))
          .map((a) => ({ name: a.name, browser_download_url: a.browser_download_url }));
        chosen = selectLlamaCppAsset(assets, {
          platform: this.platform,
          arch: this.arch,
          preferGpu: opts.preferGpu !== false,
        });
        if (chosen) break;
      }
      if (!chosen) {
        throw new Error(`No prebuilt llama-server release found for ${this.platform}/${this.arch}.`);
      }

      const downloadUrl = validateReleaseDownloadUrl(chosen.browser_download_url);
      this.setState('downloading', `Downloading local AI engine (${chosen.name})…`, 0.05);
      opts.progress?.(0.05, 'Downloading local AI engine…');

      const res = await this.request(downloadUrl, {
        headers: { 'User-Agent': 'HeySimp-Desktop' },
        signal: active,
        credentials: 'omit',
      });
      if (res.url) validateReleaseDownloadUrl(res.url);
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error(`Could not download local AI engine (HTTP ${res.status}).`);
      }

      const contentLength = Number(res.headers.get('content-length') ?? 0);
      if (contentLength > MAX_RUNTIME_ARCHIVE_BYTES) {
        await res.body.cancel().catch(() => undefined);
        throw new Error('Local AI engine archive exceeds maximum allowed size.');
      }

      const chunks: Buffer[] = [];
      let received = 0;
      let lastPct = -1;
      const reader = res.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          active.throwIfAborted();
          if (done) break;
          received += value.byteLength;
          if (received > MAX_RUNTIME_ARCHIVE_BYTES) {
            throw new Error('Local AI engine download exceeded size limit.');
          }
          chunks.push(Buffer.from(value));
          const frac = contentLength > 0 ? 0.05 + 0.85 * Math.min(1, received / contentLength) : 0.45;
          const pct = Math.round(frac * 100);
          if (pct !== lastPct) {
            lastPct = pct;
            this.setState('downloading', `Downloading local AI engine (${pct}%)…`, frac);
            opts.progress?.(frac, 'Downloading local AI engine…');
          }
        }
      } finally {
        reader.releaseLock();
      }

      this.setState('downloading', 'Extracting local AI engine…', 0.92);
      opts.progress?.(0.92, 'Extracting local AI engine…');

      const archive = Buffer.concat(chunks, received);
      const isTarGz = chosen.name.toLowerCase().endsWith('.tar.gz');
      const extracted = isTarGz
        ? extractTarGzRuntimeFiles(archive, this.platform)
        : extractZipRuntimeFiles(archive, this.platform);

      const expectedBin = this.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
      if (!extracted.has(expectedBin)) {
        throw new Error(`Downloaded archive did not contain ${expectedBin}.`);
      }

      await mkdir(this.llmDir, { recursive: true, mode: 0o700 });
      const staging = path.join(this.llmDir, `bin.tmp-${randomUUID()}`);
      await mkdir(staging, { recursive: true, mode: 0o700 });
      try {
        for (const [name, data] of extracted) {
          const outFile = path.join(staging, name);
          await writeFile(outFile, data, { mode: name === expectedBin && this.platform !== 'win32' ? 0o755 : 0o600 });
          if (this.platform !== 'win32' && name === expectedBin) {
            await chmod(outFile, 0o755).catch(() => undefined);
          }
        }
        // Swap staging directory into place atomically.
        this.sleepNow();
        await rm(this.binDir, { recursive: true, force: true });
        await rename(staging, this.binDir);
      } catch (err) {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        throw err;
      }

      const binPath = this.llamaServerBinaryPath();
      this.setState('ready', 'Local AI engine installed.', 1);
      opts.progress?.(1, 'Local AI engine installed.');
      return binPath;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Local AI engine download failed.';
      this.setState('error', msg, 0);
      throw error;
    }
  }

  private async downloadGgufFile(
    filename: string,
    rawUrl: string,
    label: string,
    progress?: (fraction: number, note: string) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    if (!SAFE_GGUF_NAME.test(filename)) {
      throw new Error('Invalid GGUF filename.');
    }
    const downloadUrl = validateModelDownloadUrl(rawUrl);
    await mkdir(this.llmDir, { recursive: true, mode: 0o700 });
    const dest = path.join(this.llmDir, filename);
    if (existsSync(dest) && await hasGgufMagic(dest)) {
      progress?.(1, `${label} ready.`);
      return dest;
    }

    const temp = `${dest}.part`;
    const active = signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal;
    let received = 0;
    try {
      const prior = await lstat(temp);
      if (prior.isFile() && prior.nlink === 1 && prior.size < MAX_GGUF_BYTES) received = prior.size;
      else await unlink(temp);
    } catch {
      received = 0;
    }

    progress?.(0, `Downloading ${label}…`);

    const headers: Record<string, string> = {};
    if (received > 0) headers.Range = `bytes=${received}-`;
    const response = await this.request(downloadUrl, { headers, signal: active, credentials: 'omit' });
    if (response.status === 200) received = 0;
    if (!response.body || (response.status !== 200 && response.status !== 206)) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Could not download ${label} (HTTP ${response.status}).`);
    }
    const contentLength = Number(response.headers.get('content-length') ?? 0);
    const total = response.status === 206 && contentLength > 0 ? received + contentLength : contentLength;
    if (total > MAX_GGUF_BYTES) {
      await response.body.cancel().catch(() => undefined);
      throw new Error('Model file exceeds the maximum allowed size.');
    }

    const reader = response.body.getReader();
    const fh = await open(temp, received > 0 ? 'a' : 'w', 0o600);
    let lastPct = -1;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        active.throwIfAborted();
        if (done) break;
        if (received + value.byteLength > MAX_GGUF_BYTES) throw new Error('Model download exceeded size cap.');
        await fh.writeFile(value);
        received += value.byteLength;
        const frac = total > 0 ? Math.min(0.99, received / total) : 0.5;
        const pct = Math.round(frac * 100);
        if (pct !== lastPct) {
          lastPct = pct;
          progress?.(frac, `Downloading ${label} (${pct}%)…`);
        }
      }
    } finally {
      await fh.close();
      reader.releaseLock();
    }

    if (!await hasGgufMagic(temp)) {
      await unlink(temp).catch(() => undefined);
      throw new Error('Downloaded file is not a valid GGUF model.');
    }
    await rename(temp, dest);
    progress?.(1, `${label} downloaded.`);
    return dest;
  }

  /**
   * Downloads the companion multimodal projector (`mmproj-*.gguf`) required by
   * `llama-server` to read images with vision models such as Gemma 4 / Qwen3.5.
   */
  async downloadMmproj(
    option: HardwareModelOption,
    progress?: (fraction: number, note: string) => void,
    signal?: AbortSignal,
  ): Promise<string | null> {
    if (!option.mmprojFilename || !option.mmprojUrl) return null;
    const filename = option.mmprojFilename;
    const url = option.mmprojUrl;
    const existing = this.mmprojDownloads.get(filename);
    if (existing) {
      if (!signal) return existing;
      if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      return new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', onAbort, { once: true });
        existing.then(
          (dest) => {
            signal.removeEventListener('abort', onAbort);
            resolve(dest);
          },
          (err) => {
            signal.removeEventListener('abort', onAbort);
            reject(err);
          },
        );
      });
    }

    const label = `${option.name} vision`;
    const run = this.downloadGgufFile(
      filename,
      url,
      label,
      (frac, note) => {
        this.setState('downloading', note, frac);
        progress?.(frac, note);
      },
      signal,
    ).finally(() => {
      if (this.mmprojDownloads.get(filename) === run) {
        this.mmprojDownloads.delete(filename);
      }
    });
    this.mmprojDownloads.set(filename, run);
    try {
      const dest = await run;
      this.setState('ready', `${option.name} vision ready.`, 1);
      return dest;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Vision add-on download failed.';
      this.setState('error', msg, 0);
      throw error;
    }
  }

  async downloadGguf(
    option: HardwareModelOption,
    progress?: (fraction: number, note: string) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    const shards = [
      { filename: option.ggufFilename, url: option.ggufUrl },
      ...(option.extraShards ?? []),
    ];
    const hasMmproj = Boolean(option.mmprojFilename && option.mmprojUrl);
    const mainWeight = hasMmproj ? 0.88 : 1;
    const shardWeight = mainWeight / shards.length;
    try {
      let primaryDest = '';
      for (let i = 0; i < shards.length; i++) {
        const shard = shards[i]!;
        const shardLabel = shards.length > 1 ? `${option.name} (part ${i + 1}/${shards.length})` : option.name;
        const baseOffset = i * shardWeight;
        const saved = await this.downloadGgufFile(
          shard.filename,
          shard.url,
          shardLabel,
          (frac, note) => {
            const scaled = baseOffset + frac * shardWeight;
            this.setState('downloading', note, scaled);
            progress?.(scaled, note);
          },
          signal,
        );
        if (i === 0) primaryDest = saved;
      }
      if (hasMmproj) {
        try {
          await this.downloadMmproj(
            option,
            (frac, note) => {
              const scaled = mainWeight + frac * (1 - mainWeight);
              this.setState('downloading', note, scaled);
              progress?.(scaled, note);
            },
            signal,
          );
        } catch (err) {
          if (signal?.aborted) throw err;
          // Keep main model usable for chat even if the optional vision projector fails now;
          // Look at Screen retries downloading `mmproj` on demand.
        }
      }
      this.activeModel = option.ggufFilename;
      this.setState('ready', `${option.name} ready.`, 1);
      progress?.(1, `${option.name} ready.`);
      return primaryDest;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Model download failed.';
      this.setState('error', msg, 0);
      throw error;
    }
  }

  private touchIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (!this.serverProcess) return;
    const delay = this.gameFriendlySleep ? Math.min(this.idleMs, GAME_FRIENDLY_IDLE_MS) : this.idleMs;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.sleepNow();
    }, delay);
    this.idleTimer.unref?.();
  }

  async startLlamaServer(
    ggufFilename: string,
    opts: { ctxSize?: number; gpuLayers?: number; disableReasoning?: boolean; mmprojFilename?: string; signal?: AbortSignal } = {},
  ): Promise<number> {
    if (!SAFE_GGUF_NAME.test(ggufFilename)) throw new Error('Invalid GGUF model name.');
    const modelPath = path.join(this.llmDir, ggufFilename);
    if (!existsSync(modelPath)) throw new Error('Download this model before starting the local engine.');
    const binary = this.llamaServerBinaryPath();
    if (!existsSync(binary)) {
      throw new Error('Built-in local AI engine is not installed yet. Click Set up & Download in Settings → AI Engine.');
    }

    let mmprojPath = '';
    if (opts.mmprojFilename) {
      if (!SAFE_GGUF_NAME.test(opts.mmprojFilename)) throw new Error('Invalid mmproj GGUF filename.');
      const explicit = path.join(this.llmDir, opts.mmprojFilename);
      if (existsSync(explicit)) mmprojPath = explicit;
    } else {
      mmprojPath = this.installedMmprojFor(ggufFilename) ?? '';
    }

    if (
      this.serverReady &&
      this.serverProcess &&
      this.serverPort > 0 &&
      this.serverModel === ggufFilename &&
      this.serverMmproj === mmprojPath
    ) {
      this.touchIdle();
      return this.serverPort;
    }
    // Deduplicate concurrent startup calls (e.g. background pre-warm + user pressing Enter).
    if (this.startingServer && this.startingServer.model === ggufFilename && this.startingServer.mmproj === mmprojPath) {
      const pending = this.startingServer.promise;
      if (!opts.signal) return pending;
      if (opts.signal.aborted) throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
      return new Promise<number>((resolve, reject) => {
        const onAbort = () => reject(opts.signal!.reason ?? new DOMException('Aborted', 'AbortError'));
        opts.signal!.addEventListener('abort', onAbort, { once: true });
        pending.then(
          (port) => {
            opts.signal!.removeEventListener('abort', onAbort);
            resolve(port);
          },
          (err) => {
            opts.signal!.removeEventListener('abort', onAbort);
            reject(err);
          },
        );
      });
    }
    this.sleepNow();

    const run = this.bootLlamaServer(binary, ggufFilename, modelPath, mmprojPath, opts).finally(() => {
      if (this.startingServer?.promise === run) this.startingServer = null;
    });
    this.startingServer = { model: ggufFilename, mmproj: mmprojPath, promise: run };
    return run;
  }

  private async bootLlamaServer(
    binary: string,
    ggufFilename: string,
    modelPath: string,
    mmprojPath: string,
    opts: { ctxSize?: number; gpuLayers?: number; disableReasoning?: boolean; signal?: AbortSignal },
  ): Promise<number> {
    const ctxSize = opts.ctxSize ?? 8192;
    const gpuLayers = opts.gpuLayers ?? 99;
    try {
      return await this.spawnAndWaitLlamaServer(binary, ggufFilename, modelPath, mmprojPath, {
        ctxSize,
        gpuLayers,
        disableReasoning: opts.disableReasoning,
        compatibleOnly: false,
        signal: opts.signal,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (opts.signal?.aborted || !isUnknownFlagStderr(msg)) throw err;
      // Older llama-server binary rejected newer optimization flags — retry with minimal flags.
      return this.spawnAndWaitLlamaServer(binary, ggufFilename, modelPath, mmprojPath, {
        ctxSize,
        gpuLayers,
        compatibleOnly: true,
        signal: opts.signal,
      });
    }
  }

  private async spawnAndWaitLlamaServer(
    binary: string,
    ggufFilename: string,
    modelPath: string,
    mmprojPath: string,
    opts: { ctxSize: number; gpuLayers: number; disableReasoning?: boolean; compatibleOnly: boolean; signal?: AbortSignal },
  ): Promise<number> {
    const active = opts.signal ? AbortSignal.any([this.lifetime.signal, opts.signal]) : this.lifetime.signal;
    const port = await pickFreePort();
    mkdirSync(this.llmDir, { recursive: true, mode: 0o700 });
    const args = buildLlamaServerArgs({
      port,
      modelPath,
      ...(mmprojPath ? { mmprojPath } : {}),
      ctxSize: opts.ctxSize,
      gpuLayers: opts.gpuLayers,
      disableReasoning: opts.disableReasoning,
      compatibleOnly: opts.compatibleOnly,
    });

    this.setState('starting', `Starting ${ggufFilename}…`, 0.5);
    const child = this.spawnFn(
      binary,
      args,
      { cwd: this.binDir, shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    this.serverProcess = child;
    this.serverPort = port;
    this.serverModel = ggufFilename;
    this.serverMmproj = mmprojPath;
    this.serverReady = false;
    this.activeModel = ggufFilename;

    // Drain stderr continuously so the child never deadlocks on a full OS pipe buffer.
    let stderrTail = '';
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderrTail = (stderrTail + String(chunk)).slice(-1500);
    });

    child.once('exit', () => {
      if (this.serverProcess === child) {
        this.serverProcess = null;
        this.serverPort = 0;
        this.serverModel = '';
        this.serverMmproj = '';
        this.serverReady = false;
        if (this.idleTimer) {
          clearTimeout(this.idleTimer);
          this.idleTimer = null;
        }
      }
    });

    // Wait for /health to report 200 OK (up to 90s for slower drives / larger models).
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      active.throwIfAborted();
      if (this.serverProcess !== child) {
        const lastLine = stderrTail.trim().split(/\r?\n/).at(-1)?.trim();
        throw new Error(lastLine ? `llama-server exited before becoming ready (${lastLine}).` : 'llama-server exited before becoming ready.');
      }
      try {
        const res = await this.request(`http://127.0.0.1:${port}/health`, { signal: active, credentials: 'omit' });
        if (res.ok) {
          this.serverReady = true;
          this.setState('ready', `${ggufFilename} ready.`, 1);
          this.touchIdle();
          return port;
        }
      } catch {
        // Still booting.
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    this.sleepNow();
    this.setState('error', 'llama-server timed out while loading the model.', 0);
    throw new Error('llama-server timed out while loading the model.');
  }

  async chatStreamLlamaServer(
    messages: readonly LocalLlmMessage[],
    options: {
      signal?: AbortSignal;
      onDelta?: (chunk: string) => void;
      onSentence?: (sentence: string) => void;
      thinking?: boolean;
      maxTokens?: number;
    } = {},
  ): Promise<string> {
    if (!this.serverPort || !this.serverReady) throw new Error('Local llama-server is not running.');
    this.touchIdle();
    const active = options.signal ? AbortSignal.any([this.lifetime.signal, options.signal]) : this.lifetime.signal;
    const payloadMessages = messages.map((m) => (
      m.images?.length
        ? {
            role: m.role,
            content: [
              { type: 'text', text: m.content },
              ...m.images.map((b64) => ({
                type: 'image_url',
                image_url: { url: `data:image/jpeg;base64,${b64}` },
              })),
            ],
          }
        : { role: m.role, content: m.content }
    ));
    const maxTokens = options.maxTokens ?? DEFAULT_CHAT_MAX_TOKENS;
    const body: Record<string, unknown> = {
      model: this.serverModel || 'local',
      messages: payloadMessages,
      stream: true,
      ...(Number.isFinite(maxTokens) && maxTokens > 0 ? { max_tokens: Math.round(maxTokens) } : {}),
      ...(options.thinking !== true
        ? {
            reasoning_budget: 0,
            chat_template_kwargs: { enable_thinking: false },
          }
        : {}),
    };
    const response = await this.request(`http://127.0.0.1:${this.serverPort}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: active,
      credentials: 'omit',
      redirect: 'error',
    });
    if (!response.ok || !response.body) {
      const detail = (await response.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200);
      throw new Error(
        detail
          ? `Local llama-server refused the chat request (HTTP ${response.status}: ${detail}).`
          : `Local llama-server refused the chat request (HTTP ${response.status}).`,
      );
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';
    let sentenceBuf = '';
    let full = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        active.throwIfAborted();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        const lines = sseBuf.split('\n');
        sseBuf = lines.pop() ?? '';
        for (const raw of lines) {
          const line = raw.trim();
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let obj: Record<string, unknown>;
          try { obj = JSON.parse(data) as Record<string, unknown>; } catch { continue; }
          const choices = Array.isArray(obj.choices) ? obj.choices : [];
          const first = choices[0] && typeof choices[0] === 'object' ? (choices[0] as Record<string, unknown>) : null;
          const deltaObj = first?.delta && typeof first.delta === 'object' ? (first.delta as Record<string, unknown>) : null;
          const delta = typeof deltaObj?.content === 'string' ? deltaObj.content : '';
          if (delta) {
            full += delta;
            options.onDelta?.(delta);
            if (options.onSentence) {
              sentenceBuf += delta;
              const split = splitSpeakableSentences(sentenceBuf, false);
              sentenceBuf = split.remainder;
              for (const s of split.sentences) options.onSentence(s);
            }
          }
        }
      }
      if (options.onSentence && sentenceBuf.trim()) {
        const flushed = splitSpeakableSentences(sentenceBuf, true);
        for (const s of flushed.sentences) options.onSentence(s);
      }
    } finally {
      reader.releaseLock();
      this.touchIdle();
    }
    const out = full.trim();
    if (!out) throw new Error('The local model returned an empty reply.');
    return out;
  }

  /**
   * One word nobody sees, right after a download. The graphics driver prepares
   * itself the first time it runs a model, which took up to 10 s in front of
   * the first real reply. Later loads reuse that work.
   */
  async practice(model: string, opts: { ctxSize: number; gpuLayers: number; signal?: AbortSignal }): Promise<void> {
    try {
      await this.startLlamaServer(model, opts);
      await this.chatStreamLlamaServer([{ role: 'user', content: 'Say hi.' }], { signal: opts.signal, maxTokens: 4 });
    } catch {
      // The model still works; its first reply is only slower.
    }
  }

  /** Unloads the sidecar cleanly to free GPU VRAM (e.g. idle or when gaming). */
  sleepNow(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const child = this.serverProcess;
    this.serverProcess = null;
    this.serverPort = 0;
    this.serverModel = '';
    this.serverMmproj = '';
    this.serverReady = false;
    this.startingServer = null;
    if (!child) return;
    try {
      if (process.platform === 'win32' && child.pid) {
        this.spawnFn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).unref?.();
      }
      child.kill('SIGTERM');
    } catch {
      // Already exited.
    }
  }

  close(): void {
    this.lifetime.abort();
    this.sleepNow();
  }
}
