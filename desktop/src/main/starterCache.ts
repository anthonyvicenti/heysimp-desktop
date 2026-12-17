/**
 * Downloads and caches the 5 HeySimp starter Pro2D bundles (`ayaka`, `hina`,
 * `rin`, `yui`, `rei`) onto local disk (`userData/local/starters/<slug>/`)
 * so Local Mode renders real 2D characters completely offline once cached.
 *
 * Security invariants:
 * - Auth Bearer token is sent ONLY to `${workerUrl}/v1/pro2d/avatars/<slug>/versions`.
 * - Bundle files (`model.json` and `layers/*.png|webp|jpg`) and the public
 *   built-in `ayaka` fallback (`${webUrl}/avatar-stage.html`) are fetched with
 *   `credentials: 'omit'`, `redirect: 'error'`, and zero auth headers.
 * - Every texture path is strictly validated (no `..`, no absolute paths,
 *   no null bytes, allowlisted image extensions only) and written into a
 *   temporary staging directory before atomic rename into place.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { AVATAR_LIMITS } from '../../../engine/core/contract/avatars.ts';
import { PRO2D_TIMEOUT_MS } from '../../../engine/lib/pro2dTimeout.ts';
import { isStarterBody, STARTER_BODIES } from '../lib/localStore';

const SAFE_SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const IMAGE_EXT = /\.(png|webp|jpe?g)$/i;
const MAX_BUNDLE_FILES = 256;
const MAX_BUNDLE_BYTES = 48 * 1024 * 1024;
const CONCURRENCY = 6;

export interface StarterCacheResult {
  cached: boolean;
  path?: string;
  reason?: 'auth_required' | 'unavailable';
}

export interface StarterCacheOptions {
  startersDir: string;
  workerUrl: string;
  /** Optional public HeySimp web origin (e.g. `https://app.heysimp.ai`) for zero-login `ayaka` fallback. */
  webUrl?: string;
  getToken: () => Promise<string | null>;
  fetchFile?: typeof fetch;
  onCached?: (slug: string) => void;
  log?: (text: string) => void;
}

function isSafeRelativeTexture(raw: string): boolean {
  if (!raw || raw.length > 200 || raw.includes('\0') || raw.includes('\\') || /^[a-z]+:/i.test(raw) || raw.startsWith('/')) {
    return false;
  }
  const parts = raw.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || p.startsWith('.') || /[\u0000-\u001f\u007f:]/.test(p))) {
    return false;
  }
  return IMAGE_EXT.test(parts.at(-1) ?? '');
}

/** Extracts unique validated texture paths relative to the bundle root (`layers/...`). */
export function collectModelTextures(model: unknown): string[] {
  if (!model || typeof model !== 'object' || Array.isArray(model)) return [];
  const meshes = (model as { meshes?: unknown }).meshes;
  if (!Array.isArray(meshes)) return [];
  const out = new Set<string>();
  for (const item of meshes) {
    if (!item || typeof item !== 'object') continue;
    const mesh = item as { texture?: unknown; multiView?: { textures?: unknown } };
    const candidates: unknown[] = [mesh.texture];
    if (Array.isArray(mesh.multiView?.textures)) candidates.push(...mesh.multiView.textures);
    for (const raw of candidates) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!isSafeRelativeTexture(trimmed)) continue;
      const rel = trimmed.startsWith('layers/') ? trimmed : `layers/${trimmed}`;
      out.add(rel);
    }
  }
  return [...out].sort();
}

