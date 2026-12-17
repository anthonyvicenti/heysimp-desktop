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
import endpoints from '../../../engine/endpoints.json';
import { PRO2D_TIMEOUT_MS, withTimeout } from '../../../engine/lib/pro2dTimeout.ts';
import { STAGE_ORIGIN } from '../lib/appPages';

const DEFAULT_AVATAR = 'ayaka';
/** Safe path segment for slugs and asset hashes (supports up to 128 chars, e.g. SHA-256 or UUIDs). */
const SAFE_SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const MAX_THUMBNAIL_SLOTS = 8;

function workerUrl(): string {
  return ((process.env.HEYSIMP_WORKER_URL ?? '').trim() || endpoints.workerUrl).replace(/\/+$/, '');
}

export interface Pro2dSender {
  pro2d: (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, signal?: AbortSignal) => Promise<unknown>;
}

interface Selection {
  local: string;
  worker: Pro2dSender;
  slug: string;
  stop: AbortController;
  folder: string | null;
  /** Pre-validated bundle folder from the catalog entry, used on the initial fetch before falling back to `/versions`. */
  initialFolder: string | null;
  usedInitialFolder: boolean;
}

export interface PrivateAssetAccess {
  (model: AvatarEntry, signal: AbortSignal): Promise<{ url: string; grant: string }>;
}

interface PrivateAsset {
  local: string;
  model: AvatarEntry;
  access: PrivateAssetAccess;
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

type AssetFetch = (url: string, init: RequestInit) => Promise<Response>;

const missing = () => new Response('Not found', { status: 404 });

/**
 * Validate a Worker-served Pro2D bundle `model.json` path (either relative
 * `/v1/pro2d/bundles/<slug>/<hash>/model.json` or full `${workerUrl()}/v1/pro2d/bundles/...`)
 * and return its canonical `${workerUrl()}/v1/pro2d/bundles/<slug>/<hash>/` folder.
 */
function trustedBundleFolderFromPath(slug: string, rawPath: string, expectedHash?: string): string | null {
  if (!SAFE_SEGMENT.test(slug) || typeof rawPath !== 'string' || !rawPath.trim()) return null;
  const base = workerUrl();
  let normalized = rawPath.trim();
  if (normalized.startsWith(base + '/')) {
    normalized = normalized.slice(base.length);
  }
  const match = /^\/v1\/pro2d\/bundles\/([^/]+)\/([^/]+)\/model\.json$/.exec(normalized);
  if (!match) return null;
  const [, pathSlug, pathHash] = match;
  if (!pathSlug || !pathHash || pathSlug !== slug) return null;
  if (!SAFE_SEGMENT.test(pathHash)) return null;
  if (expectedHash && pathHash !== expectedHash) return null;
  return `${base}/v1/pro2d/bundles/${pathSlug}/${pathHash}/`;
}

function parsePro2dBundle(
  raw: unknown,
  fallbackSlug?: string,
): { slug: string; assetHash: string; modelPath: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const explicitSlug = typeof rec.slug === 'string' ? rec.slug.trim() : '';
  const readEntry = (candidate: unknown): { slug: string; assetHash: string; modelPath: string } | null => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
    const item = candidate as Record<string, unknown>;
    const slug = (typeof item.slug === 'string' && item.slug.trim()) || explicitSlug || fallbackSlug || '';
    const assetHash =
      (typeof item.asset_hash === 'string' && item.asset_hash.trim()) ||
      (typeof item.assetHash === 'string' && item.assetHash.trim()) ||
      '';
    const modelPath =
      (typeof item.model_path === 'string' && item.model_path.trim()) ||
      (typeof item.modelPath === 'string' && item.modelPath.trim()) ||
      '';
    if (!slug || !assetHash || !modelPath) return null;
    return { slug, assetHash, modelPath };
  };

  const direct = readEntry(rec);
  if (direct) return direct;

