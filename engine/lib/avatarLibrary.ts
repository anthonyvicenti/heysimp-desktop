/** One controller per signed-in core. Only the caller handles local files. */
import {
  AVATAR_LIMITS, isUploadSlug, type AvatarCatalog, type AvatarDetail, type AvatarEntry,
  type AvatarFormat, type AvatarImport, type AvatarMapping, type AvatarPatch,
} from '../core/contract/avatars.ts';
import type { Store } from '../core/store/store.ts';
import type { WorkerClient } from '../core/worker/client.ts';
import { abortError, WorkerError } from '../core/worker/errors.ts';
import { PortraitCache, portraitKey } from './avatarGallery.ts';
import type { Pro2dAvatarBundle } from './pro2d.ts';

export const BUILTIN_AVATAR: AvatarEntry = {
  name: 'Ayaka', slug: 'ayaka', source: 'builtin', format: 'pro2d', revision: 'bundled',
  mappingRevision: 0, actions: ['preview', 'apply'], size: 0,
};
export const BUILTIN_ALYA: AvatarEntry = BUILTIN_AVATAR;

export function builderEntry(bundle: Pro2dAvatarBundle): AvatarEntry {
  return {
    slug: bundle.slug, name: bundle.name, source: bundle.owned ? 'generated' : 'starter',
    format: 'pro2d', revision: bundle.assetHash, modelPath: bundle.modelPath, size: 0, mappingRevision: 0,
    actions: bundle.owned ? ['preview', 'apply', 'tune', 'edit', 'versions'] : ['preview', 'apply', 'tune'],
  };
}

/** Unavailable readers may still rename and remove uploads. */
export function availableEntry(entry: AvatarEntry, formats: readonly AvatarFormat[]): AvatarEntry {
  const unavailable = entry.unavailable || (!formats.includes(entry.format) ? 'This build cannot display this format.' : '');
  const actions = entry.actions.filter((action) => {
    if (action === 'rename' || action === 'delete') return entry.source === 'uploaded';
    if (unavailable) return false;
    if (action === 'map') return entry.source === 'uploaded';
    if (action === 'tune') return entry.source === 'generated' || entry.source === 'starter';
    if (action === 'edit' || action === 'versions') return entry.source === 'generated';
    return action === 'preview' || action === 'apply';
  });
  return { ...entry, actions, ...(unavailable ? { unavailable } : {}) };
}

export interface AvatarFile { name: string; size: number; body: BodyInit }
export type ImportPhase = 'reserving' | 'uploading' | 'validating';

export class ModelProblem extends Error {}

export function checkModelFile(file: Pick<AvatarFile, 'name' | 'size'>): 'vrm' | 'zip' {
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > AVATAR_LIMITS.bytes) {
    throw new ModelProblem('Choose a nonempty file up to 32 MiB.');
  }
  if (/\.vrm$/i.test(file.name)) return 'vrm';
  if (/\.zip$/i.test(file.name)) return 'zip';
  if (/\.(png|webp|jpe?g)$/i.test(file.name)) throw new ModelProblem('Choose From photo to make an avatar from a picture.');
  if (/\.(gltf|glb)$/i.test(file.name)) throw new ModelProblem('Export a self-contained VRM with a humanoid rig and embedded textures.');
  throw new ModelProblem('Export the runtime model and ZIP the folder with its manifest and all referenced files.');
}

export function modelProblem(error: unknown, fallback: string) {
  if (error instanceof ModelProblem) return error.message;
  if (error instanceof WorkerError) {
    if (error.status === 409) return 'This model changed on another device. Reopen it before saving.';
    if (error.kind === 'avatar_limit') return 'Upload limit reached. Remove an unused model or try again later.';
    if (error.kind === 'not_found') return 'This model or draft is no longer available. Refresh the library.';
  }
  return fallback;
}

export const EMPTY_CATALOG: AvatarCatalog = { models: [BUILTIN_ALYA], imports: [] };
export class AvatarLibrary {
  readonly portraits = new PortraitCache();
  private readonly api: WorkerClient['avatars'];
  private catalog = EMPTY_CATALOG;
  private readonly listeners = new Set<() => void>();
  private readonly active = new Set<AbortController>();
  private generation = 0;
  private closed = false;

