/**
 * Live link to the Agent Hub for phone and web.
 *
 * The app loads everything once (`GET /v1/state`, one request) and then
 * follows the hub's `/v1/ws` frames. Before this the app polled five routes
 * every 3 to 15 seconds, which was most of the relay bill and tripped the
 * 60-a-minute limit while a task ran. What is kept of a frame or of an
 * answer is decided in one place, lib/hubState.ts.
 *
 * A browser cannot set Authorization on a WebSocket, so the token travels as
 * a subprotocol (`bearer.<jwt>`) next to `heysimp`, which the hub echoes.
 * Pure parts (refresh cadence, URL) are exported for tests.
 */
import { type HubFrame, USER_WS_PROTOCOL } from '../core/contract/hub.ts';

// What a screen holds (the hub's `/v1/state` answer), the frames that keep it
// current, what a screen may send back, and the most of each the hub and the
// app keep are declared once, in core/contract/hub.ts.
export {
  IDLE_THRESHOLD_SECONDS,
  MAX_ASKS,
  MAX_EVENTS,
  MAX_NOTES,
  MAX_SESSIONS,
  MAX_TASKS,
  USER_WS_PROTOCOL,
} from '../core/contract/hub.ts';
export type { ActivityFrame, HubFrame, HubSnapshot, ScreenFrame } from '../core/contract/hub.ts';

/** While the socket is open: a full reload this often catches what sends no frame (lease lapses, expiries). */
export const LIVE_SAFETY_REFRESH_MS = 5 * 60_000;
/** Without a socket: reload this often while a task runs, while anything is listed, and otherwise. */
export const FALLBACK_IN_FLIGHT_MS = 5_000;
export const FALLBACK_ACTIVE_MS = 15_000;
export const FALLBACK_IDLE_MS = 60_000;
export const PING_MS = 45_000;
const BACKOFF_START_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;

export function hubWsUrl(baseUrl: string, screen: 'phone' | 'web' | 'desktop'): string {
  const u = baseUrl.replace(/\/+$/, '').replace(/^http(s?):\/\//i, (_m, s: string) => `ws${s}://`);
  return `${u}/v1/ws?screen=${screen}`;
}

/** How long until the next full reload, given whether the socket is open and what is on screen. */
export function nextRefreshDelay(opts: { live: boolean; inFlight: boolean; active: boolean }): number {
  if (opts.live) return LIVE_SAFETY_REFRESH_MS;
  if (opts.inFlight) return FALLBACK_IN_FLIGHT_MS;
  return opts.active ? FALLBACK_ACTIVE_MS : FALLBACK_IDLE_MS;
}

export function parseHubFrame(data: unknown): HubFrame | null {
  if (typeof data !== 'string' || !data.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(data) as { type?: unknown };
    return typeof parsed.type === 'string' ? (parsed as HubFrame) : null;
  } catch {
    return null;
  }
}

type SocketLike = {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
};
export type SocketFactory = (url: string, protocols: string[]) => SocketLike;

export interface HubLinkOptions {
  baseUrl: string;
  screen: 'phone' | 'web' | 'desktop';
  getToken: () => Promise<string | null>;
  onFrame: (frame: HubFrame) => void;
  /** Called with true once the hub says hello, false when the socket drops. */
  onLive: (live: boolean) => void;
  /** Return false to stop reconnecting (signed out, not invited). */
  shouldRun?: () => boolean;
  socketFactory?: SocketFactory | null;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

function defaultFactory(): SocketFactory | null {
  const WS = (globalThis as { WebSocket?: new (url: string, protocols: string[]) => SocketLike }).WebSocket;
  return WS ? (url, protocols) => new WS(url, protocols) : null;
}

/**
 * One reconnecting WebSocket to the hub. Backs off from 1s to 60s between
 * attempts, resetting once the hub says hello. Pings every 45s; the hub
 * answers pings without waking (free).
 */
export class HubLink {
  private socket: SocketLike | null = null;
  private stopped = true;
  private attempt = 0;
  private backoff = BACKOFF_START_MS;
  private retryTimer: unknown = null;
  private pingTimer: unknown = null;
  private readonly factory: SocketFactory | null;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly opts: HubLinkOptions;

  constructor(opts: HubLinkOptions) {
    this.opts = opts;
    this.factory = opts.socketFactory === undefined ? defaultFactory() : opts.socketFactory;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  get supported(): boolean {
    return this.factory !== null;
  }

  start(): void {
    if (!this.factory || !this.stopped) return;
    this.stopped = false;
    this.attempt += 1;
    this.backoff = BACKOFF_START_MS;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.attempt += 1;
    this.clearTimers();
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      try {
        s.close(1000, 'bye');
      } catch {
        // Ignore.
      }
      this.opts.onLive(false);
    }
  }

  /**
   * Sends one text frame while the socket is open. False when it is not:
   * nothing is kept to send later.
   */
  send(data: string): boolean {
    const s = this.socket;
    if (!s || s.readyState !== 1) return false;
    try {
      s.send(data);
      return true;
    } catch {
      // onclose will follow.
      return false;
    }
  }

  private clearTimers(): void {
    if (this.retryTimer !== null) this.clearTimer(this.retryTimer);
    if (this.pingTimer !== null) this.clearTimer(this.pingTimer);
    this.retryTimer = this.pingTimer = null;
  }

  private async connect(): Promise<void> {
    if (this.stopped || !this.factory) return;
    if (this.opts.shouldRun && !this.opts.shouldRun()) return this.retryLater();
    const myAttempt = ++this.attempt;
    const token = await this.opts.getToken().catch(() => null);
    if (this.stopped || myAttempt !== this.attempt) return;
    if (!token) return this.retryLater();
    let socket: SocketLike;
    try {
      socket = this.factory(hubWsUrl(this.opts.baseUrl, this.opts.screen), [USER_WS_PROTOCOL, `bearer.${token}`]);
    } catch {
      return this.retryLater();
    }
    this.socket = socket;
    socket.onmessage = (ev) => {
      if (this.socket !== socket) return;
      const frame = parseHubFrame(ev.data);
      if (!frame) return;
      if (frame.type === 'connected') {
        this.backoff = BACKOFF_START_MS;
        this.schedulePing();
        this.opts.onLive(true);
        return;
      }
      this.opts.onFrame(frame);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.pingTimer !== null) this.clearTimer(this.pingTimer);
      this.pingTimer = null;
      this.opts.onLive(false);
      this.retryLater();
    };
    socket.onerror = () => {
      // onclose follows and handles the retry.
    };
  }

  private schedulePing(): void {
    if (this.pingTimer !== null) this.clearTimer(this.pingTimer);
    this.pingTimer = this.setTimer(() => {
      this.pingTimer = null;
      const s = this.socket;
      if (!s || s.readyState !== 1) return;
      try {
        s.send('ping');
      } catch {
        // onclose will follow.
      }
      this.schedulePing();
    }, PING_MS);
  }

  private retryLater(): void {
    if (this.stopped) return;
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX_MS);
    if (this.retryTimer !== null) this.clearTimer(this.retryTimer);
    this.retryTimer = this.setTimer(() => {
      this.retryTimer = null;
      void this.connect();
    }, delay);
  }
}
