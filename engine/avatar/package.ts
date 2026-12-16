/** One pre-authorized package. No network resolution of entries, ever. */
import { Unzip, UnzipInflate } from 'fflate';
import { AVATAR_LIMITS } from '../core/contract/avatars.ts';
import type { Pro2dCharacter } from './pro2d.ts';
import type { StageLoad } from './protocol.ts';

export async function readPackage(
  load: StageLoad, signal: AbortSignal, progress: (fraction: number) => void,
): Promise<ArrayBuffer> {
  if (!load.url || (!load.grant && !load.url.startsWith('app://stage/'))) {
    throw new Error('This model needs a new access pass. Try again.');
  }
  const response = await fetch(load.url, {
    signal, credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: load.grant ? { 'X-Avatar-Grant': load.grant } : {},
  });
  if (!response.ok) throw new Error('Could not open this private model. Try again.');
  const length = Number(response.headers.get('content-length'));
  const limit = AVATAR_LIMITS.bytes;
  if (length > limit) throw new Error('This model is too large.');
  if (!response.body?.getReader) {
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > limit) throw new Error('This model is too large.');
    return bytes;
  }
  const reader = response.body.getReader();
  const hasLength = Number.isFinite(length) && length > 0;
  const maxBytes = hasLength ? length : limit;
  const chunks: Uint8Array[] = [];
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > maxBytes) throw new Error('Unexpected model size.');
      chunks.push(value);
      offset += value.length;
      progress(offset / maxBytes);
    }
    if (!offset || (hasLength && offset !== length)) throw new Error('Incomplete download. Try again.');
    const out = new Uint8Array(offset);
    let pos = 0;
    for (const chunk of chunks) {
      out.set(chunk, pos);
      pos += chunk.length;
    }
    return out.buffer;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

type Files = Map<string, Uint8Array<ArrayBuffer>>;

function safePath(path: string): boolean {
  return !!path && path.length <= 512 && !/[\\:\u0000-\u001f?#]/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..');
}

/** Stream in small chunks and bound actual output, including ZIP data descriptors. */
export function unpack(bytes: ArrayBuffer, format: 'pro2d' | 'live2d'): { files: Files; manifest: string } {
  const files: Files = new Map();
  let total = 0;
  let count = 0;
  const names = new Set<string>();
  const zip = new Unzip((file) => {
    const folder = file.name.endsWith('/');
    const path = folder ? file.name.slice(0, -1) : file.name;
    // Ignore macOS Finder metadata entries (`__MACOSX/...`, `._*`, `.DS_Store`) in user-created ZIPs.
    const segments = path.split('/');
    const leaf = segments.at(-1) ?? '';
    if (segments[0] === '__MACOSX' || leaf.startsWith('._') || leaf === '.DS_Store') return;
    if (!safePath(path) || names.has(path) || ++count > AVATAR_LIMITS.files ||
        (file.originalSize ?? 0) > AVATAR_LIMITS.expanded - total) {
      throw new Error('Invalid or oversized model archive.');
    }
    names.add(path);
    if (folder) return;
    const parts: Uint8Array[] = [];
    let size = 0;
    file.ondata = (error, data, final) => {
      if (error) throw error;
      total += data.length;
      if (total > AVATAR_LIMITS.expanded) throw new Error('Expanded model is too large.');
      parts.push(data);
      size += data.length;
      if (final) {
        const out = new Uint8Array(size);
        let offset = 0;
        for (const part of parts) {
          out.set(part, offset);
          offset += part.length;
        }
        files.set(path, out);
      }
    };
    file.start();
  });
  zip.register(UnzipInflate);
  const data = new Uint8Array(bytes);
  if (data.length > AVATAR_LIMITS.bytes) throw new Error('Model archive is too large.');
  for (let i = 0; i < data.length; i += 4096) zip.push(data.subarray(i, i + 4096), i + 4096 >= data.length);
  const manifests = [...files.keys()].filter((p) => /(^|\/)(model\.json|[^/]+\.model3\.json)$/i.test(p));
  const path = manifests[0];
  if (!path || manifests.length !== 1 || path.split('/').length > 2 ||
      (format === 'pro2d') !== /(^|\/)model\.json$/i.test(path)) throw new Error('Expected a single model manifest.');
  const dir = path.slice(0, path.lastIndexOf('/') + 1);
  const local: Files = new Map();
  for (const [key, value] of files) {
    if (!key.startsWith(dir)) throw new Error('A file is outside the model folder.');
    local.set(key.slice(dir.length), value);
  }
  return { files: local, manifest: path.slice(dir.length) };
}

/** Build a closed texture map for the engine, including every view of each mesh.
 * Textures have been uploaded to the GPU by the time the callback returns. */
export async function withPro2dPackage<T>(bytes: ArrayBuffer, draw: (assets: Pro2dCharacter) => Promise<T>): Promise<T> {
  const { files, manifest } = unpack(bytes, 'pro2d');
  const model = JSON.parse(new TextDecoder().decode(files.get(manifest))) as Pro2dCharacter['model'];
  const textures: Record<string, string> = Object.create(null);
  const urls = new Map<string, string>();
  if (!Array.isArray(model.meshes) || !model.meshes.length) throw new Error('This drawing has no layers.');
  try {
    for (const mesh of model.meshes) {
      const views = mesh.multiView?.textures ?? [];
      if (!Array.isArray(views)) throw new Error('Invalid model views.');
      for (const texture of [mesh.texture, ...views]) {
        if (typeof texture !== 'string' || !safePath(texture) || !/\.(png|webp|jpe?g)$/i.test(texture)) {
          throw new Error('This model references an invalid texture.');
        }
        const preferred = texture.startsWith('layers/') ? texture : 'layers/' + texture;
        const resolvedPath = files.has(preferred) ? preferred : files.has(texture) ? texture : '';
        const data = resolvedPath ? files.get(resolvedPath) : undefined;
        if (!data) throw new Error('A layer is missing from this model.');
        if (!urls.has(resolvedPath)) {
          const type = /\.png$/i.test(resolvedPath)
            ? 'image/png'
            : /\.webp$/i.test(resolvedPath)
              ? 'image/webp'
              : 'image/jpeg';
          urls.set(resolvedPath, URL.createObjectURL(new Blob([data], { type })));
        }
        textures[texture] = urls.get(resolvedPath)!;
      }
    }
    return await draw({ model, textures });
  } finally {
    for (const url of urls.values()) URL.revokeObjectURL(url);
  }
}