  constructor(worker: Pick<WorkerClient, 'avatars'>) {
    this.api = worker.avatars;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getState = () => this.catalog;

  private publish(catalog: AvatarCatalog, invalidate = true) {
    if (this.closed) return;
    if (invalidate) this.generation++;
    this.catalog = catalog;
    for (const listener of this.listeners) listener();
  }

  private async run<T>(work: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.closed || signal?.aborted) throw abortError();
    const controller = new AbortController();
    this.active.add(controller);
    const stop = () => controller.abort();
    signal?.addEventListener('abort', stop);
    try {
      const result = await work(controller.signal);
      if (controller.signal.aborted) throw abortError();
      return result;
    } finally {
      this.active.delete(controller);
      signal?.removeEventListener('abort', stop);
    }
  }

  clear() {
    this.portraits.clear();
    for (const operation of this.active) operation.abort();
    this.publish(EMPTY_CATALOG);
  }

  dispose() {
    this.listeners.clear();
    this.clear();
    this.closed = true;
  }

  async refresh(signal?: AbortSignal) {
    const generation = ++this.generation;
    const catalog = await this.run((s) => this.api.catalog(s), signal);
    if (generation === this.generation) this.publish({
      imports: catalog.imports,
      models: [BUILTIN_ALYA, ...catalog.models.filter((entry) => entry.source !== 'builtin')],
    });
    return this.catalog;
  }

  /** A builder refresh cannot discard uploads or enable imports on its own. */
  builders(bundles: readonly Pro2dAvatarBundle[]) {
    const uploads = this.catalog.models.filter((entry) => entry.source === 'uploaded');
    this.publish({ ...this.catalog, models: [BUILTIN_ALYA, ...uploads, ...bundles.map(builderEntry)] }, false);
  }

  private remember(detail: AvatarDetail) {
    const { mapping: _, ...entry } = detail;
    // The catalog lists uploads newest first after Ayaka. Keep rename and mapping edits in place.
    const models = [...this.catalog.models];
    const index = models.findIndex((item) => item.slug === entry.slug);
    if (index >= 0) models[index] = entry;
    else models.splice(1, 0, entry);
    this.publish({ ...this.catalog, models });
    return detail;
  }

  /** Retry with the same request id. A completed transfer is never repeated. */
  upload(file: AvatarFile, requestId: string, progress: (phase: ImportPhase) => void, signal?: AbortSignal): Promise<AvatarImport> {
    return this.run(async (s) => {
      const kind = checkModelFile(file);
      progress('reserving');
      const name = file.name.replace(/\.[^.]+$/, '').trim().slice(0, AVATAR_LIMITS.name) || 'Model';
      let draft = await this.api.reserve({ requestId, name, kind, size: file.size, permitted: true }, s);
      const id = draft.id;
      try {
        if (draft.state === 'reserved') {
          progress('uploading');
          draft = await this.api.put(id, file.body, s);
        }
        progress('validating');
        if (draft.state === 'uploading') draft = await this.api.status(id, s);
        return draft;
      } finally {
        if (s.aborted && !this.closed) await this.cancel(id).catch(() => {});
      }
    }, signal);
  }

  access(model: AvatarEntry, signal?: AbortSignal) {
    return this.run((s) => this.api.access(model, s), signal);
  }
  detail(slug: string, signal?: AbortSignal) {
    return this.run((s) => this.api.detail(slug, s), signal);
  }
  cancel(id: string) {
    return this.run((s) => this.api.cancel(id, s));
  }
  async save(id: string, mapping?: AvatarMapping) {
    return this.remember(await this.run((s) => this.api.save(id, mapping, s)));
  }
  async update(slug: string, patch: AvatarPatch) {
    return this.remember(await this.run((s) => this.api.update(slug, patch, s)));
  }
  async remove(slug: string) {
    await this.run((s) => this.api.remove(slug, s));
    const retired = this.catalog.models.find((entry) => entry.slug === slug);
    if (retired) this.portraits.remove(portraitKey(retired.slug, retired.revision));
    this.publish({ ...this.catalog, models: this.catalog.models.filter((item) => item.slug !== slug) });
  }
}

export async function wearers(store: Store, slug: string) {
  const lists = await Promise.all([store.listCharacters(), store.listCharacters({ archived: true })]);
  return lists.flat().filter((character) => character.avatar === slug);
}

/** Safe to resume after a disconnect even when a character has since changed. */
export async function replaceRetired(store: Store, slug: string) {
  if (!isUploadSlug(slug)) throw new ModelProblem('Only uploaded models can be removed.');
  const affected = await wearers(store, slug);
  for (const character of affected) {
    await store.setCharacterAvatar(character.id, BUILTIN_AVATAR.slug, {
      avatar: slug, updatedAt: character.updatedAtRaw ?? character.updatedAt.toISOString(), includeArchived: true,
    });
  }
  if ((await wearers(store, slug)).length) throw new ModelProblem('Some characters still need to switch to Ayaka. Retry cleanup.');
}
