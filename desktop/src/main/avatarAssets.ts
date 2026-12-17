/**
 * The stage can only read its own origin. Give it a fresh local folder for
 * one selection, and resolve that folder with the signed-in Worker or local
 * files on disk. Public builder bundles, private single-file packages, and
 * Local Mode disk packages/folders have separate paths. No sign-in or request
 * headers supplied by the page go to the network.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';

import { AVATAR_LIMITS, isUploadSlug, type AvatarEntry } from '../../../engine/core/contract/avatars.ts';
import { PRO2D_TIMEOUT_MS, withTimeout } from '../../../engine/lib/pro2dTimeout.ts';
import { STAGE_ORIGIN } from '../lib/appPages';

const DEFAULT_AVATAR = 'ayaka';
const AVATAR_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const DEFAULT_WORKER_URL = 'https://heysimp-worker.anthony-6be.workers.dev';

function workerUrl(): string {
  return ((process.env.HEYSIMP_WORKER_URL ?? '').trim() || DEFAULT_WORKER_URL).replace(/\/+$/, '');
}

interface Pro2dSender {
  pro2d: (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, signal?: AbortSignal) => Promise<unknown>;
}

interface Selection {
  local: string;
  worker: Pro2dSender;
  slug: string;
  stop: AbortController;
  folder: string | null;
}

interface PrivateAsset {
  local: string;
  model: AvatarEntry;
  access: (model: AvatarEntry, signal: AbortSignal) => Promise<{ url: string; grant: string }>;
  stop: AbortController;
}

interface LocalPackageAsset {
  local: string;
  filePath: string;
  stop: AbortController;
}

interface LocalFolderAsset {
  local: string;
  dirPath: string;
  stop: AbortController;
}

const missing = () => new Response('Not found', { status: 404 });

function parsePro2dBundle(raw: unknown): { slug: string; assetHash: string; modelPath: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const slug = typeof rec.slug === 'string' ? rec.slug : '';
  const assetHash = typeof rec.asset_hash === 'string' ? rec.asset_hash : '';
  const modelPath = typeof rec.model_path === 'string' ? rec.model_path : '';
  if (!slug || !assetHash || !modelPath) return null;
  return { slug, assetHash, modelPath };
}

/** Only the version the Worker says this person may use, on this Worker. */
async function bundleFolder({ worker, slug, stop }: Selection): Promise<string | null> {
  if (!AVATAR_PATTERN.test(slug)) return null;
  const raw = await withTimeout(
    (signal) => worker.pro2d('GET', `/v1/pro2d/avatars/${encodeURIComponent(slug)}/versions`, undefined, signal),
    PRO2D_TIMEOUT_MS,
    stop.signal,
  );
  const bundle = parsePro2dBundle(raw);
  if (bundle?.slug !== slug || !AVATAR_PATTERN.test(bundle.assetHash)) return null;
  const folder = '/v1/pro2d/bundles/' + slug + '/' + bundle.assetHash + '/';
  return bundle.modelPath === folder + 'model.json' ? workerUrl() + folder : null;
}

async function packageBytes(response: Response, expected: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!response.ok || !response.body || expected <= 0 || expected > AVATAR_LIMITS.bytes) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(expected);
  let received = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return received === expected ? bytes : null;
      const value = chunk.value as Uint8Array;
      if (value.length + received > expected) return null;
      bytes.set(value, received);
      received += value.length;
    }
  } finally {
    await reader.cancel();
  }
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function readLocalBoundedFile(filePath: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer> | null> {
  if (signal.aborted) return null;
  const linkInfo = await lstat(filePath);
  if (!linkInfo.isFile() || linkInfo.size < 1 || linkInfo.size > AVATAR_LIMITS.bytes) return null;
  const handle = await open(filePath, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size < 1 || info.size > AVATAR_LIMITS.bytes) return null;
    const raw = await handle.readFile({ signal });
    if (signal.aborted || raw.byteLength < 1 || raw.byteLength > AVATAR_LIMITS.bytes || raw.byteLength !== info.size) {
      return null;
    }
    return new Uint8Array(raw);
  } finally {
    await handle.close();
  }
}

