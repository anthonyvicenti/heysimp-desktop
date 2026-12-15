/**
 * A Models window is bound to the core and character it opened with.
 * File contents, upload IDs and network grants stay in the main process.
 */
import { randomUUID } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import path from 'node:path';

import { APPROVED_EXTRAS, isAvatarMapping } from '../../../engine/core/contract/avatarMapping.ts';
import {
  AVATAR_FORMATS, AVATAR_LIMITS, type AvatarDetail, type AvatarEntry, type AvatarFormat,
} from '../../../engine/core/contract/avatars.ts';
import {
  availableEntry, checkModelFile, type AvatarFile, type AvatarLibrary, ModelProblem, modelProblem,
} from '../../../engine/lib/avatarLibrary.ts';
import {
  type Character, type Core, expressionsOff, setAvatar, setExpressionsOff, wearers,
} from '../../shared/index.ts';
import type { ModelView } from '../lib/ipc';
import type { ModelsAction, ModelsView, SelectionView } from '../lib/models';
import { desktopCatalog, desktopTuning } from './avatarCatalog';
import { AvatarAssets } from './avatarAssets';
import type { ModelCleanup } from './modelCleanup';

interface ModelsDeps {
  core: Core;
  library: AvatarLibrary;
  characterId: string;
  current(): boolean;
  pick(): Promise<string | null>;
  confirm(model: string, wearers: string[]): Promise<boolean>;
  cleanup: ModelCleanup;
  changed(): void;
  applied?(character: Character, detail: AvatarDetail, tuning?: ModelView['tuning']): void;
  progress(phase: string): void;
}

export class Models {
  readonly assets = new AvatarAssets();
  private character?: Character;
  private formats: AvatarFormat[] = [];
  private imports: AvatarFormat[] = [];
  private disabled: string[] = [];
  private picked?: AvatarFile & { requestId: string };
  private draft = '';
  private selected?: SelectionView;
  private pending?: AbortController;

  constructor(private readonly deps: ModelsDeps) {}

  private entries(): AvatarEntry[] {
    return this.deps.library.getState().models.map((model) => availableEntry(model, this.formats));
  }

  private view(note?: string, error?: string): ModelsView {
    const picked = this.picked;
    return {
      character: this.character?.name ?? '',
      wearing: this.character?.avatar ?? '',
      disabled: this.disabled,
      entries: this.entries(),
      imports: this.imports.filter((format) => this.formats.includes(format)),
      ...(picked ? { picked: { name: picked.name, size: picked.size } } : {}),
      ...(this.selected ? { preview: this.selected } : {}),
      note, error,
    };
  }

  private preview(detail: AvatarDetail, same = false, tuning?: ModelView['tuning']): void {
    const { core, library } = this.deps;
    const model = availableEntry(detail, this.formats);
    const { format, revision, mappingRevision } = model;
    const packaged = model.source === 'uploaded';
    const url = same && this.selected ? this.selected.url : packaged
      ? this.assets.selectUpload(model, (entry, signal) => library.access(entry, signal))
      : this.assets.select(core.worker, model.slug, model);
    this.selected = {
      model, url, draft: !!this.draft,
      asset: { format, revision, mappingRevision, packaged, mapping: detail.mapping ?? null, tuning },
    };
  }

  close(): void {
    this.pending?.abort();
    this.assets.clear();
    this.picked = undefined;
    this.selected = undefined;
    if (this.draft) void this.deps.library.cancel(this.draft).catch(() => {});
    this.draft = '';
  }

