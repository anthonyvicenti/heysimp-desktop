/**
 * Which character a stage shows: the one owner of that choice, for the phone,
 * the website and the desktop.
 *
 * A screen says what it wants on its stage (`set`): the character built into
 * the page, a model at an address, or a character's avatar by its name, whose
 * address only the Worker's list knows. The page says when it can be told
 * (`page`) and what became of what it was told (`said`). From those, in
 * whatever order they arrive, this decides the one thing the page is ever
 * told about a character: a `load`, once for each choice.
 *
 * - An avatar whose address is being asked for is waited for: nothing is
 *   drawn in its place, so the built-in character (megabytes) is not read
 *   only to be replaced a moment later. A character already on stage stays
 *   there meanwhile. If the list has not answered after `STAND_IN_AFTER_MS`
 *   and the stage is still empty, the built-in one stands in until it does.
 * - The list answers without the avatar, or cannot be had: the built-in one.
 * - The page could not draw a model: the built-in one in its place, the
 *   failure kept as the status, and that address not tried again here.
 * - Out of view, a stage keeps what it shows and nothing is asked; what was
 *   chosen meanwhile is shown when the screen is back.
 * - A page that starts again (its process was killed) is told again.
 *
 * The page does the rest (avatar/loads.ts): told twice of the same character,
 * it starts nothing. No timer, cache or fallback about which character to
 * show lives anywhere else.
 *
 * Platform-free. Only the shared contracts are needed, so the desktop's
 * overlay page runs this very file. Timers
 * are handed in for tests.
 */
import { APPROVED_EXTRAS, isAvatarMapping, isAvatarRig } from '../core/contract/avatarMapping.ts';
import { isUploadSlug, type AvatarFormat, type AvatarMapping, type AvatarRig } from '../core/contract/avatars.ts';
import type { LoadIdentity, RendererKind, StageExpression, StageLoad } from '../avatar/drawn.ts';

/** The Worker's avatar list as a stage needs it: each avatar's name (slug) to where its model is. */
export type AvatarUrls = ReadonlyMap<string, string>;

/** How long an empty stage waits for an avatar's address before the built-in character stands in. */
export const STAND_IN_AFTER_MS = 4000;

/** What a screen wants on its stage. */
export type Wanted =
  /** Not known yet (who is on screen is still being read): nothing is drawn. */
  | { kind: 'unknown' }
  /** The character built into the page. */
  | { kind: 'builtIn' }
  /** A model at an address already known: a build just finished, a version picked, a test model. */
  | ({ kind: 'model' } & FaceModel)
  /** A character's avatar by its name; the list says where it is. */
  | { kind: 'avatar'; slug: string };

/** The Worker's avatar list, as far as a stage needs it. */
export interface FaceModel {
  url: string;
  format?: AvatarFormat;
  revision?: string;
  packaged?: boolean;
  mapping?: AvatarMapping | null;
  mappingRevision?: number;
  /** Request access only after a compatible page is ready. The grant is never cached. */
  readMapping?: (signal: AbortSignal) => Promise<AvatarMapping | null>;
  prepare?: (signal: AbortSignal) => Promise<{ url: string; grant: string; mapping?: AvatarMapping | null }>;
}

export interface FaceList {
  /** What is known now, without asking. Null: nothing. */
  current(): AvatarUrls | null;
  model?(slug: string): FaceModel | null;
  /** Ask, for an avatar it should have. Answers with what is known then; null or a throw when it could not be had. */
  ask(slug: string, force?: boolean): Promise<AvatarUrls | null>;
}

export interface FaceInputs {
  wanted: Wanted;
  /** Null: there is no list to ask (the desktop, nobody signed in). */
  list: FaceList | null;
  /** False while the screen is behind another. */
  inView: boolean;
}

export type FaceStatus =
  | { phase: 'starting' }
  | { phase: 'loading'; fraction: number }
  /** `expressions`: the extra expressions of the character now on screen (none for most). */
  | {
      phase: 'ready';
      renderer: RendererKind;
      expressions: StageExpression[];
      rig?: AvatarRig;
      mapping?: AvatarMapping;
      /** A 2D model's own chest bounce (1 without one); absent for others. */
      breastBounce?: number;
    }
  /** The model could not be drawn; the stand-in character is showing instead. */
  | { phase: 'fallback'; message: string };

/** What the page reports about the character it was asked for (avatar/protocol.ts). */
export type PageSaid = LoadIdentity & (
  | { type: 'loading'; fraction: number }
  | { type: 'loaded'; url?: string | null; renderer: RendererKind; rig?: AvatarRig; mapping?: AvatarMapping; expressions?: StageExpression[]; breastBounce?: number }
  | { type: 'error'; message: string; url?: string | null });