export interface AvatarAssetsOptions {
  /** Whether `app://stage/index.html` embeds `<script id="builtin-character">` for `ayaka`. Defaults to `true`. */
  builtInAvailable?: boolean;
  /** Optional main-process logger for diagnosing bundle/file failures (never logs tokens). */
  log?: (text: string) => void;
}

const starterHashCache = new Map<string, { mtimeMs: number; size: number; assetHash: string | null }>();

/** Reads and caches the `assetHash` of an extracted local starter folder (`<dir>/model.json`). */
export function starterFolderRevision(dirPath: string): string | null {
  try {
    const manifestPath = path.join(dirPath, 'model.json');
    const info = statSync(manifestPath);
    if (!info.isFile()) return null;
    const cached = starterHashCache.get(dirPath);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      return cached.assetHash;
    }
    const raw = readFileSync(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as { assetHash?: unknown } | null;
    const assetHash = typeof parsed?.assetHash === 'string' && parsed.assetHash.trim() ? parsed.assetHash.trim() : null;
    starterHashCache.set(dirPath, { mtimeMs: info.mtimeMs, size: info.size, assetHash });
    return assetHash;
  } catch {
    return null;
  }
}

/** True when a cached starter folder can satisfy `expectedRevision` (missing/`bundled` or exact `assetHash` match). */
export function starterFolderMatchesRevision(dirPath: string, expectedRevision?: string): boolean {
  if (!expectedRevision || expectedRevision === 'bundled') return true;
  const cachedHash = starterFolderRevision(dirPath);
  return cachedHash !== null && cachedHash === expectedRevision;
}

export class AvatarAssets {
  private upload: PrivateAsset | null = null;
  private active: Selection | null = null;
  private localPackage: LocalPackageAsset | null = null;
  private localFolder: LocalFolderAsset | null = null;
  private readonly builtInAvailable: boolean;
  private readonly log?: (text: string) => void;

  constructor(
    private readonly fetchFile: (url: string, init: RequestInit) => Promise<Response> = fetch,
    options: AvatarAssetsOptions = {},
  ) {
    this.builtInAvailable = options.builtInAvailable ?? true;
    this.log = options.log;
  }

  /** Null asks the stage for its built-in drawing (when embedded). Every other choice gets its own address. */
  select(worker: Pro2dSender, slug: string, entry?: AvatarEntry): string | null {
    this.clear();
    if (slug === DEFAULT_AVATAR && this.builtInAvailable) return null;
    // An unavailable private model must never be looked up as a public builder bundle.
    // Older public models may predate the reserved upload prefix. Only
    // an explicit builder entry in the catalog identifies those.
    const historical = entry?.slug === slug && entry.format === 'pro2d' &&
      (entry.source === 'starter' || entry.source === 'generated');
    if (isUploadSlug(slug) && !historical) return STAGE_ORIGIN + '/avatar/' + randomUUID() + '/missing';
    const local = STAGE_ORIGIN + '/avatar/' + randomUUID() + '/';
    this.active = { local, worker, slug, stop: new AbortController(), folder: null };
    return local + 'model.json';
  }

  /** Serve a public starter bundle via unauthenticated GETs (null for built-in Ayaka when embedded). */
  selectPublicStarter(slug: string): string | null {
    this.clear();
    if (slug === DEFAULT_AVATAR && this.builtInAvailable) return null;
    if (!AVATAR_PATTERN.test(slug) || isUploadSlug(slug)) {
      return STAGE_ORIGIN + '/avatar/' + randomUUID() + '/missing';
    }
    const local = STAGE_ORIGIN + '/avatar/' + randomUUID() + '/';
    const worker: Pro2dSender = {
      pro2d: async (method, requestPath, _body, signal) => {
        if (method !== 'GET' || !requestPath.startsWith('/v1/pro2d/')) throw new Error('Invalid starter lookup');
        const response = await this.fetchFile(workerUrl() + requestPath, {
          signal, redirect: 'error', credentials: 'omit',
        });
        if (!response.ok) throw new Error('Starter lookup failed');
        return response.json();
      },
    };
    this.active = { local, worker, slug, stop: new AbortController(), folder: null };
    return local + 'model.json';
  }