function parseVersions(raw: unknown, expectedSlug: string, workerUrl: string): { assetHash: string; folder: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const explicitSlug = typeof rec.slug === 'string' ? rec.slug.trim() : '';
  const readEntry = (candidate: unknown): { assetHash: string; folder: string } | null => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
    const item = candidate as Record<string, unknown>;
    const slug = (typeof item.slug === 'string' && item.slug.trim()) || explicitSlug || expectedSlug;
    const assetHash =
      (typeof item.asset_hash === 'string' && item.asset_hash.trim()) ||
      (typeof item.assetHash === 'string' && item.assetHash.trim()) ||
      '';
    const rawPath =
      (typeof item.model_path === 'string' && item.model_path.trim()) ||
      (typeof item.modelPath === 'string' && item.modelPath.trim()) ||
      '';
    if (slug !== expectedSlug || !SAFE_SEGMENT.test(assetHash) || !rawPath) return null;
    let modelPath = rawPath;
    if (workerUrl && modelPath.startsWith(workerUrl + '/')) {
      modelPath = modelPath.slice(workerUrl.length);
    }
    const folder = `/v1/pro2d/bundles/${slug}/${assetHash}/`;
    if (modelPath !== `${folder}model.json`) return null;
    return { assetHash, folder };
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

const DATA_IMAGE_RE = /^data:image\/(?:png|webp|jpeg);base64,([A-Za-z0-9+/=\r\n]+)$/;

function extractBuiltinCharacterJson(html: string): { model: Record<string, unknown>; textures: Record<string, string> } | null {
  const marker = 'id="builtin-character"';
  const idx = html.indexOf(marker);
  if (idx < 0) return null;
  const start = html.indexOf('>', idx);
  if (start < 0) return null;
  const end = html.indexOf('</script>', start + 1);
  if (end < 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(html.slice(start + 1, end));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const rec = parsed as { model?: unknown; textures?: unknown };
  if (!rec.model || typeof rec.model !== 'object' || Array.isArray(rec.model)) return null;
  if (!rec.textures || typeof rec.textures !== 'object' || Array.isArray(rec.textures)) return null;
  return {
    model: rec.model as Record<string, unknown>,
    textures: rec.textures as Record<string, string>,
  };
}

export class StarterCache {
  private readonly startersDir: string;
  private readonly workerUrl: string;
  private readonly webUrl: string;
  private readonly getToken: () => Promise<string | null>;
  private readonly fetchFile: typeof fetch;
  private readonly onCached?: (slug: string) => void;
  private readonly log?: (text: string) => void;
  private readonly inFlight = new Map<string, Promise<StarterCacheResult>>();
  private warming: Promise<void> | null = null;
  private closed = false;
  private readonly lifetime = new AbortController();

  constructor(options: StarterCacheOptions) {
    this.startersDir = path.resolve(options.startersDir);
    this.workerUrl = options.workerUrl.replace(/\/+$/, '');
    this.webUrl = (options.webUrl ?? '').replace(/\/+$/, '');
    this.getToken = options.getToken;
    this.fetchFile = options.fetchFile ?? fetch;
    this.onCached = options.onCached;
    this.log = options.log;
  }

  folderFor(slug: string): string | null {
    if (!isStarterBody(slug)) return null;
    const dir = path.join(this.startersDir, slug);
    const manifest = path.join(dir, 'model.json');
    try {
      return existsSync(manifest) && statSync(manifest).isFile() ? dir : null;
    } catch {
      return null;
    }
  }

  hasStarter(slug: string): boolean {
    return this.folderFor(slug) !== null;
  }

  async ensureStarter(slug: string, signal?: AbortSignal): Promise<StarterCacheResult> {
    if (this.closed || !isStarterBody(slug)) return { cached: false, reason: 'unavailable' };
    const existing = this.folderFor(slug);
    if (existing) return { cached: true, path: existing };

    const running = this.inFlight.get(slug);
    if (running) return running;

    const task = this.downloadStarter(slug, signal).finally(() => {
      if (this.inFlight.get(slug) === task) this.inFlight.delete(slug);
    });
    this.inFlight.set(slug, task);
    return task;
  }

  /** Background-caches all 5 starter bodies (starting with Ayaka) without blocking startup. */
  warmAll(signal?: AbortSignal): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.warming) return this.warming;
    const active = signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal;
    const run = (async () => {
      for (const body of STARTER_BODIES) {
        if (this.closed || active.aborted) break;
        if (this.hasStarter(body.slug)) continue;
        const result = await this.ensureStarter(body.slug, active);
        if (result.reason === 'auth_required') break;
      }
    })().finally(() => {
      if (this.warming === run) this.warming = null;
    });
    this.warming = run;
    return run;
  }

  private async downloadStarter(slug: string, signal?: AbortSignal): Promise<StarterCacheResult> {
    const active = signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal;
    let staging: string | null = null;
    try {
      const token = await this.getToken().catch(() => null);
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;

      const versionsRes = await this.fetchFile(
        `${this.workerUrl}/v1/pro2d/avatars/${encodeURIComponent(slug)}/versions`,
        {
          method: 'GET',
          headers,
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.any([active, AbortSignal.timeout(PRO2D_TIMEOUT_MS)]),
        },
      );
      if (versionsRes.status === 401 || versionsRes.status === 403) {
        await versionsRes.body?.cancel().catch(() => undefined);
        if (slug === 'ayaka' && this.webUrl) {
          const publicResult = await this.downloadPublicBuiltinAyaka(active);
          if (publicResult.cached) return publicResult;
        }
        return { cached: false, reason: 'auth_required' };
      }
      if (!versionsRes.ok) {
        await versionsRes.body?.cancel().catch(() => undefined);
        if (slug === 'ayaka' && this.webUrl) {
          const publicResult = await this.downloadPublicBuiltinAyaka(active);
          if (publicResult.cached) return publicResult;
        }
        return { cached: false, reason: 'unavailable' };
      }
      const parsed = parseVersions(await versionsRes.json(), slug, this.workerUrl);
      if (!parsed) return { cached: false, reason: 'unavailable' };

      const baseUrl = `${this.workerUrl}${parsed.folder}`;
      const modelRes = await this.fetchFile(`${baseUrl}model.json`, {
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.any([active, AbortSignal.timeout(PRO2D_TIMEOUT_MS)]),
      });
      if (!modelRes.ok) {
        await modelRes.body?.cancel().catch(() => undefined);
        return { cached: false, reason: 'unavailable' };
      }
      const modelBytes = Buffer.from(await modelRes.arrayBuffer());
      if (modelBytes.byteLength === 0 || modelBytes.byteLength > AVATAR_LIMITS.bytes) {
        return { cached: false, reason: 'unavailable' };
      }
      const modelJson: unknown = JSON.parse(modelBytes.toString('utf8'));
      const textures = collectModelTextures(modelJson);
      if (!textures.length || textures.length > MAX_BUNDLE_FILES) {
        return { cached: false, reason: 'unavailable' };
      }

      await mkdir(this.startersDir, { recursive: true, mode: 0o700 });
      staging = path.join(this.startersDir, `.tmp-${slug}-${randomUUID()}`);
      await mkdir(staging, { recursive: true, mode: 0o700 });
      await writeFile(path.join(staging, 'model.json'), modelBytes, { mode: 0o600 });

      let totalBytes = modelBytes.byteLength;
      const queue = [...textures];
      const downloadOne = async (): Promise<void> => {
        while (queue.length > 0) {
          active.throwIfAborted();
          const rel = queue.shift()!;
          const encodedRel = rel.split('/').map(encodeURIComponent).join('/');
          const res = await this.fetchFile(`${baseUrl}${encodedRel}`, {
            method: 'GET',
            credentials: 'omit',
            redirect: 'error',
            signal: AbortSignal.any([active, AbortSignal.timeout(PRO2D_TIMEOUT_MS)]),
          });
          if (!res.ok) {
            await res.body?.cancel().catch(() => undefined);
            throw new Error(`Missing texture ${rel} (${res.status})`);
          }
          const bytes = Buffer.from(await res.arrayBuffer());
          totalBytes += bytes.byteLength;
          if (bytes.byteLength === 0 || totalBytes > MAX_BUNDLE_BYTES) {
            throw new Error(`Texture ${rel} exceeded bundle size limits`);
          }
          const dest = path.resolve(staging!, ...rel.split('/'));
          const relCheck = path.relative(staging!, dest);
          if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
            throw new Error(`Unsafe texture path ${rel}`);
          }
          await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
          await writeFile(dest, bytes, { mode: 0o600 });
        }
      };

      const workers = Array.from({ length: Math.min(CONCURRENCY, textures.length) }, () => downloadOne());
      await Promise.all(workers);
      active.throwIfAborted();

      const target = path.join(this.startersDir, slug);
      await rm(target, { recursive: true, force: true });
      await rename(staging, target);
      staging = null;

      this.log?.(`starters: cached 2D bundle ${slug} (${textures.length} textures, ${(totalBytes / (1024 * 1024)).toFixed(1)} MB)`);
      this.onCached?.(slug);
      return { cached: true, path: target };
    } catch (err) {
      if (staging) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      this.log?.(`starters: failed to cache ${slug}: ${err instanceof Error ? err.message : String(err)}`);
      return { cached: false, reason: 'unavailable' };
    }
  }

  /**
   * Zero-login fallback for the default built-in character (`ayaka`):
   * extracts `model.json` and `layers/*` from `${webUrl}/avatar-stage.html`'s
   * embedded `<script id="builtin-character">` JSON block.
   */
  private async downloadPublicBuiltinAyaka(active: AbortSignal): Promise<StarterCacheResult> {
    let staging: string | null = null;
    try {
      const targetUrl = `${this.webUrl}/avatar-stage.html`;
      const expectedOrigin = new URL(targetUrl).origin;
      const res = await this.fetchFile(targetUrl, {
        method: 'GET',
        credentials: 'omit',
        signal: AbortSignal.any([active, AbortSignal.timeout(PRO2D_TIMEOUT_MS)]),
      });
      if (res.url && new URL(res.url).origin !== expectedOrigin) {
        await res.body?.cancel().catch(() => undefined);
        return { cached: false, reason: 'unavailable' };
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return { cached: false, reason: 'unavailable' };
      }
      const htmlBytes = Buffer.from(await res.arrayBuffer());
      if (htmlBytes.byteLength === 0 || htmlBytes.byteLength > MAX_BUNDLE_BYTES) {
        return { cached: false, reason: 'unavailable' };
      }
      const extracted = extractBuiltinCharacterJson(htmlBytes.toString('utf8'));
      if (!extracted) return { cached: false, reason: 'unavailable' };

      const textures = collectModelTextures(extracted.model);
      if (!textures.length || textures.length > MAX_BUNDLE_FILES) {
        return { cached: false, reason: 'unavailable' };
      }

      const modelBytes = Buffer.from(JSON.stringify(extracted.model), 'utf8');
      if (modelBytes.byteLength === 0 || modelBytes.byteLength > AVATAR_LIMITS.bytes) {
        return { cached: false, reason: 'unavailable' };
      }

      await mkdir(this.startersDir, { recursive: true, mode: 0o700 });
      staging = path.join(this.startersDir, `.tmp-ayaka-${randomUUID()}`);
      await mkdir(staging, { recursive: true, mode: 0o700 });
      await writeFile(path.join(staging, 'model.json'), modelBytes, { mode: 0o600 });

      let totalBytes = modelBytes.byteLength;
      for (const rel of textures) {
        active.throwIfAborted();
        const keyWithoutLayers = rel.startsWith('layers/') ? rel.slice('layers/'.length) : rel;
        const dataUrl = extracted.textures[keyWithoutLayers] ?? extracted.textures[rel];
        if (typeof dataUrl !== 'string') throw new Error(`Missing embedded texture ${rel}`);
        const match = DATA_IMAGE_RE.exec(dataUrl);
        if (!match?.[1]) throw new Error(`Invalid embedded texture data URL for ${rel}`);
        const bytes = Buffer.from(match[1], 'base64');
        totalBytes += bytes.byteLength;
        if (bytes.byteLength === 0 || totalBytes > MAX_BUNDLE_BYTES) {
          throw new Error(`Embedded texture ${rel} exceeded bundle size limits`);
        }
        const dest = path.resolve(staging, ...rel.split('/'));
        const relCheck = path.relative(staging, dest);
        if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
          throw new Error(`Unsafe texture path ${rel}`);
        }
        await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
        await writeFile(dest, bytes, { mode: 0o600 });
      }

      active.throwIfAborted();
      const target = path.join(this.startersDir, 'ayaka');
      await rm(target, { recursive: true, force: true });
      await rename(staging, target);
      staging = null;

      this.log?.(`starters: cached public built-in ayaka (${textures.length} textures, ${(totalBytes / (1024 * 1024)).toFixed(1)} MB)`);
      this.onCached?.('ayaka');
      return { cached: true, path: target };
    } catch (err) {
      if (staging) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      this.log?.(`starters: public ayaka fallback failed: ${err instanceof Error ? err.message : String(err)}`);
      return { cached: false, reason: 'unavailable' };
    }
  }

  close(): void {
    this.closed = true;
    this.lifetime.abort();
  }
}
