/**
 * Pure, DOM-free controller for the Look & Models live preview stage and
 * background offscreen thumbnail preloader.
 *
 * Replaces the fragile StageFace integration in settings.ts with:
 * - Immediate optimistic selection feedback + latest-wins click cancellation
 * - Monotonic loadId tracking with exact event matching and clean tab hide/show
 * - Sequential background thumbnail preloading (Starters -> Worn -> Your Models -> Local)
 *   that yields to live preview loads, caches by (slug, revision), and releases slots
 *
 * Pure TypeScript — zero Node, Electron, or DOM imports.
 */
import type { AvatarFormat } from '../../../engine/core/contract/avatars.ts';
import { isPortrait } from '../../../engine/lib/avatarGallery.ts';
import type { Appearance } from '../lib/appearance';
import type { SelectionView } from '../lib/models';
import type { LookModelItem, ModelThumbnailTarget } from '../lib/settingsModal';

export type PreviewStatus =
  | { phase: 'idle' }
  | { phase: 'selecting'; slug: string }
  | { phase: 'loading'; slug: string; loadId: number; fraction: number }
  | { phase: 'ready'; slug: string; loadId: number; renderer: string }
  | { phase: 'error'; slug: string; message: string };

export interface ThumbnailPrepResult {
  target: ModelThumbnailTarget | null;
  cached: string | null;
}

export interface ThumbnailReleasePayload {
  token?: string;
  slug?: string;
  revision?: string;
  data?: string | null;
}

export interface LookControllerIO {
  sendToStage(command: Record<string, unknown>): void;
  previewModel(slug: string): Promise<void>;
  prepareThumbnail(slug: string): Promise<ThumbnailPrepResult>;
  releaseThumbnail(payload: ThumbnailReleasePayload): Promise<void>;
  onStateChange(): void;
  onThumbnail(slug: string, revision: string, data: string): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface LookControllerState {
  status: PreviewStatus;
  /** The model slug the user most recently clicked, even before the main process replies. */
  selectedSlug: string | null;
  /** True while a live preview IPC selection is in flight. */
  selecting: boolean;
  /** Formats advertised by the stage iframe (`['vrm', 'pro2d']`). */
  formats: readonly AvatarFormat[];
  stageReady: boolean;
}

interface ActiveLoad {
  loadId: number;
  slug: string;
  revision: string;
  url: string | null;
  format: AvatarFormat;
  draft: boolean;
  portraitAsked: boolean;
}

interface ActiveThumbnailJob {
  slug: string;
  revision: string;
  token: string;
  timer: unknown;
}

const THUMBNAIL_TIMEOUT_MS = 25_000;
const MAX_SESSION_THUMB_FAILURES = 3;

function thumbKey(slug: string, revision: string): string {
  return `${slug}\u0000${revision}`;
}

function previewSignature(preview: SelectionView | null): string | null {
  if (!preview) return null;
  return JSON.stringify([
    preview.model.slug,
    preview.url,
    preview.asset.format,
    preview.asset.revision,
    preview.asset.mappingRevision,
    preview.asset.packaged,
    Boolean(preview.model.unavailable),
  ]);
}

function thumbnailPriority(model: LookModelItem, wearing: string): number {
  if (model.source === 'builtin' || model.source === 'starter') return 0;
  if (model.slug === wearing || model.wearing) return 1;
  if (model.source === 'generated' || model.source === 'uploaded') return 2;
  return 3;
}

export class LookPreviewController {
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private stageReady = false;
  private formats: AvatarFormat[] = [];
  private visible = false;
  private documentHidden = false;
  private frame: Appearance['frame'] = 'half';

  private status: PreviewStatus = { phase: 'idle' };
  private latestPreview: SelectionView | null = null;
  private activeSignature: string | null = null;
  private activeLoad: ActiveLoad | null = null;
  private nextLoadId = 0;

  private selectSeq = 0;
  private selectingSlug: string | null = null;
  private selectingPrevUrl: string | null | undefined = undefined;

  /** Local mirror of validated session thumbnails keyed by `slug\0revision`. */
  private readonly thumbnails = new Map<string, string>();
  /** Keys already tried in this pass (succeeded or failed/unavailable) so we never tight-loop. */
  private readonly attemptedThumbs = new Set<string>();
  /** Bounded per-session failure counter so transient failures can retry on re-entry without looping forever. */
  private readonly thumbFailureCounts = new Map<string, number>();
  /** Latest model catalog snapshot for thumbnail queue prioritization. */
  private catalog: LookModelItem[] = [];
  private wearingSlug = '';
  private preparingThumb = false;
  private activeThumb: ActiveThumbnailJob | null = null;
  private thumbEpoch = 0;
  private disposed = false;