/** The one word the page is told about which character to show. */
export type LoadWord = StageLoad;

export interface FaceState {
  /**
   * The address of what the screen chose: null for the built-in character,
   * undefined while it is not known yet. It stays the one chosen when that
   * would not draw and the built-in character stands in.
   */
  chosen: string | null | undefined;
  /** What the stage shows or is fetching: an address, null for the built-in character, undefined while nothing is decided. */
  model: string | null | undefined;
  status: FaceStatus;
}

export interface FaceDeps {
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

const STARTING: FaceStatus = { phase: 'starting' };

function sameWanted(a: Wanted, b: Wanted): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'model' && b.kind === 'model') return a.url === b.url && a.revision === b.revision &&
    a.format === b.format && a.mappingRevision === b.mappingRevision;
  if (a.kind === 'avatar' && b.kind === 'avatar') return a.slug === b.slug;
  return true;
}

function sameStatus(a: FaceStatus, b: FaceStatus): boolean {
  if (a === b) return true;
  if (a.phase === 'loading' && b.phase === 'loading') return a.fraction === b.fraction;
  if (a.phase === 'fallback' && b.phase === 'fallback') return a.message === b.message;
  return a.phase === 'starting' && b.phase === 'starting';
}

type Remap = (word: { type: 'mapping'; loadId: number; mapping: AvatarMapping | null }) => void;
let nextLoad = 0;

export class StageFace {
  private formats?: readonly AvatarFormat[];
  private sendMapping?: Remap;
  private loadId = 0;
  private activeModel: FaceModel | null = null;
  private target: FaceModel | null = null;
  private delivery: AbortController | null = null;
  private sentUrl?: string | null;
  private pendingMapping?: AvatarMapping | null;
  private holding = false;
  supportedFormats = () => this.formats;

  /** A portrait must always belong to the loaded selection, even across rapid taps. */
  portraitTarget() {
    if (this.state.status.phase !== 'ready' || this.told === undefined || this.model !== this.chosen) return null;
    return { loadId: this.loadId, model: this.told, revision: this.revision() };
  }
  private deferred?: FaceInputs;

  /** Keep a speaking character on stage. Only the latest choice is needed at idle. */
  hold(active: boolean): void {
    this.holding = active;
    if (!active && this.deferred) {
      const latest = this.deferred;
      this.deferred = undefined;
      this.set(latest);
    }
  }

  retry(): void {
    this.failed.clear();
    this.forgetPage();
    this.look(true);
    this.decide();
  }

  remap(mapping: AvatarMapping | null): void {
    if (!this.told || !this.loadId || !this.sendMapping) return;
    // The stage cannot apply an edit until the new rig is attached.
    if (!this.drawn) this.pendingMapping = mapping;
    else this.sendMapping({ type: 'mapping', loadId: this.loadId, mapping });
  }

  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  private wanted: Wanted = { kind: 'unknown' };
  private list: FaceList | null = null;
  private inView = true;

  /** What the list said when last asked for the avatar wanted. */
  private urls: AvatarUrls | null = null;
  /** The ask for the avatar wanted has answered or failed, or there was nothing to ask. */
  private settled = true;
  /** Counts asks, so an answer to an earlier one is known for what it is. */
  private asks = 0;
  /** Addresses the page could not draw, and what it said of each. */
  private readonly failed = new Map<string, string>();
  /** The wait for an address, while the stage is empty. */
  private wait: unknown = null;
  /** That wait ran out: the built-in character stands in. */
  private waited = false;

  /** How to tell the page; null while it cannot be told. */
  private tellPage: ((word: LoadWord) => void) | null = null;
  /** What this page was last told. Undefined: nothing since it could be told. */
  private told: string | null | undefined = undefined;
  /** The address of what is wanted, as far as it is known. */
  private chosen: string | null | undefined = undefined;
  /** What the stage is to show. Undefined: nothing decided yet. */
  private model: string | null | undefined = undefined;
  /** Why the built-in character is there in place of the one wanted. */
  private note: string | null = null;
  /** The character the page was told of is on stage: what it said of her. */
  private drawn: FaceStatus | null = null;
  private fraction: number | null = null;
  /** The character the page was told of could not be drawn, and there is no other to try. */
  private broke: string | null = null;

  private state: FaceState = { chosen: undefined, model: undefined, status: STARTING };
  private readonly listeners = new Set<() => void>();

