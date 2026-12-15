import type { AvatarEntry } from '../core/contract/avatars.ts';

/** The stage returns a small local JPEG. Never accept a network URL from a model. */
export function isPortrait(data: unknown): data is string {
  return typeof data === 'string' && data.length <= 48 * 1024 &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(data);
}

/** Session-only portraits. Never write private pictures to disk or the catalog. */
export class PortraitCache {
  private readonly images = new Map<string, string>();
  private readonly listeners = new Set<() => void>();

  get(key: string) { return this.images.get(key); }
  put(key: string, data: string) {
    if (!isPortrait(data) || this.images.get(key) === data) return;
    this.images.delete(key);
    this.images.set(key, data);
    if (this.images.size > 60) this.images.delete(this.images.keys().next().value!);
    this.notify();
  }
  remove(key: string) {
    if (this.images.delete(key)) this.notify();
  }
  clear() {
    if (!this.images.size) return;
    this.images.clear();
    this.notify();
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private notify() {
    for (const listener of this.listeners) listener();
  }
}

export function portraitKey(slug: string, revision: string) {
  return JSON.stringify([slug, revision]);
}

export const SOURCE_LABEL = {
  builtin: 'Built-in', starter: 'Starter', generated: 'From photo', uploaded: 'Upload',
};

/** Keep the worn model in view, then the person's own models (newest first within each source).
 * Previewing never changes the order. */
const priority = { uploaded: 0, generated: 1, builtin: 2, starter: 3 };
export function galleryEntries(models: readonly AvatarEntry[], worn: string, search = ''): AvatarEntry[] {
  const term = search.trim().toLowerCase();
  const seen = new Set<string>();
  const items: AvatarEntry[] = [];
  for (const item of models) {
    if (seen.has(item.slug)) continue;
    seen.add(item.slug);
    if (term && ![item.name, item.format, SOURCE_LABEL[item.source]].some((word) => word.toLowerCase().includes(term))) continue;
    items.push(item);
  }
  const order = (item: AvatarEntry) => item.slug === worn ? -1 : priority[item.source];
  return items.sort((a, b) => order(a) - order(b));
}

export function gallerySelection(models: readonly AvatarEntry[], url: string | null | undefined, builder?: string) {
  if (url === undefined) return undefined;
  if (url === null) return models.find((m) => m.source === 'builtin');
  if (builder) return models.find((m) => m.slug === builder && (m.source === 'starter' || m.source === 'generated'));
  return models.find((m) => m.source === 'uploaded' && 'private:' + m.slug === url);
}

/** Only an actual render can enable the wear action. A temporary Alya never replaces the saved choice. */
export function canWear(model: AvatarEntry | undefined, worn: string, ready: boolean) {
  return !!model && ready && !model.unavailable && model.actions.includes('apply') && model.slug !== worn;
}
