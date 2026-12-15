/**
 * One connection to the Agent Hub, the same on the phone, the website and
 * the desktop: what the hub holds for this person (their computer's
 * sessions, waiting asks, updates, tasks, alert settings, quiet notes), kept
 * current, and what they do about it (answer, dismiss, send a task).
 *
 * It loads everything once (`GET /v1/state`) and then follows the hub's
 * WebSocket frames (lib/agentHubLive.ts). Whatever arrives (a full answer, a
 * frame, the answer to something done here) is handed to lib/hubState.ts,
 * which alone decides what is kept: the hub numbers every write, and the
 * newer wins whatever order things came in. A full reload runs every 5 minutes
 * while the socket is open, for changes that send no frame; without a
 * socket, every 5s while a task runs, 15s while anything is listed, 60s
 * otherwise. Nothing runs while the app is not in front: the phone closes
 * the socket in the background and reloads on coming back. The desktop is
 * always in front.
 *
 * When the hub turns the account away (not signed in for it, not invited),
 * the reloads and the socket pause, so someone not invited makes no repeat
 * requests. One reload is tried every 10 minutes, and one that works lifts
 * the pause: an invitation given later is noticed without restarting.
 *
 * No React and no platform here. The phone reads it with
 * useSyncExternalStore (providers/AgentHubProvider.tsx); the desktop follows
 * it from its main process (desktop/src/main/companion.ts).
 */
import { AgentHubApi, type AgentPrefs, type AgentPrefsPatch, type AgentTask, isTurnedAway } from './agentHub.ts';
import {
  type ActivityFrame,
  HubLink,
  type HubSnapshot,
  IDLE_THRESHOLD_SECONDS,
  MAX_ASKS,
  MAX_EVENTS,
  nextRefreshDelay,
  type SocketFactory,
} from './agentHubLive.ts';
import { carriedOver, EMPTY_HUB_SNAPSHOT, type HubChange, reconcile } from './hubState.ts';
import { StateHolder } from './stateHolder.ts';

export { EMPTY_HUB_SNAPSHOT };

/** While the hub turns the account away, one reload is tried this often. */
export const PAUSED_RETRY_MS = 10 * 60_000;
/** A reload this recent has already caught up when the socket comes back. */
export const CATCH_UP_AFTER_MS = 2_000;
/** The hub takes a screen for in use until it has been idle this long: the number it counts with. */
export const HUB_IDLE_SECONDS = IDLE_THRESHOLD_SECONDS;
/** Asks put away on this screen that are remembered; the hub lists at most MAX_ASKS. */
export const MAX_DISMISSED_ASKS = 2 * MAX_ASKS;

export interface HubSessionState {
  /** The hub answered the last reload, or its socket is open. */
  connected: boolean;
  /** The hub has answered a full load at least once (what is listed is its state, not empty). */
  loaded: boolean;
  /** The socket is open: changes arrive as they happen. */
  live: boolean;
  /** The hub turned the account away: the reloads and the socket wait. */
  paused: boolean;
  snapshot: HubSnapshot;
  /** Asks put away on this screen (they still wait on the hub). */
  dismissedAskIds: ReadonlySet<string>;
}

/** Who a task goes to (any session of an assistant, one session, or whoever is free), and the request it is. */
export interface DispatchTarget {
  targetAgent?: string;
  targetSessionId?: string;
  /**
   * The request's own id (lib/pcSends.ts makes it, and nothing else does).
   * The hub makes one task for it however often it arrives: sent again, it
   * answers with the task it made.
   */
  clientId: string;
}