  constructor(deps: FaceDeps = {}) {
    this.setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  getState = (): FaceState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** What the screen wants, where addresses come from, and whether the screen is in view: all at once, so no order between them matters. */
  set(inputs: FaceInputs): void {
    if (this.holding && this.drawn && inputs.wanted.kind !== 'unknown') {
      this.deferred = inputs;
      return;
    }
    this.deferred = undefined;
    const another = !sameWanted(inputs.wanted, this.wanted);
    const otherList = inputs.list !== this.list;
    const back = inputs.inView && !this.inView;
    this.wanted = inputs.wanted;
    this.list = inputs.list;
    this.inView = inputs.inView;
    if (another || otherList || back) {
      this.stopWaiting();
      this.waited = false;
      this.look();
    }
    this.decide();
  }

  /** The page can be told (it said `ready`, for the first time or after starting again), or with null no longer can. */
  page(tell: ((word: LoadWord) => void) | null, formats?: readonly AvatarFormat[], sendMapping?: Remap): void {
    const formatsChanged = this.formats !== formats;
    this.formats = formats;
    this.sendMapping = sendMapping;
    this.tellPage = tell;
    this.forgetPage();
    this.tell();
    this.publish(formatsChanged);
  }

  /** What the page reported. */
  said(event: PageSaid): void {
    if (this.told === undefined) return; // Nothing was asked of this page: not an answer to us.
    if ((this.formats || event.loadId !== undefined) && event.loadId !== this.loadId) return;
    const format = this.activeModel?.format ?? 'pro2d';
    if (event.format !== undefined && event.format !== format) return;
    if (event.revision !== undefined && event.revision !== this.revision()) return;
    if (event.type === 'loading') {
      if (!Number.isFinite(event.fraction) || event.fraction < 0 || event.fraction > 1) return;
      if (!this.drawn) this.fraction = event.fraction;
    } else {
      // About a character asked for earlier and since replaced: no longer news.
      if (event.url !== undefined && event.url !== this.sentUrl) return;
      if (event.type === 'loaded') {
        const rendererOk = event.renderer === format || (this.sentUrl === null && event.renderer === 'placeholder');
        if ((this.formats && !rendererOk) ||
            (event.rig !== undefined && !isAvatarRig(event.rig)) ||
            (event.mapping !== undefined && !isAvatarMapping(event.mapping))) {
          this.failedLoad('This stage could not verify the selected model.');
          return;
        }
        this.fraction = null;
        this.drawn = {
          phase: 'ready',
          renderer: event.renderer,
          expressions: this.activeModel?.packaged
            ? Object.entries(APPROVED_EXTRAS).filter(([id]) => event.mapping?.rows[id]?.targets.some((t) => t.weight !== 0) &&
                event.expressions?.some((e) => e.id === id)).map(([id, label]) => ({ id, label }))
            : event.expressions ?? [],
          ...(event.rig ? { rig: event.rig } : {}),
          ...(event.mapping ? { mapping: event.mapping } : {}),
          ...(event.breastBounce !== undefined ? { breastBounce: event.breastBounce } : {}),
        };
        if (this.pendingMapping !== undefined) {
          const mapping = this.pendingMapping;
          this.pendingMapping = undefined;
          this.remap(mapping);
        }
      } else {
        this.failedLoad(event.message);
        return;
      }
    }
    this.publish();
  }

  /** Start over on what the list knows of the avatar wanted, and ask it. */
  private look(force = false): void {
    this.asks += 1; // An answer still on its way was to an earlier question.
    const { wanted, list } = this;
    this.urls = list?.current() ?? null;
    this.settled = true;
    if (wanted.kind !== 'avatar' || !list) return;
    this.settled = false;
    if (!this.inView) return; // Asked when the screen is back.
    void this.ask(list, wanted.slug, this.asks, force);
  }

  private async ask(list: FaceList, slug: string, ask: number, force: boolean): Promise<void> {
    let urls: AvatarUrls | null;
    try {
      urls = await list.ask(slug, force);
    } catch {
      urls = list.current();
    }
    if (ask !== this.asks) return;
    this.urls = urls;
    this.settled = true;
    this.decide();
  }

  /** The address of what is wanted: null for the built-in character, undefined while it is still being asked for. */
  private address(): string | null | undefined {
    const { wanted } = this;
    if (wanted.kind === 'unknown') return undefined;
    if (wanted.kind === 'builtIn') return null;
    if (wanted.kind === 'model') return wanted.url;
    return this.list?.model?.(wanted.slug)?.url ?? this.urls?.get(wanted.slug) ?? (this.settled ? null : undefined);
  }

  private decide(): void {
    if (this.inView) {
      const chosen = this.address();
      this.chosen = chosen;
      if (chosen !== undefined) {
        this.stopWaiting();
        // One the page could not draw is not tried again here: the built-in character in its place.
        const spec = this.wanted.kind === 'model' ? this.wanted
          : this.wanted.kind === 'avatar' ? this.list?.model?.(this.wanted.slug) : null;
        const missing = chosen === null && this.wanted.kind === 'avatar' && isUploadSlug(this.wanted.slug);
        const failure = missing ? 'Your private model is unavailable.' :
          chosen === null ? undefined : this.failed.get(this.key(chosen, spec));
        this.model = failure === undefined ? chosen : null;
        this.target = this.model ? spec ?? { url: this.model } : null;
        this.note = failure ?? null;
      } else if (this.model === undefined && this.wanted.kind === 'avatar') {
        // An empty stage, and an address on its way: wait for it, though not for ever.
        if (this.waited) this.model = null;
        else this.wait ??= this.setTimer(this.waitedOut, STAND_IN_AFTER_MS);
      }
    }
    this.tell();
    this.publish();
  }

  private readonly waitedOut = (): void => {
    this.wait = null;
    this.waited = true;
    this.decide();
  };

  private stopWaiting(): void {
    if (this.wait === null) return;
    this.clearTimer(this.wait);
    this.wait = null;
  }

  /** The page is told what to show, when it can be told and has not been told just that. */
  private key(url: string, spec?: FaceModel | null): string {
    return JSON.stringify([url, spec?.format ?? 'pro2d', spec?.revision]);
  }

  private failedLoad(message: string): void {
    if (this.told) {
      if (this.failed.size >= 64) this.failed.clear();
      this.failed.set(this.key(this.told, this.activeModel), message);
      this.decide();
    } else {
      this.broke = message;
      this.publish();
    }
  }

  private revision() {
    return this.activeModel?.revision ?? this.told ?? 'bundled';
  }

  private tell(): void {
    const { model, target, tellPage } = this;
    if (!tellPage || model === undefined) return;
    if (model === this.told && (!model || this.key(model, target) === this.key(model, this.activeModel))) {
      if (target && target.mappingRevision !== this.activeModel?.mappingRevision) {
        this.activeModel = target;
        if (target.prepare) void this.prepare(target, this.sentUrl !== undefined);
        else this.remap(target.mapping ?? null);
      }
      return;
    }
    this.forgetPage();
    this.told = model;
    this.activeModel = target;
    this.loadId = ++nextLoad;
    const format = target?.format ?? 'pro2d';
    if (model && this.formats && !this.formats.includes(format)) {
      this.failedLoad('This version cannot display that model format.');
      return;
    }
    if (target?.prepare) void this.prepare(target, false);
    else this.deliver(model, target?.mapping);
  }

  private async prepare(spec: FaceModel, remap: boolean) {
    this.delivery?.abort();
    const operation = new AbortController();
    this.delivery = operation;
    try {
      if (remap && spec.readMapping) {
        const mapping = await spec.readMapping(operation.signal);
        if (!operation.signal.aborted) this.remap(mapping);
        return;
      }
      const ready = await spec.prepare!(operation.signal);
      if (operation.signal.aborted) return;
      if (remap) this.remap(ready.mapping ?? null);
      else this.deliver(ready.url, ready.mapping, ready.grant);
    } catch {
      if (!operation.signal.aborted) this.failedLoad('Could not open this private model.');
    }
  }

  private deliver(url: string | null, mapping?: AvatarMapping | null, grant?: string): void {
    this.sentUrl = url;
    const spec = this.activeModel;
    this.tellPage?.({
      type: 'load', url, format: spec?.format ?? 'pro2d', loadId: this.loadId, revision: this.revision(),
      ...(spec?.packaged ? { packaged: true, mapping: mapping ?? null } : {}),
      ...(grant ? { grant } : {}),
    });
  }

  /** What was known of the page's character is no longer so: it was told of another, or is another page. */
  private forgetPage(): void {
    this.delivery?.abort();
    this.delivery = null;
    this.activeModel = null;
    this.pendingMapping = undefined;
    this.sentUrl = undefined;
    this.told = undefined;
    this.drawn = null;
    this.fraction = null;
    this.broke = null;
  }

  private statusNow(): FaceStatus {
    if (this.told === undefined) return STARTING;
    if (this.broke !== null) return { phase: 'fallback', message: this.broke };
    if (this.told === null && this.note !== null) return { phase: 'fallback', message: this.note };
    if (this.drawn) return this.drawn;
    return this.fraction === null ? STARTING : { phase: 'loading', fraction: this.fraction };
  }

  private publish(formatsChanged = false): void {
    const next = this.statusNow();
    const status = sameStatus(next, this.state.status) ? this.state.status : next;
    if (!formatsChanged && status === this.state.status && this.model === this.state.model && this.chosen === this.state.chosen) return;
    this.state = { chosen: this.chosen, model: this.model, status };
    for (const listener of [...this.listeners]) listener();
  }
}
