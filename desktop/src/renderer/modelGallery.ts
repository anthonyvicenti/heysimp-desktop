import type { AvatarEntry } from '../../../engine/core/contract/avatars.ts';
import { canWear, isPortrait, PortraitCache, portraitKey } from '../../../engine/lib/avatarGallery.ts';
import type { SelectionView } from '../lib/models';

function key(model: AvatarEntry) {
  return portraitKey(model.slug, model.revision);
}

/** A Models window has one stage, bound to one character and account for its lifetime. */
export class PreviewPortraits {
  private readonly cache = new PortraitCache();
  private pending?: { key: string; loadId: number };

  get(model: AvatarEntry) { return this.cache.get(key(model)); }

  /** Called only when the preview stage has acknowledged a load. Never load a second model for its portrait. */
  request(preview: SelectionView, loadId: number | undefined) {
    if (!loadId || preview.draft || preview.model.unavailable || this.get(preview.model) || this.pending?.loadId === loadId) return;
    this.pending = { key: key(preview.model), loadId };
    return { type: 'portrait', loadId };
  }

  receive(event: Record<string, unknown>, preview?: SelectionView) {
    const current = this.pending;
    if (event.type !== 'portrait' || !current || current.loadId !== event.loadId ||
        !preview || preview.draft || current.key !== key(preview.model) || !isPortrait(event.data)) return false;
    this.pending = undefined;
    this.cache.put(current.key, event.data);
    return true;
  }

  forget(model: AvatarEntry) {
    if (this.pending?.key === key(model)) this.pending = undefined;
    this.cache.remove(key(model));
  }

  cancel() { this.pending = undefined; }
  clear() {
    this.cancel();
    this.cache.clear();
  }
}

export function previewActions(preview: SelectionView | undefined, wearing: string, drawn: boolean, changed: boolean) {
  const ready = !!preview && drawn && !preview.model.unavailable;
  const active = !!preview && preview.model.slug === wearing && !preview.draft;
  const actions = preview?.model.actions ?? [];
  return {
    ready, active,
    use: canWear(preview?.model, wearing, ready),
    save: ready && actions.includes('apply') && (preview.draft || changed && actions.includes('map')),
    rename: !!preview && !preview.draft && actions.includes('rename'),
    remove: !!preview && !preview.draft && actions.includes('delete'),
    customize: ready && actions.includes('map'),
  };
}