export interface HubSessionOptions {
  baseUrl: string;
  screen: 'phone' | 'web' | 'desktop';
  getToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  /** Whether the app is in front as this starts. Left out: it is. */
  inFront?: boolean;
  /**
   * What the connection this one replaces held (a new sign-in token, another
   * hub address), so what is on screen stays until this one has loaded.
   */
  initial?: Partial<Pick<HubSessionState, 'connected' | 'loaded' | 'snapshot' | 'dismissedAskIds'>>;
  socketFactory?: SocketFactory | null;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export class HubSession {
  /** The hub's routes themselves, for the screens that call others (tokens, webhooks, device sign-in). */
  readonly api: AgentHubApi;
  private readonly held: StateHolder<HubSessionState>;
  private readonly link: HubLink;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private timer: unknown = null;
  private running = false;
  private inFront: boolean;
  /** Goes up at each start and stop: an answer from before is not used. */
  private generation = 0;
  private lastRefreshAt = 0;
  /** The reload on its way, if one is. */
  private reloading: Promise<void> | null = null;
  /** A reload was asked for while one was on its way: one more follows it. */
  private again = false;
  /** What left the lists since the hub's last full answer, and at what revision (lib/hubState.ts). */
  private gone: ReadonlyMap<string, number> = new Map();
  /** Seconds since this device was last used, as last reported. Null until it has been. */
  private idleSeconds: number | null = null;
  /** What the hub has been told over this socket: in use, or idle. Null when nothing yet. */
  private toldActive: boolean | null = null;

  constructor(options: HubSessionOptions) {
    this.api = new AgentHubApi({
      baseUrl: options.baseUrl,
      getToken: options.getToken,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.inFront = options.inFront ?? true;
    this.held = new StateHolder<HubSessionState>({
      connected: options.initial?.connected ?? false,
      loaded: options.initial?.loaded ?? false,
      live: false,
      paused: false,
      snapshot: options.initial?.snapshot ? carriedOver(options.initial.snapshot) : EMPTY_HUB_SNAPSHOT,
      dismissedAskIds: options.initial?.dismissedAskIds ?? new Set<string>(),
    });
    this.link = new HubLink({
      baseUrl: this.api.baseUrl,
      screen: options.screen,
      getToken: options.getToken,
      shouldRun: () => !this.held.get().paused,
      onFrame: (frame) => {
        this.take(frame);
        // Which sessions are online is worked out by the hub: ask it again.
        if (frame.type === 'agents_changed') void this.refresh();
      },
      onLive: (live) => {
        // A new socket knows nothing of how long this device has been idle.
        this.toldActive = null;
        if (live) {
          this.held.set({ live: true, connected: true });
          this.tellActivity();
          // Catch up on anything missed while the socket was down.
          if (this.now() - this.lastRefreshAt > CATCH_UP_AFTER_MS) void this.refresh();
        } else {
          this.held.set({ live: false });
        }
        this.schedule();
      },
      ...(options.socketFactory !== undefined ? { socketFactory: options.socketFactory } : {}),
      setTimer: this.setTimer,
      clearTimer: this.clearTimer,
    });
  }

  readonly getState = (): HubSessionState => this.held.get();
  readonly subscribe = (listener: () => void): (() => void) => this.held.subscribe(listener);

  /** Loads what the hub holds and follows it from here on. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.generation += 1;
    this.held.set({ paused: false });
    void this.refresh().finally(() => this.schedule());
    if (this.inFront) this.link.start();
  }

  /** Lets go of the socket and every timer. What was held stays readable; `start` begins again. */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.generation += 1;
    // A reload still on its way delivers nothing: the next start begins its own.
    this.reloading = null;
    this.again = false;
    this.schedule();
    this.link.stop();
    this.held.set({ live: false });
  }

  /**
   * The phone says when the app goes behind another and comes back: behind,
   * the socket closes and nothing is reloaded; back in front, it opens again
   * and everything is loaded afresh.
   */
  setInFront(inFront: boolean): void {
    if (inFront === this.inFront) return;
    this.inFront = inFront;
    if (!this.running) return;
    if (inFront) {
      this.link.start();
      void this.refresh().finally(() => this.schedule());
    } else {
      this.link.stop();
      this.schedule();
    }
  }

  /**
   * Loads everything again now. Never rejects: a hub out of reach shows as not connected.
   *
   * One reload at a time: asked for while one is on its way, it is that one
   * and one more after it (the one on its way may have been read before
   * whatever this one is asked for).
   */
  refresh(): Promise<void> {
    if (!this.running) return Promise.resolve();
    if (this.reloading) {
      this.again = true;
      return this.reloading;
    }
    const reloading = this.reload().finally(() => {
      if (this.reloading === reloading) this.reloading = null;
    });
    this.reloading = reloading;
    return reloading;
  }

  private async reload(): Promise<void> {
    const generation = this.generation;
    const wasPaused = this.held.get().paused;
    do {
      this.again = false;
      this.lastRefreshAt = this.now();
      try {
        const read = await this.api.getState(MAX_EVENTS);
        if (generation !== this.generation) return;
        this.take({ type: 'snapshot', snapshot: read }, { connected: true, loaded: true, paused: false });
      } catch (err) {
        if (generation !== this.generation) return;
        const turnedAway = isTurnedAway(err);
        this.held.set(turnedAway ? { connected: false, paused: true } : { connected: false });
        if (turnedAway) this.link.stop();
        break;
      }
    } while (this.again);
    // Paused and not paused are reloaded at different paces; resume socket when unpaused.
    if (this.held.get().paused !== wasPaused) {
      if (!this.held.get().paused && this.inFront && this.running) this.link.start();
      this.schedule();
    }
  }

  /**
   * Everything that brings news of the hub comes through here: its full
   * answer, a frame off the socket, the answer to something done here (told
   * as the frame for it). lib/hubState.ts decides what is kept of it.
   */
  private take(change: HubChange, also: Partial<HubSessionState> = {}): void {
    const after = reconcile({ snapshot: this.held.get().snapshot, gone: this.gone }, change);
    this.gone = after.gone;
    this.held.set({ ...also, snapshot: after.snapshot });
  }

  /** Answers a waiting ask. Rejects with the hub's refusal (HubError) when it would not take it. */
  async replyAsk(askId: string, answer: string, via: 'app' | 'voice' | 'desktop' = 'app'): Promise<void> {
    const generation = this.generation;
    const answered = await this.api.replyAsk(askId, answer, via);
    if (generation !== this.generation) return;
    this.take({ type: 'ask_resolved', ask_id: askId, status: 'answered', ...(answered?.rev !== undefined ? { rev: answered.rev } : {}) });
    // The socket brings the session change; reload only without one.
    if (!this.held.get().live) void this.refresh();
  }

  /** Puts an ask away on this screen. It still waits on the hub, for another screen to answer. */
  dismissAsk(askId: string): void {
    const dismissed = this.held.get().dismissedAskIds;
    if (dismissed.has(askId)) return;
    this.held.set({ dismissedAskIds: new Set([...dismissed, askId].slice(-MAX_DISMISSED_ASKS)) });
  }

  async dismissSession(sessionId: string): Promise<void> {
    const generation = this.generation;
    const removed = await this.api.dismissSession(sessionId);
    if (generation !== this.generation) return;
    this.take({ type: 'session_removed', session_id: sessionId, ...(removed?.rev !== undefined ? { rev: removed.rev } : {}) });
  }

  /**
   * Sends one try of a request to their computer: to any session of an
   * assistant (`targetAgent`), to one session (`targetSessionId`), or to
   * whoever is free. What the request is, and whether this is the first try
   * of it, is not decided here (lib/pcSends.ts): it goes under the id it is
   * given. Resolves with the task it is at the hub, so the caller can follow it.
   */
  async dispatchTask(instruction: string, { targetAgent, targetSessionId, clientId }: DispatchTarget): Promise<AgentTask> {
    const generation = this.generation;
    const created = await this.api.createTask({
      instruction,
      ...(targetAgent ? { target_agent: targetAgent } : {}),
      ...(targetSessionId ? { target_session_id: targetSessionId } : {}),
      client_id: clientId,
    });
    if (generation !== this.generation) return created;
    // A live frame may have brought it already, and further along (picked up,
    // done): its revision is then the higher, and this answer changes nothing.
    this.take({ type: 'task_updated', task: created });
    // Without a socket, start the quick 5s follow-up now rather than after the idle wait.
    this.schedule();
    return created;
  }

  /** Changes the settings the patch names and no others (`AgentPrefsPatch`): an event rule is named a field at a time. */
  async updatePrefs(patch: AgentPrefsPatch): Promise<AgentPrefs> {
    const generation = this.generation;
    const prefs = await this.api.patchPrefs(patch);
    if (generation === this.generation) this.take({ type: 'prefs_updated', prefs });
    return prefs;
  }

  /** May this device say this news from their computer (lib/pcNews.ts)? Only one of their devices is told yes. */
  claimRelay(key: string, device: string): Promise<boolean> {
    return this.api.claimRelay(key, device);
  }

  /**
   * How long since the person last used this device. The desktop asks its
   * system now and then and says so here; a phone in front is in use and
   * says nothing.
   *
   * The hub holds the phone's pushes back while a desktop is in use, and
   * takes every connected desktop for in use until told otherwise. So it is
   * told when the socket comes up and each time the person crosses between
   * in use and idle, not on every call: each frame wakes the hub's Durable
   * Object, which a ping does not.
   */
  reportActivity(idleSeconds: number): void {
    if (!Number.isFinite(idleSeconds)) return;
    this.idleSeconds = Math.max(0, Math.floor(idleSeconds));
    this.tellActivity();
  }

  private tellActivity(): void {
    if (this.idleSeconds === null || !this.held.get().live) return;
    const active = this.idleSeconds < HUB_IDLE_SECONDS;
    if (active === this.toldActive) return;
    const frame: ActivityFrame = { type: 'activity', idle_seconds: this.idleSeconds };
    if (this.link.send(JSON.stringify(frame))) this.toldActive = active;
  }

  /** Sets the next reload, in place of any already set. None while stopped or behind another app. */
  private schedule(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    if (!this.running || !this.inFront) return;
    const { live, paused, snapshot } = this.held.get();
    const delay = paused
      ? PAUSED_RETRY_MS
      : nextRefreshDelay({
          live,
          inFlight: snapshot.tasks.some((t) => t.status === 'queued' || t.status === 'claimed'),
          active: snapshot.sessions.length > 0 || snapshot.asks.length > 0,
        });
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.refresh().finally(() => this.schedule());
    }, delay);
  }
}
