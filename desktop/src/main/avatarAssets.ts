/**
 * The stage can only read its own origin. Give it a fresh local folder for
 * one selection, and resolve that folder with the signed-in Worker.
 * Public builder bundles and private single-file packages have separate
 * paths. No sign-in or request headers supplied by the page go to the network.
 */
import { randomUUID } from 'node:crypto';

import {
  AVATAR_PATTERN,
  DEFAULT_AVATAR,
  parsePro2dAvatar,
  PRO2D_TIMEOUT_MS,
  type Pro2dSender,
  pro2dRequests,
  sendPro2d,
} from '../../shared/index.ts';
import { AVATAR_LIMITS, isUploadSlug, type AvatarEntry } from '../../../engine/core/contract/avatars.ts';
import { STAGE_ORIGIN } from '../lib/appPages';
import { WORKER_URL } from './config';

interface Selection {
  local: string;
  worker: Pro2dSender;
  slug: string;
  stop: AbortController;
  folder: string | null;
}

const missing = () => new Response('Not found', { status: 404 });

/** Only the version the Worker says this person may use, on this Worker. */
async function bundleFolder({ worker, slug, stop }: Selection): Promise<string | null> {
  if (!AVATAR_PATTERN.test(slug)) return null;
  const raw = await sendPro2d(worker, pro2dRequests.getAvatar(slug), stop.signal);
  const bundle = parsePro2dAvatar(raw);
  if (bundle?.slug !== slug || !AVATAR_PATTERN.test(bundle.assetHash)) return null;
  const folder = '/v1/pro2d/bundles/' + slug + '/' + bundle.assetHash + '/';
  return bundle.modelPath === folder + 'model.json' ? WORKER_URL + folder : null;
}

interface PrivateAsset {
  local: string;
  model: AvatarEntry;
  access: (model: AvatarEntry, signal: AbortSignal) => Promise<{ url: string; grant: string }>;
  stop: AbortController;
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
      if (chunk.value.length + received > expected) return null;
      bytes.set(chunk.value, received);
      received += chunk.value.length;
    }
  } finally {
    await reader.cancel();
  }
}

export class AvatarAssets {
  private upload: PrivateAsset | null = null;
  private active: Selection | null = null;

  constructor(private readonly fetchFile: (url: string, init: RequestInit) => Promise<Response> = fetch) {}

  /** Null asks the stage for its built-in drawing. Every other choice gets its own address. */
  select(worker: Pro2dSender, slug: string, entry?: AvatarEntry): string | null {
    this.clear();
    if (slug === DEFAULT_AVATAR) return null;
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

  selectUpload(model: AvatarEntry, access: PrivateAsset['access']): string {
    this.clear();
    if (!isUploadSlug(model.slug) || model.source !== 'uploaded') throw new Error('Invalid upload');
    const local = STAGE_ORIGIN + '/avatar/' + randomUUID() + '/package';
    this.upload = { local, model, access, stop: new AbortController() };
    return local;
  }

  owns(url: string): boolean {
    return this.upload?.local === url || !!(this.active && url.startsWith(this.active.local));
  }

  clear(): void {
    this.upload?.stop.abort();
    this.upload = null;
    this.active?.stop.abort();
    this.active = null;
  }

  async serve(request: Request): Promise<Response> {
    const upload = this.upload;
    if (upload && request.method === 'GET' && request.url === upload.local) {
      try {
        const signal = AbortSignal.any([request.signal, upload.stop.signal, AbortSignal.timeout(60_000)]);
        const { url, grant } = await upload.access(upload.model, signal);
        if (signal.aborted || this.upload !== upload || url !== WORKER_URL + '/v1/avatars/content') return missing();
        const response = await this.fetchFile(url, {
          signal, credentials: 'omit', redirect: 'error', cache: 'no-store', headers: { 'X-Avatar-Grant': grant },
        });
        const bytes = await packageBytes(response, upload.model.size);
        if (!bytes || signal.aborted || this.upload !== upload) return missing();
        return new Response(bytes, { headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(bytes.byteLength),
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        } });
      } catch { return missing(); }
    }
    const active = this.active;
    if (!active || request.method !== 'GET' || !request.url.startsWith(active.local)) return missing();
    // Pro2D appends ?v=<hash> to images. The version is already in the
    // folder. Multi-view textures live in subfolders below layers/.
    try {
      const file = request.url.slice(active.local.length).split(/[?#]/, 1)[0];
      const parts = file.split('/').map(decodeURIComponent);
      if (parts.join('/').length > 200 || parts.some((part) =>
        !part || part.startsWith('.') || /[\/\\\u0000-\u001f\u007f]/.test(part))) return missing();
      const model = file === 'model.json';
      const image = parts[0] === 'layers' && /\.(png|webp)$/i.exec(parts.at(-1)!);
      if (!model && !image) return missing();
      // Every retry of the model gets a fresh lookup. All its textures use
      // the same version without another lookup per layer.
      if (model) active.folder = await bundleFolder(active);
      if (!active.folder || active !== this.active) return missing();
      const signal = AbortSignal.any([active.stop.signal, request.signal, AbortSignal.timeout(PRO2D_TIMEOUT_MS)]);
      const response = await this.fetchFile(active.folder + file, { signal, redirect: 'error', credentials: 'omit' });
      const type = image ? 'image/' + image[1].toLowerCase() : 'application/json';
      if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== type) {
        await response.body?.cancel();
        return missing();
      }
      const bytes = await response.arrayBuffer();
      if (signal.aborted || active !== this.active) return missing();
      return new Response(bytes, {
        headers: { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
      });
    } catch {
      return missing();
    }
  }
}