  selectUpload(model: AvatarEntry, access: PrivateAsset['access']): string {
    this.clear();
    if (!isUploadSlug(model.slug) || model.source !== 'uploaded') throw new Error('Invalid upload');
    const local = STAGE_ORIGIN + '/avatar/' + randomUUID() + '/package';
    this.upload = { local, model, access, stop: new AbortController() };
    return local;
  }

  /** Serve a single local `.vrm`, `.pro2d`, or `.zip` file from disk under an opaque stage package URL. */
  selectLocalPackage(filePath: string, _format?: 'vrm' | 'pro2d' | 'zip'): string {
    this.clear();
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0') || !/\.(vrm|zip|pro2d)$/i.test(filePath)) {
      throw new Error('Invalid local package path');
    }
    const local = STAGE_ORIGIN + '/avatar/' + randomUUID() + '/package';
    this.localPackage = { local, filePath: path.resolve(filePath), stop: new AbortController() };
    return local;
  }

  /** Serve an extracted local Pro2D folder (model.json and layers png/webp files) from disk. */
  selectLocalFolder(dirPath: string): string {
    this.clear();
    if (typeof dirPath !== 'string' || !dirPath.trim() || dirPath.includes('\0')) {
      throw new Error('Invalid local avatar folder');
    }
    const local = STAGE_ORIGIN + '/avatar/' + randomUUID() + '/';
    this.localFolder = { local, dirPath: path.resolve(dirPath), stop: new AbortController() };
    return local + 'model.json';
  }

  owns(url: string): boolean {
    return (
      this.upload?.local === url ||
      this.localPackage?.local === url ||
      !!(this.active && url.startsWith(this.active.local)) ||
      !!(this.localFolder && url.startsWith(this.localFolder.local))
    );
  }

  clear(): void {
    this.upload?.stop.abort();
    this.upload = null;
    this.active?.stop.abort();
    this.active = null;
    this.localPackage?.stop.abort();
    this.localPackage = null;
    this.localFolder?.stop.abort();
    this.localFolder = null;
  }

  async serve(request: Request): Promise<Response> {
    const upload = this.upload;
    if (upload && request.method === 'GET' && request.url === upload.local) {
      try {
        const signal = AbortSignal.any([request.signal, upload.stop.signal, AbortSignal.timeout(60_000)]);
        const { url, grant } = await upload.access(upload.model, signal);
        if (signal.aborted || this.upload !== upload || url !== workerUrl() + '/v1/avatars/content') return missing();
        const init: RequestInit & { cache?: 'no-store' } = {
          signal, credentials: 'omit', redirect: 'error', cache: 'no-store', headers: { 'X-Avatar-Grant': grant },
        };
        const response = await this.fetchFile(url, init);
        const bytes = await packageBytes(response, upload.model.size);
        if (!bytes || signal.aborted || this.upload !== upload) return missing();
        return new Response(bytes, { headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(bytes.byteLength),
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        } });
      } catch (err) {
        if (!upload.stop.signal.aborted) {
          this.log?.(`avatarAssets: private package fetch failed for ${upload.model.slug}: ${err instanceof Error ? err.message : String(err)}`);
        }
        return missing();
      }
    }

    const pkg = this.localPackage;
    if (pkg && request.method === 'GET' && request.url === pkg.local) {
      try {
        const signal = AbortSignal.any([request.signal, pkg.stop.signal, AbortSignal.timeout(60_000)]);
        const bytes = await readLocalBoundedFile(pkg.filePath, signal);
        if (!bytes || signal.aborted || this.localPackage !== pkg) return missing();
        return new Response(bytes, { headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(bytes.byteLength),
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        } });
      } catch (err) {
        if (!pkg.stop.signal.aborted) {
          this.log?.(`avatarAssets: local package read failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        return missing();
      }
    }

    const localFolder = this.localFolder;
    if (localFolder && request.method === 'GET' && request.url.startsWith(localFolder.local)) {
      try {
        const file = request.url.slice(localFolder.local.length).split(/[?#]/, 1)[0] ?? '';
        const parts = file.split('/').map(decodeURIComponent);
        if (
          !file ||
          parts.join('/').length > 200 ||
          parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('.') || /[\/\\\u0000-\u001f\u007f:]/.test(part))
        ) {
          return missing();
        }
        const model = file === 'model.json';
        const last = parts.at(-1) ?? '';
        const image = parts[0] === 'layers' ? /\.(png|webp|jpe?g)$/i.exec(last) : null;
        if (!model && !image) return missing();
        const candidate = path.resolve(localFolder.dirPath, ...parts);
        if (!isInsideRoot(localFolder.dirPath, candidate)) return missing();
        const signal = AbortSignal.any([request.signal, localFolder.stop.signal, AbortSignal.timeout(PRO2D_TIMEOUT_MS)]);
        const [realRoot, realFile] = await Promise.all([realpath(localFolder.dirPath), realpath(candidate)]);
        if (!isInsideRoot(realRoot, realFile)) return missing();
        const bytes = await readLocalBoundedFile(candidate, signal);
        if (!bytes || signal.aborted || this.localFolder !== localFolder) return missing();
        const ext = image?.[1]?.toLowerCase();
        const type = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext ? 'image/' + ext : 'application/json';
        return new Response(bytes, { headers: {
          'Content-Type': type,
          'Content-Length': String(bytes.byteLength),
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        } });
      } catch (err) {
        if (!localFolder.stop.signal.aborted) {
          this.log?.(`avatarAssets: local folder read failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        return missing();
      }
    }

    const active = this.active;
    if (!active || request.method !== 'GET' || !request.url.startsWith(active.local)) return missing();
    // Pro2D appends ?v=<hash> to images. The version is already in the
    // folder. Multi-view textures live in subfolders below layers/.
    try {
      const file = request.url.slice(active.local.length).split(/[?#]/, 1)[0] ?? '';
      const parts = file.split('/').map(decodeURIComponent);
      if (!file || parts.join('/').length > 200 || parts.some((part) =>
        !part || part.startsWith('.') || /[\/\\\u0000-\u001f\u007f]/.test(part))) return missing();
      const model = file === 'model.json';
      const last = parts.at(-1) ?? '';
      const image = parts[0] === 'layers' ? /\.(png|webp|jpe?g)$/i.exec(last) : null;
      if (!model && !image) return missing();
      // Every retry of the model gets a fresh lookup. All its textures use
      // the same version without another lookup per layer.
      if (model) active.folder = await bundleFolder(active);
      if (!active.folder || active !== this.active) {
        if (model && !active.stop.signal.aborted && active === this.active) {
          this.log?.(`avatarAssets: no valid bundle version for ${active.slug}`);
        }
        return missing();
      }
      const signal = AbortSignal.any([active.stop.signal, request.signal, AbortSignal.timeout(PRO2D_TIMEOUT_MS)]);
      const response = await this.fetchFile(active.folder + file, { signal, redirect: 'error', credentials: 'omit' });
      const ext = image?.[1]?.toLowerCase();
      const type = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext ? 'image/' + ext : 'application/json';
      const upstreamType = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
      if (!response.ok || upstreamType !== type) {
        this.log?.(`avatarAssets: rejected ${active.slug}/${file} (status=${response.status}, type=${upstreamType ?? 'none'}, expected=${type})`);
        await response.body?.cancel();
        return missing();
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (signal.aborted || active !== this.active) return missing();
      return new Response(bytes, {
        headers: {
          'Content-Type': type,
          'Content-Length': String(bytes.byteLength),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch (err) {
      if (!active.stop.signal.aborted) {
        this.log?.(`avatarAssets: failed serving ${active.slug}: ${err instanceof Error ? err.message : String(err)}`);
      }
      return missing();
    }
  }
}