  async act(action: ModelsAction): Promise<ModelsView | null> {
    const { current, library, core, characterId, changed, progress } = this.deps;
    if (!current() || !action || typeof action !== 'object') return null;
    if (this.pending && action.type !== 'cancel') return null;
    if (action.type === 'cancel') this.pending?.abort();
    const operation = this.pending = new AbortController();
    const signal = AbortSignal.any([operation.signal, AbortSignal.timeout(action.type === 'upload' ? 120_000 : 30_000)]);
    const active = () => current() && !operation.signal.aborted;
    try {
      if (action.type === 'list') {
        this.formats = AVATAR_FORMATS.filter((f) => Array.isArray(action.formats) && action.formats.includes(f));
        const [character, disabled, catalog] = await Promise.all([
          core.store.getCharacter(characterId), expressionsOff(core.store, characterId), desktopCatalog(core, library, signal),
        ]);
        if (!active() || !character) return null;
        this.imports = catalog.imports;
        this.character = character;
        this.disabled = disabled;
        return this.view();
      }
      if (!this.character) return null;
      if (action.type === 'cancel') {
        const draft = this.draft;
        this.draft = '';
        this.picked = undefined;
        this.selected = undefined;
        this.assets.clear();
        if (draft) await library.cancel(draft);
        return this.view();
      }
      if (action.type === 'pick') {
        if (this.draft) return null;
        const file = await this.deps.pick();
        if (!active() || !file) return this.view();
        const body = await openAsBlob(file);
        const name = path.basename(file);
        const size = body.size;
        const kind = checkModelFile({ name, size });
        const imports = this.view().imports;
        if (!imports.some((f) => kind === 'zip' ? f !== 'vrm' : f === 'vrm')) {
          throw new ModelProblem('New uploads for this format are unavailable.');
        }
        if (!active()) return null;
        this.assets.clear();
        this.selected = undefined;
        this.picked = { name, size, body, requestId: randomUUID() };
        return this.view();
      }
      if (action.type === 'upload' && action.permitted === true && this.picked && !this.draft) {
        const file = this.picked;
        const result = await library.upload(file, file.requestId, (phase) => {
          if (active()) progress(phase);
        }, signal);
        if (!active()) return null;
        if (!result.model || (result.state !== 'valid' && result.state !== 'saved')) {
          if (result.state === 'failed') {
            file.requestId = randomUUID();
            await library.cancel(result.id).catch(() => {});
          }
          throw new ModelProblem(result.error || 'Validation is still in progress. Retry in a moment.');
        }
        this.picked = undefined;
        this.draft = result.state === 'saved' ? '' : result.id;
        this.preview(result.model);
        return this.view();
      }
      if (action.type === 'preview' && !this.draft && !this.picked) {
        const model = this.entries().find((entry) => entry.slug === action.slug);
        if (!model) return null;
        const detail = model.source === 'uploaded' ? await library.detail(model.slug, signal) : model;
        const tuning = await desktopTuning(core, detail, signal);
        if (!active()) return null;
        this.preview(detail, false, tuning);
        return this.view();
      }
      const selected = this.selected;
      if (!selected) return null;
      const { slug, revision, actions, mappingRevision } = selected.model;
      if (action.type === 'delete' && actions.includes('delete') && !this.draft) {
        const people = await wearers(core.store, slug);
        const labels = people.map((person) => person.name + (person.archivedAt ? ' (archived)' : ''));
        if (!active() || !await this.deps.confirm(selected.model.name, labels) || !active()) return this.view();
        try {
          await this.deps.cleanup.retire(core, library, slug);
        } catch {
          throw new ModelProblem('Cleanup is incomplete. Retry deletion or sign in again to resume.');
        }
        this.assets.clear();
        this.selected = undefined;
        const currentCharacter = await core.store.getCharacter(characterId);
        if (!active()) return null;
        if (currentCharacter) this.character = currentCharacter;
        changed();
        return this.view('Model deleted.');
      }
      if (action.type === 'rename' && actions.includes('rename') && !this.draft) {
        const name = typeof action.name === 'string' ? action.name.trim() : '';
        if (!name || name.length > AVATAR_LIMITS.name) throw new ModelProblem('Choose a name of 1–64 characters.');
        const detail = await library.update(slug, { revision, name });
        if (!active()) return null;
        this.preview(detail, true);
        return this.view('Model renamed.');
      }
      if (action.type === 'extras' && actions.includes('map') && Array.isArray(action.off) && !this.draft) {
        const allowed = Object.keys(APPROVED_EXTRAS);
        const off = [
          ...this.disabled.filter((id) => !allowed.includes(id)),
          ...allowed.filter((id) => action.off.includes(id)),
        ];
        const disabled = await setExpressionsOff(core.store, characterId, off);
        if (!active() || !disabled) return null;
        this.disabled = disabled;
        changed();
        return this.view('Expressions updated for ' + this.character.name + '.');
      }
      if ((action.type === 'save' || action.type === 'use') && actions.includes('apply')) {
        const mapping = action.mapping;
        if (mapping && (!actions.includes('map') || !isAvatarMapping(mapping))) return null;
        if (this.draft) {
          const detail = await library.save(this.draft, mapping);
          if (!active()) return null;
          this.draft = '';
          this.preview(detail, true);
        } else if (mapping) {
          const detail = await library.update(slug, { revision, expectedMappingRevision: mappingRevision, mapping });
          if (!active()) return null;
          this.preview(detail, true);
          changed();
        }
        if (action.type === 'save') return this.view('Saved to your library.');
        const saved = await setAvatar(core.store, characterId, slug);
        if (!active()) return null;
        if (saved?.avatar !== slug) throw new ModelProblem('Could not apply this model. Retry without uploading again.');
        this.character = saved;
        if (this.deps.applied && this.selected) {
          const { asset, model } = this.selected;
          this.deps.applied(saved, { ...model, mapping: asset.mapping }, asset.tuning);
        } else changed();
        return this.view('Applied to ' + saved.name + '. The overlay changes when speech and calls finish.');
      }
      return null;
    } catch (error) {
      if (!active()) return null;
      return this.view(undefined, modelProblem(error, 'Could not finish. Please try again.'));
    } finally {
      if (this.pending === operation) this.pending = undefined;
    }
  }
}
