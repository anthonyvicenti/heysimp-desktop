import {
  AVATAR_FORMATS, AVATAR_SOURCES, isUploadSlug, validAvatarMapping,
  type AvatarAccess, type AvatarCatalog, type AvatarDetail, type AvatarGrant,
  type AvatarImport, type AvatarMapping, type AvatarPatch, type AvatarReserve,
} from '../contract/avatars.ts';
import { WorkerError } from './errors.ts';

type Send = (path: string, init: RequestInit, signal?: AbortSignal) => Promise<Response>;
const root = '/v1/avatars';
const unreadable = () => new WorkerError('upstream', 'Unreadable avatar response');

function part(value: string): string {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new WorkerError('bad_request', 'Invalid model identifier');
  return value;
}

function model(value: unknown): AvatarDetail {
  const entry = value as AvatarDetail;
  if (!entry || !AVATAR_FORMATS.includes(entry.format) || !Array.isArray(entry.actions) ||
      typeof entry.name !== 'string' || typeof entry.slug !== 'string' ||
      typeof entry.revision !== 'string' || !Number.isSafeInteger(entry.mappingRevision) ||
      typeof entry.size !== 'number' || !Number.isFinite(entry.size) || entry.size < 0 ||
      !AVATAR_SOURCES.includes(entry.source as (typeof AVATAR_SOURCES)[number]) ||
      (entry.source === 'uploaded' && (!isUploadSlug(entry.slug) || entry.modelPath)) ||
      (entry.mapping != null && !validAvatarMapping(entry.mapping))) throw unreadable();
  return entry;
}

async function parseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw unreadable();
  }
}

function draft(value: unknown): AvatarImport {
  const item = value as AvatarImport;
  if (!item || typeof item.id !== 'string' || !['reserved', 'uploading', 'valid', 'failed', 'saved'].includes(item.state)) {
    throw unreadable();
  }
  part(item.id);
  if (item.state === 'valid' || item.state === 'saved') model(item.model);
  return item;
}

/** Signed-in operations. Only the content URL and the short-lived grant go to a stage. */
export function avatarClient(send: Send, baseUrl: string) {
  async function read(path: string, method: string, signal?: AbortSignal, data?: unknown): Promise<unknown> {
    const response = await send(root + path, {
      method,
      ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
    }, signal);
    return parseJson(response);
  }
  return {
    async catalog(signal?: AbortSignal): Promise<AvatarCatalog> {
      const result = await read('', 'GET', signal) as AvatarCatalog;
      if (!Array.isArray(result?.models) || !Array.isArray(result.imports)) throw unreadable();
      return { models: result.models.map(model), imports: result.imports.filter((f) => AVATAR_FORMATS.includes(f)) };
    },
    async reserve(body: AvatarReserve, signal?: AbortSignal) {
      return draft(await read('/imports', 'POST', signal, body));
    },
    async put(id: string, body: BodyInit, signal?: AbortSignal) {
      const response = await send(root + '/imports/' + part(id) + '/content', {
        method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body,
      }, signal);
      return draft(await parseJson(response));
    },
    async status(id: string, signal?: AbortSignal) {
      return draft(await read('/imports/' + part(id), 'GET', signal));
    },
    async save(id: string, mapping?: AvatarMapping, signal?: AbortSignal) {
      return model(await read('/imports/' + part(id) + '/save', 'POST', signal, { mapping }));
    },
    async cancel(id: string, signal?: AbortSignal) {
      await send(root + '/imports/' + part(id), { method: 'DELETE' }, signal);
    },
    async detail(slug: string, signal?: AbortSignal) {
      return model(await read('/models/' + part(slug), 'GET', signal));
    },
    async update(slug: string, patch: AvatarPatch, signal?: AbortSignal) {
      return model(await read('/models/' + part(slug), 'PATCH', signal, patch));
    },
    async remove(slug: string, signal?: AbortSignal) {
      await send(root + '/models/' + part(slug), { method: 'DELETE' }, signal);
    },
    async erase(signal?: AbortSignal) {
      await send('/v1/me/avatar-uploads', { method: 'DELETE' }, signal);
    },
    async access({ slug, revision }: AvatarAccess, signal?: AbortSignal) {
      const answer = await read('/access', 'POST', signal, { slug, revision }) as AvatarGrant;
      if (typeof answer?.grant !== 'string' || !answer.grant) throw unreadable();
      return { url: baseUrl + root + '/content', grant: answer.grant };
    },
  };
}