  if (rec.current && typeof rec.current === 'object') {
    const fromCurrent = readEntry(rec.current);
    if (fromCurrent) return fromCurrent;
  }

  if (Array.isArray(rec.versions)) {
    const active = rec.versions.find(
      (entry) => entry && typeof entry === 'object' && (entry as { is_active?: unknown; active?: unknown }).is_active === true,
    );
    const fromActive = readEntry(active);
    if (fromActive) return fromActive;
    for (const entry of rec.versions) {
      const parsed = readEntry(entry);
      if (parsed) return parsed;
    }
  }

  return null;
}

/** Detect PNG, WebP, or JPEG from raw file header bytes. */
function detectRasterImageMime(bytes: Uint8Array): 'image/png' | 'image/webp' | 'image/jpeg' | null {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  return null;
}

const ALLOWED_IMAGE_UPSTREAM_TYPES = new Set([
  '',
  'image/png',
  'image/webp',
  'image/jpeg',
  'image/jpg',
  'application/octet-stream',
]);

/** Only the version the Worker says this person may use, on this Worker. */
async function bundleFolder(selection: Selection): Promise<string | null> {
  if (!SAFE_SEGMENT.test(selection.slug)) return null;
  if (selection.initialFolder && !selection.usedInitialFolder) {
    selection.usedInitialFolder = true;
    return selection.initialFolder;
  }
  const raw = await withTimeout(
    (signal) => selection.worker.pro2d('GET', `/v1/pro2d/avatars/${encodeURIComponent(selection.slug)}/versions`, undefined, signal),
    PRO2D_TIMEOUT_MS,
    selection.stop.signal,
  );
  const bundle = parsePro2dBundle(raw, selection.slug);
  if (!bundle || bundle.slug !== selection.slug || !SAFE_SEGMENT.test(bundle.assetHash)) return null;
  return trustedBundleFolderFromPath(selection.slug, bundle.modelPath, bundle.assetHash);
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

async function serveUploadAsset(
  upload: PrivateAsset,
  request: Request,
  fetchFile: AssetFetch,
  isStillActive: () => boolean,
  log?: (text: string) => void,
): Promise<Response> {
  try {
    const signal = AbortSignal.any([request.signal, upload.stop.signal, AbortSignal.timeout(60_000)]);
    const { url, grant } = await upload.access(upload.model, signal);
    if (signal.aborted || !isStillActive() || url !== workerUrl() + '/v1/avatars/content') return missing();
    const init: RequestInit & { cache?: 'no-store' } = {
      signal, credentials: 'omit', redirect: 'error', cache: 'no-store', headers: { 'X-Avatar-Grant': grant },
    };
    const response = await fetchFile(url, init);
    const bytes = await packageBytes(response, upload.model.size);
    if (!bytes || signal.aborted || !isStillActive()) return missing();
    return new Response(bytes, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    if (!upload.stop.signal.aborted) {
      log?.(`avatarAssets: private package fetch failed for ${upload.model.slug}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return missing();
  }
}

async function serveLocalPackageAsset(
  pkg: LocalPackageAsset,
  request: Request,
  isStillActive: () => boolean,
  log?: (text: string) => void,
): Promise<Response> {
  try {
    const signal = AbortSignal.any([request.signal, pkg.stop.signal, AbortSignal.timeout(60_000)]);
    const bytes = await readLocalBoundedFile(pkg.filePath, signal);
    if (!bytes || signal.aborted || !isStillActive()) return missing();
    return new Response(bytes, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    if (!pkg.stop.signal.aborted) {
      log?.(`avatarAssets: local package read failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return missing();
  }
}

async function serveLocalFolderAsset(
  localFolder: LocalFolderAsset,
  request: Request,
  isStillActive: () => boolean,
  log?: (text: string) => void,
): Promise<Response> {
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
    if (!bytes || signal.aborted || !isStillActive()) return missing();
    const ext = image?.[1]?.toLowerCase();
    const type = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext ? 'image/' + ext : 'application/json';
    return new Response(bytes, {
      headers: {
        'Content-Type': type,
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    if (!localFolder.stop.signal.aborted) {
      log?.(`avatarAssets: local folder read failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return missing();
  }
}

async function serveBundleAsset(
  active: Selection,
  request: Request,
  fetchFile: AssetFetch,
  isStillActive: () => boolean,
  log?: (text: string) => void,
): Promise<Response> {
  // Pro2D appends ?v=<hash> to images. The version is already in the
  // folder. Multi-view textures live in subfolders below layers/.
  try {
    const file = request.url.slice(active.local.length).split(/[?#]/, 1)[0] ?? '';
    const parts = file.split('/').map(decodeURIComponent);
    if (
      !file ||
      parts.join('/').length > 200 ||
      parts.some((part) => !part || part.startsWith('.') || /[\/\\\u0000-\u001f\u007f]/.test(part))
    ) {
      return missing();
    }
    const model = file === 'model.json';
    const last = parts.at(-1) ?? '';
    const image = parts[0] === 'layers' ? /\.(png|webp|jpe?g)$/i.exec(last) : null;
    if (!model && !image) return missing();

    // Every retry of the model gets a fresh lookup. All its textures use
    // the same version without another lookup per layer.
    if (model) active.folder = await bundleFolder(active);
    if (!active.folder || !isStillActive()) {
      if (model && !active.stop.signal.aborted && isStillActive()) {
        log?.(`avatarAssets: no valid bundle version for ${active.slug}`);
      }
      return missing();
    }

    const signal = AbortSignal.any([active.stop.signal, request.signal, AbortSignal.timeout(PRO2D_TIMEOUT_MS)]);
    const response = await fetchFile(active.folder + file, { signal, redirect: 'error', credentials: 'omit' });
    const ext = image?.[1]?.toLowerCase();
    const expectedType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext ? 'image/' + ext : 'application/json';
    const rawUpstream = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() ?? '';
    const upstreamType = rawUpstream === 'image/jpg' ? 'image/jpeg' : rawUpstream;

    if (!response.ok) {
      log?.(`avatarAssets: rejected ${active.slug}/${file} (status=${response.status})`);
      await response.body?.cancel();
      return missing();
    }

    if (model) {
      if (upstreamType !== 'application/json' && upstreamType !== 'text/json') {
        log?.(`avatarAssets: rejected ${active.slug}/${file} (type=${rawUpstream || 'none'}, expected=application/json)`);
        await response.body?.cancel();
        return missing();
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (signal.aborted || !isStillActive()) return missing();
      return new Response(bytes, {
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(bytes.byteLength),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    // Layer raster image: reject non-image MIME types early (e.g. text/html, application/javascript, image/svg+xml).
    if (!ALLOWED_IMAGE_UPSTREAM_TYPES.has(upstreamType)) {
      log?.(`avatarAssets: rejected ${active.slug}/${file} (type=${rawUpstream || 'none'}, expected=${expectedType})`);
      await response.body?.cancel();
      return missing();
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    if (signal.aborted || !isStillActive()) return missing();

    let servedType = expectedType;
    if (upstreamType !== expectedType) {
      // Upstream returned octet-stream, missing Content-Type, or a different raster image MIME
      // (e.g. WebP bytes stored under a .png key). Verify PNG/WebP/JPEG magic bytes before serving.
      const sniffed = detectRasterImageMime(bytes);
      if (!sniffed) {
        log?.(`avatarAssets: rejected ${active.slug}/${file} (type=${rawUpstream || 'none'}, unrecognized image bytes)`);
        return missing();
      }
      servedType = sniffed;
    }

    return new Response(bytes, {
      headers: {
        'Content-Type': servedType,
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    if (!active.stop.signal.aborted) {
      log?.(`avatarAssets: failed serving ${active.slug}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return missing();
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

function createBundleSelection(
  local: string,
  worker: Pro2dSender,
  slug: string,
  entry?: AvatarEntry,
): Selection {
  const initialFolder = entry?.modelPath ? trustedBundleFolderFromPath(slug, entry.modelPath) : null;
  return {
    local,
    worker,
    slug,
    stop: new AbortController(),
    folder: null,
    initialFolder,
    usedInitialFolder: false,
  };
}

export class AvatarAssets {
  private upload: PrivateAsset | null = null;
  private active: Selection | null = null;
  private localPackage: LocalPackageAsset | null = null;
  private localFolder: LocalFolderAsset | null = null;
  private readonly builtInAvailable: boolean;
  private readonly log?: (text: string) => void;

  constructor(
    private readonly fetchFile: AssetFetch = fetch,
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
    const historical =
      entry?.slug === slug &&
      entry.format === 'pro2d' &&
      (entry.source === 'starter' || entry.source === 'generated');
    if (isUploadSlug(slug) && !historical) return STAGE_ORIGIN + '/avatar/' + randomUUID() + '/missing';
    const local = STAGE_ORIGIN + '/avatar/' + randomUUID() + '/';
    this.active = createBundleSelection(local, worker, slug, entry);
    return local + 'model.json';
  }

  /** Serve a public starter bundle via unauthenticated GETs (null for built-in Ayaka when embedded). */
  selectPublicStarter(slug: string): string | null {
    this.clear();
    if (slug === DEFAULT_AVATAR && this.builtInAvailable) return null;
    if (!SAFE_SEGMENT.test(slug) || isUploadSlug(slug)) {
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
    this.active = createBundleSelection(local, worker, slug);
    return local + 'model.json';
  }

  selectUpload(model: AvatarEntry, access: PrivateAssetAccess): string {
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
      return serveUploadAsset(upload, request, this.fetchFile, () => this.upload === upload, this.log);
    }

    const pkg = this.localPackage;
    if (pkg && request.method === 'GET' && request.url === pkg.local) {
      return serveLocalPackageAsset(pkg, request, () => this.localPackage === pkg, this.log);
    }

    const localFolder = this.localFolder;
    if (localFolder && request.method === 'GET' && request.url.startsWith(localFolder.local)) {
      return serveLocalFolderAsset(localFolder, request, () => this.localFolder === localFolder, this.log);
    }

    const active = this.active;
    if (!active || request.method !== 'GET' || !request.url.startsWith(active.local)) return missing();
    return serveBundleAsset(active, request, this.fetchFile, () => this.active === active, this.log);
  }
}

type ThumbnailSlot =
  | { kind: 'bundle'; asset: Selection }
  | { kind: 'upload'; asset: PrivateAsset }
  | { kind: 'localPackage'; asset: LocalPackageAsset }
  | { kind: 'localFolder'; asset: LocalFolderAsset };

const THUMB_PREFIX = STAGE_ORIGIN + '/thumb/';

/**
 * Isolated multi-slot asset server for offscreen model thumbnail capture.
 * Serves strictly under `app://stage/thumb/<token>/...` so background thumbnail
 * preloading never aborts or clobbers the active preview stage (`AvatarAssets`).
 */
export class ThumbnailAssets {
  private readonly slots = new Map<string, ThumbnailSlot>();
  private readonly builtInAvailable: boolean;
  private readonly log?: (text: string) => void;

  constructor(
    private readonly fetchFile: AssetFetch = fetch,
    options: AvatarAssetsOptions = {},
  ) {
    this.builtInAvailable = options.builtInAvailable ?? true;
    this.log = options.log;
  }

  private evictIfFull(): void {
    while (this.slots.size >= MAX_THUMBNAIL_SLOTS) {
      const oldest = this.slots.keys().next().value;
      if (!oldest) break;
      this.release(oldest);
    }
  }

  registerBundle(worker: Pro2dSender, slug: string, entry?: AvatarEntry): { token: string; url: string | null } {
    const token = randomUUID();
    if (slug === DEFAULT_AVATAR && this.builtInAvailable) {
      return { token, url: null };
    }
    const historical =
      entry?.slug === slug &&
      entry.format === 'pro2d' &&
      (entry.source === 'starter' || entry.source === 'generated');
    if (isUploadSlug(slug) && !historical) {
      return { token, url: `${THUMB_PREFIX}${token}/missing` };
    }
    this.evictIfFull();
    const local = `${THUMB_PREFIX}${token}/`;
    this.slots.set(token, { kind: 'bundle', asset: createBundleSelection(local, worker, slug, entry) });
    return { token, url: `${local}model.json` };
  }

  registerUpload(model: AvatarEntry, access: PrivateAssetAccess): { token: string; url: string } {
    if (!isUploadSlug(model.slug) || model.source !== 'uploaded') throw new Error('Invalid upload');
    this.evictIfFull();
    const token = randomUUID();
    const local = `${THUMB_PREFIX}${token}/package`;
    this.slots.set(token, {
      kind: 'upload',
      asset: { local, model, access, stop: new AbortController() },
    });
    return { token, url: local };
  }

  registerLocalPackage(filePath: string): { token: string; url: string } {
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0') || !/\.(vrm|zip|pro2d)$/i.test(filePath)) {
      throw new Error('Invalid local package path');
    }
    this.evictIfFull();
    const token = randomUUID();
    const local = `${THUMB_PREFIX}${token}/package`;
    this.slots.set(token, {
      kind: 'localPackage',
      asset: { local, filePath: path.resolve(filePath), stop: new AbortController() },
    });
    return { token, url: local };
  }

  registerLocalFolder(dirPath: string): { token: string; url: string } {
    if (typeof dirPath !== 'string' || !dirPath.trim() || dirPath.includes('\0')) {
      throw new Error('Invalid local avatar folder');
    }
    this.evictIfFull();
    const token = randomUUID();
    const local = `${THUMB_PREFIX}${token}/`;
    this.slots.set(token, {
      kind: 'localFolder',
      asset: { local, dirPath: path.resolve(dirPath), stop: new AbortController() },
    });
    return { token, url: `${local}model.json` };
  }

  private tokenOf(url: string): string | null {
    if (!url.startsWith(THUMB_PREFIX)) return null;
    const rest = url.slice(THUMB_PREFIX.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) return null;
    return rest.slice(0, slash);
  }

  owns(url: string): boolean {
    const token = this.tokenOf(url);
    if (!token) return false;
    const slot = this.slots.get(token);
    if (!slot) return false;
    return slot.kind === 'upload' || slot.kind === 'localPackage'
      ? url === slot.asset.local
      : url.startsWith(slot.asset.local);
  }

  release(token: string): void {
    const slot = this.slots.get(token);
    if (!slot) return;
    slot.asset.stop.abort();
    this.slots.delete(token);
  }

  clear(): void {
    for (const slot of this.slots.values()) {
      slot.asset.stop.abort();
    }
    this.slots.clear();
  }

  async serve(request: Request): Promise<Response> {
    if (request.method !== 'GET') return missing();
    const token = this.tokenOf(request.url);
    if (!token) return missing();
    const slot = this.slots.get(token);
    if (!slot) return missing();
    const stillActive = () => this.slots.get(token) === slot;
    switch (slot.kind) {
      case 'upload':
        return request.url === slot.asset.local
          ? serveUploadAsset(slot.asset, request, this.fetchFile, stillActive, this.log)
          : missing();
      case 'localPackage':
        return request.url === slot.asset.local
          ? serveLocalPackageAsset(slot.asset, request, stillActive, this.log)
          : missing();
      case 'localFolder':
        return request.url.startsWith(slot.asset.local)
          ? serveLocalFolderAsset(slot.asset, request, stillActive, this.log)
          : missing();
      case 'bundle':
        return request.url.startsWith(slot.asset.local)
          ? serveBundleAsset(slot.asset, request, this.fetchFile, stillActive, this.log)
          : missing();
    }
  }
}
