import { type LoadWord, type PageSaid, StageFace } from '../../../engine/lib/stageFace.ts';

import type { ModelView } from '../lib/ipc';
import type { AvatarFormat } from '../../../engine/core/contract/avatars.ts';

export type Drawing = 'loading' | 'ready' | 'failed';

/** The overlay must never show a stand-in under the selected character's name. */
export class OverlayFace {
  private face = new StageFace();
  private ready = false;
  private pendingMapping = false;
  private formats?: AvatarFormat[];
  private asset?: ModelView;
  private model: string | null | undefined;

  constructor(
    private readonly load: (word: LoadWord) => void,
    private readonly draw: (state: Drawing) => void,
    private readonly reloadPage: () => void,
    private readonly remap?: (word: Record<string, unknown>) => void,
    private readonly report?: (model: string | null, revision: number, expressions: unknown) => void,
  ) {}

  /** Undefined while reading the profile, null only for the bundled avatar. */
  select(model: string | null | undefined, asset?: ModelView): void {
    if (model === this.model && asset?.revision === this.asset?.revision) {
      if (JSON.stringify(asset?.tuning) !== JSON.stringify(this.asset?.tuning)) {
        this.remap?.({ type: 'tuning', emotions: {}, ...asset?.tuning });
      }
      if (asset && asset.mappingRevision !== this.asset?.mappingRevision) {
        if (this.face.getState().status.phase === 'ready') this.face.remap(asset.mapping);
        else this.pendingMapping = true;
      }
      this.asset = asset;
      return;
    }
    this.asset = asset;
    this.model = model;
    this.start();
  }

  retry(): void {
    if (this.face.getState().status.phase !== 'fallback') return;
    if (this.model === null) {
      // A failed built-in draw may leave a placeholder cached in the stage.
      this.ready = false;
      this.draw('loading');
      this.reloadPage();
    } else this.start();
  }

  pageReady(formats?: AvatarFormat[]): void {
    this.formats = formats;
    this.ready = true;
    this.start();
  }

  private start(): void {
    // A failure belongs to this load. A retry starts with a clean failure list.
    this.pendingMapping = false;
    this.face = new StageFace();
    this.draw('loading');
    if (this.model === undefined) return;
    this.report?.(this.model, this.asset?.mappingRevision ?? 0, []);
    const wanted = this.model === null ? { kind: 'builtIn' as const } : { kind: 'model' as const, url: this.model, ...this.asset };
    this.face.set({ wanted, list: null, inView: true });
    if (this.ready) this.face.page((word) => {
      // StageFace normally substitutes the bundled avatar on failure.
      if (word.url === this.model) {
        this.remap?.({ type: 'tuning', emotions: {}, ...this.asset?.tuning });
        this.load(word);
      }
    }, this.formats, (word) => this.remap?.({ ...word }));
    if (this.face.getState().status.phase === 'fallback') this.draw('failed');
  }

  said(event: PageSaid): void {
    this.face.said(event);
    const { status, chosen, model } = this.face.getState();
    if (chosen === undefined) return;
    if (status.phase === 'fallback') {
      this.report?.(chosen, this.asset?.mappingRevision ?? 0, []);
      this.draw('failed');
    } else if (status.phase === 'ready' && chosen === model) {
      if (this.pendingMapping) {
        this.pendingMapping = false;
        this.face.remap(this.asset?.mapping ?? null);
        return;
      }
      this.draw('ready');
      this.report?.(chosen, this.asset?.mappingRevision ?? 0, status.expressions);
    }
  }
}