  constructor(private readonly io: LookControllerIO) {
    this.setTimer = io.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = io.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  getState(): LookControllerState {
    const selectedSlug = this.selectingSlug ?? this.latestPreview?.model.slug ?? null;
    return {
      status: this.status,
      selectedSlug,
      selecting: this.selectingSlug !== null,
      formats: this.formats,
      stageReady: this.stageReady,
    };
  }

  getThumbnail(slug: string, revision: string): string | null {
    return this.thumbnails.get(thumbKey(slug, revision)) ?? null;
  }

  isThumbnailPending(slug: string, revision: string): boolean {
    const key = thumbKey(slug, revision);
    if (this.thumbnails.has(key)) return false;
    if (this.activeThumb && this.activeThumb.slug === slug && this.activeThumb.revision === revision) return true;
    if (this.attemptedThumbs.has(key)) return false;
    const item = this.catalog.find((m) => m.slug === slug && m.revision === revision);
    return Boolean(item && !item.unavailable);
  }

  onStageReady(formats: AvatarFormat[]): void {
    if (this.disposed) return;
    this.stageReady = true;
    this.formats = [...formats];
    this.io.sendToStage({ type: 'zoom', level: this.frame });
    this.syncStageLoad(true);
    this.io.onStateChange();
    this.pumpThumbnails();
  }

  setDocumentHidden(hidden: boolean): void {
    if (this.disposed || this.documentHidden === hidden) return;
    this.documentHidden = hidden;
    if (this.stageReady) {
      this.io.sendToStage({
        type: 'active',
        active: this.visible && !this.documentHidden && Boolean(this.latestPreview && !this.latestPreview.model.unavailable),
      });
    }
    if (!hidden) this.pumpThumbnails();
  }

  setFrame(frame: Appearance['frame']): void {
    this.frame = frame;
    if (this.stageReady) {
      this.io.sendToStage({ type: 'zoom', level: frame });
    }
  }

  /**
   * Sync the latest model list from a snapshot: ingests any thumbnails cached in the main
   * process and schedules background offscreen preloading for any missing ones.
   */
  syncModels(models: readonly LookModelItem[], wearing: string): void {
    if (this.disposed) return;
    this.catalog = [...models];
    this.wearingSlug = wearing;
    for (const model of models) {
      if (model.thumbnail && isPortrait(model.thumbnail)) {
        const key = thumbKey(model.slug, model.revision);
        if (this.thumbnails.get(key) !== model.thumbnail) {
          this.thumbnails.set(key, model.thumbnail);
          this.attemptedThumbs.add(key);
          this.io.onThumbnail(model.slug, model.revision, model.thumbnail);
        }
      }
    }
    this.pumpThumbnails();
  }

  /** Clear failed thumbnail attempts so Refresh can re-try any thumbnails that missed earlier. */
  retryMissingThumbnails(): void {
    if (this.disposed) return;
    for (const key of [...this.attemptedThumbs]) {
      if (!this.thumbnails.has(key)) this.attemptedThumbs.delete(key);
    }
    this.thumbFailureCounts.clear();
    this.pumpThumbnails();
  }

  /** Sync the latest preview selection, framing, and Look tab visibility. */
  syncPreview(preview: SelectionView | null, frame: Appearance['frame'], visible: boolean): void {
    if (this.disposed) return;
    const becameVisible = visible && !this.visible;
    const becameHidden = !visible && this.visible;
    this.frame = frame;
    this.visible = visible;
    this.latestPreview = preview;

    if (becameHidden && this.stageReady) {
      this.io.sendToStage({ type: 'active', active: false });
    }

    if (becameVisible) {
      for (const key of [...this.attemptedThumbs]) {
        if (!this.thumbnails.has(key) && (this.thumbFailureCounts.get(key) ?? 0) < MAX_SESSION_THUMB_FAILURES) {
          this.attemptedThumbs.delete(key);
        }
      }
    }

    // While the user just clicked a different model (or retried the same model with a stale URL)
    // and its preview IPC hasn't delivered the new selection yet, keep the optimistic "selecting" state.
    if (this.selectingSlug) {
      const sameSlug = preview?.model.slug === this.selectingSlug;
      const staleRetryUrl = sameSlug && this.selectingPrevUrl !== undefined && preview?.url === this.selectingPrevUrl;
      if (!sameSlug || staleRetryUrl) {
        this.io.onStateChange();
        return;
      }
      this.selectingSlug = null;
      this.selectingPrevUrl = undefined;
    }

    if (!preview) {
      this.activeSignature = null;
      this.activeLoad = null;
      this.status = { phase: 'idle' };
      if (this.stageReady) this.io.sendToStage({ type: 'active', active: false });
      this.io.onStateChange();
      this.pumpThumbnails();
      return;
    }

    if (preview.model.unavailable) {
      this.activeSignature = previewSignature(preview);
      this.activeLoad = null;
      this.status = { phase: 'error', slug: preview.model.slug, message: preview.model.unavailable };
      if (this.stageReady) this.io.sendToStage({ type: 'active', active: false });
      this.io.onStateChange();
      this.pumpThumbnails();
      return;
    }

    this.syncStageLoad(becameVisible);
    this.io.onStateChange();
    this.pumpThumbnails();
  }

  /** User clicked a model card: immediately highlight it and request its live preview. */
  requestSelect(slug: string, options: { force?: boolean } = {}): void {
    if (this.disposed || !slug) return;
    const alreadyReady =
      !options.force &&
      !this.selectingSlug &&
      this.latestPreview?.model.slug === slug &&
      this.status.phase === 'ready' &&
      this.activeLoad?.slug === slug;
    if (alreadyReady) return;

    const seq = ++this.selectSeq;
    const retryingSame = this.latestPreview?.model.slug === slug;
    this.selectingSlug = slug;
    this.selectingPrevUrl = retryingSame ? (this.latestPreview?.url ?? null) : undefined;
    this.activeSignature = null;
    this.activeLoad = null;
    this.status = { phase: 'selecting', slug };
    this.io.onStateChange();

    void this.io.previewModel(slug).then(
      () => {
        if (this.disposed || seq !== this.selectSeq) return;
        if (this.selectingSlug === slug) {
          this.selectingSlug = null;
          this.selectingPrevUrl = undefined;
          if (this.latestPreview?.model.slug === slug) {
            this.syncStageLoad(true);
          } else {
            this.status = {
              phase: 'error',
              slug,
              message: 'Could not open this model. Try again or choose another.',
            };
            this.pumpThumbnails();
          }
          this.io.onStateChange();
        }
      },
      (err) => {
        if (this.disposed || seq !== this.selectSeq) return;
        if (this.selectingSlug === slug) {
          this.selectingSlug = null;
          this.selectingPrevUrl = undefined;
          const message = err instanceof Error && err.message.trim()
            ? err.message.trim()
            : 'Could not open this model. Try again or choose another.';
          this.status = { phase: 'error', slug, message };
          this.io.onStateChange();
          this.pumpThumbnails();
        }
      },
    );
  }

  /** Retry the currently selected or previewed model cleanly. */
  retry(): void {
    if (this.disposed) return;
    const slug = this.selectingSlug ?? this.latestPreview?.model.slug;
    if (!slug) return;
    this.requestSelect(slug, { force: true });
  }

  /** Handle an event posted by the stage iframe. */
  onStageEvent(event: Record<string, unknown>): void {
    if (this.disposed) return;

    if (event.type === 'thumbnail') {
      const requestId = typeof event.requestId === 'string' ? event.requestId : '';
      const job = this.activeThumb;
      if (!job || job.token !== requestId) return;
      this.finishActiveThumbnail(job, typeof event.data === 'string' && isPortrait(event.data) ? event.data : null);
      return;
    }

    if (event.type === 'portrait') {
      const load = this.activeLoad;
      const loadId = typeof event.loadId === 'number' ? event.loadId : -1;
      if (load && load.loadId === loadId && typeof event.data === 'string' && isPortrait(event.data)) {
        this.recordPortrait(load.slug, load.revision, event.data, true);
      }
      return;
    }

    const load = this.activeLoad;
    if (!load) return;
    const loadId = typeof event.loadId === 'number' ? event.loadId : -1;
    if (loadId !== load.loadId) return;

    if (event.type === 'loading') {
      const fraction = typeof event.fraction === 'number' && Number.isFinite(event.fraction)
        ? Math.max(0, Math.min(1, event.fraction))
        : 0;
      if (this.status.phase !== 'ready') {
        this.status = { phase: 'loading', slug: load.slug, loadId: load.loadId, fraction };
        this.io.onStateChange();
      }
      return;
    }

    if (event.type === 'loaded') {
      const renderer = typeof event.renderer === 'string' ? event.renderer : load.format;
      this.status = { phase: 'ready', slug: load.slug, loadId: load.loadId, renderer };
      if (!load.draft && !load.portraitAsked && !this.thumbnails.has(thumbKey(load.slug, load.revision))) {
        load.portraitAsked = true;
        this.io.sendToStage({ type: 'portrait', loadId: load.loadId });
      }
      this.io.onStateChange();
      this.pumpThumbnails();
      return;
    }

    if (event.type === 'error') {
      const message = typeof event.message === 'string' && event.message.trim()
        ? event.message.trim()
        : 'Preview could not load. Your current look is unchanged.';
      // Clear activeSignature so clicking the same card or Retry always reloads cleanly.
      this.activeSignature = null;
      this.activeLoad = null;
      this.status = { phase: 'error', slug: load.slug, message };
      this.io.onStateChange();
      this.pumpThumbnails();
    }
  }

  /** Reset on mode change, account change, or sign-out. */
  reset(options: { clearCache?: boolean } = {}): void {
    this.selectSeq += 1;
    this.selectingSlug = null;
    this.selectingPrevUrl = undefined;
    this.latestPreview = null;
    this.activeSignature = null;
    this.activeLoad = null;
    this.status = { phase: 'idle' };
    this.thumbEpoch += 1;
    this.preparingThumb = false;
    if (this.activeThumb) {
      const stale = this.activeThumb;
      this.activeThumb = null;
      this.clearTimer(stale.timer);
      void this.io.releaseThumbnail({ token: stale.token }).catch(() => undefined);
    }
    this.attemptedThumbs.clear();
    this.thumbFailureCounts.clear();
    if (options.clearCache) this.thumbnails.clear();
    if (this.stageReady) this.io.sendToStage({ type: 'active', active: false });
    this.io.onStateChange();
  }

  dispose(): void {
    this.disposed = true;
    this.thumbEpoch += 1;
    this.selectSeq += 1;
    if (this.activeThumb) {
      this.clearTimer(this.activeThumb.timer);
      this.activeThumb = null;
    }
    this.thumbnails.clear();
    this.attemptedThumbs.clear();
    this.thumbFailureCounts.clear();
  }

  private isLivePreviewBusy(): boolean {
    return this.selectingSlug !== null || this.status.phase === 'selecting' || this.status.phase === 'loading';
  }

  private syncStageLoad(forceActivate: boolean): void {
    if (!this.stageReady || !this.visible) return;
    const preview = this.latestPreview;
    if (!preview || preview.model.unavailable) return;

    const sig = previewSignature(preview);
    const sameLoaded = sig !== null && sig === this.activeSignature && this.activeLoad !== null;
    if (sameLoaded) {
      if (forceActivate) {
        this.io.sendToStage({ type: 'zoom', level: this.frame });
        this.io.sendToStage({ type: 'active', active: !this.documentHidden });
      }
      return;
    }

    const loadId = ++this.nextLoadId;
    this.activeSignature = sig;
    this.activeLoad = {
      loadId,
      slug: preview.model.slug,
      revision: preview.asset.revision,
      url: preview.url,
      format: preview.asset.format,
      draft: preview.draft,
      portraitAsked: false,
    };
    this.status = { phase: 'loading', slug: preview.model.slug, loadId, fraction: 0 };

    this.io.sendToStage({ type: 'zoom', level: this.frame });
    this.io.sendToStage({ type: 'tuning', emotions: {}, ...preview.asset.tuning });
    this.io.sendToStage({ type: 'active', active: !this.documentHidden });
    this.io.sendToStage({
      type: 'load',
      loadId,
      url: preview.url,
      format: preview.asset.format,
      revision: preview.asset.revision,
      ...(preview.asset.packaged ? { packaged: true, mapping: preview.asset.mapping ?? null } : {}),
    });
  }

  private recordPortrait(slug: string, revision: string, data: string, persistToHost: boolean): void {
    const key = thumbKey(slug, revision);
    this.thumbnails.set(key, data);
    this.attemptedThumbs.add(key);
    this.thumbFailureCounts.delete(key);
    this.io.onThumbnail(slug, revision, data);
    if (persistToHost) {
      void this.io.releaseThumbnail({ slug, revision, data }).catch(() => undefined);
    }
  }

  private recordThumbnailFailure(key: string): void {
    this.attemptedThumbs.add(key);
    this.thumbFailureCounts.set(key, (this.thumbFailureCounts.get(key) ?? 0) + 1);
  }

  private nextThumbnailCandidate(): LookModelItem | null {
    const pending = this.catalog.filter((model) => {
      if (model.unavailable) return false;
      const key = thumbKey(model.slug, model.revision);
      return !this.thumbnails.has(key) && !this.attemptedThumbs.has(key);
    });
    if (pending.length === 0) return null;
    const liveLoad = this.activeLoad;
    const rank = (model: LookModelItem): number => {
      // Defer the currently loaded model while its live stage portrait is already in flight.
      if (
        liveLoad &&
        !liveLoad.draft &&
        liveLoad.portraitAsked &&
        liveLoad.slug === model.slug &&
        liveLoad.revision === model.revision
      ) {
        return 99;
      }
      return thumbnailPriority(model, this.wearingSlug);
    };
    pending.sort((a, b) => rank(a) - rank(b));
    return pending[0] ?? null;
  }

  private pumpThumbnails(): void {
    if (this.disposed || !this.stageReady || !this.visible || this.documentHidden) return;
    if (this.preparingThumb || this.activeThumb) return;
    if (this.isLivePreviewBusy()) return;

    const candidate = this.nextThumbnailCandidate();
    if (!candidate) return;

    const epoch = this.thumbEpoch;
    const key = thumbKey(candidate.slug, candidate.revision);
    this.preparingThumb = true;

    void this.io.prepareThumbnail(candidate.slug).then(
      (res) => {
        if (this.disposed || epoch !== this.thumbEpoch) {
          if (res.target?.token) {
            void this.io.releaseThumbnail({ token: res.target.token }).catch(() => undefined);
          }
          return;
        }
        this.preparingThumb = false;

        if (res.cached && isPortrait(res.cached)) {
          this.recordPortrait(candidate.slug, candidate.revision, res.cached, false);
          this.pumpThumbnails();
          return;
        }

        const target = res.target;
        if (!target) {
          this.recordThumbnailFailure(key);
          this.io.onStateChange();
          this.pumpThumbnails();
          return;
        }

        // If the Look tab closed or a live preview click started while awaiting prepareThumbnail,
        // release the slot cleanly without counting it as a failure so we retry cleanly later.
        if (!this.visible || this.documentHidden || this.isLivePreviewBusy()) {
          void this.io.releaseThumbnail({ token: target.token }).catch(() => undefined);
          return;
        }

        const targetKey = thumbKey(target.slug, target.revision);
        this.attemptedThumbs.add(key);
        this.attemptedThumbs.add(targetKey);

        const job: ActiveThumbnailJob = {
          slug: target.slug,
          revision: target.revision,
          token: target.token,
          timer: this.setTimer(() => {
            if (this.activeThumb === job) {
              this.finishActiveThumbnail(job, null);
            }
          }, THUMBNAIL_TIMEOUT_MS),
        };
        this.activeThumb = job;
        this.io.onStateChange();

        this.io.sendToStage({
          type: 'thumbnail',
          requestId: target.token,
          url: target.url,
          format: target.format,
          packaged: target.packaged,
        });
      },
      () => {
        if (this.disposed || epoch !== this.thumbEpoch) return;
        this.preparingThumb = false;
        this.recordThumbnailFailure(key);
        this.io.onStateChange();
        this.pumpThumbnails();
      },
    );
  }

  private finishActiveThumbnail(job: ActiveThumbnailJob, data: string | null): void {
    this.clearTimer(job.timer);
    if (this.activeThumb === job) this.activeThumb = null;
    const key = thumbKey(job.slug, job.revision);
    if (data && isPortrait(data)) {
      this.thumbnails.set(key, data);
      this.thumbFailureCounts.delete(key);
      this.io.onThumbnail(job.slug, job.revision, data);
    } else {
      this.recordThumbnailFailure(key);
    }
    void this.io.releaseThumbnail({
      token: job.token,
      slug: job.slug,
      revision: job.revision,
      data: data ?? null,
    }).catch(() => undefined);
    this.io.onStateChange();
    this.pumpThumbnails();
  }
}
