/**
 * News from their computer, told by her, the same on the phone and the
 * desktop: an assistant finished (or could not), nobody picked a request up,
 * an assistant asks them something or sends an update. Nothing from the
 * computer is shown as her line word for word: each is a note she says in
 * her own words (lib/pcRelay.ts), in a call or as a line of her own, when
 * nothing else is going on. Their alert settings decide whether she says it
 * aloud, writes it only, or leaves it.
 *
 * Each piece of news is said by one of their devices: the first to ask the
 * hub (its relay claim). Once this device has it, it is held until she has
 * really said it, or it is too old to matter (RELAY_KEEP_MS): if she turns
 * out to be busy at that instant, or the reply fails, it is tried again,
 * after a short wait that grows while it keeps failing.
 *
 * `tick()` looks for news and says the next piece if now is the moment. The
 * platform calls it whenever something that matters changes (the hub, a
 * reply ending, a call's turn); a short timer of its own covers the retries.
 *
 * No React and no platform here: hooks/usePcNews.ts is the phone's way in,
 * desktop/src/main/companion.ts the desktop's.
 */
import { type DesktopMode, type InAppMode, resolveAlertStyle } from './agentHub.ts';
import type { HubSession } from './hubSession.ts';
import { findRelays, nextRelay, NO_RELAYS_SEEN, queueRelays, type Relay, type RelaySeen } from './pcRelay.ts';
import { StateHolder } from './stateHolder.ts';

/** The wait before trying again, and between one piece of news and the next. */
export const NEWS_RETRY_MS = 1_500;
/** Each time she could not say it the wait doubles, up to this. */
export const NEWS_RETRY_MAX_MS = 60_000;
/** How long a call has to say whether they heard a piece it took, before it is offered again. */
export const CALL_SAID_WAIT_MS = 45_000;

/** How the person asked for this kind of news to reach them on this surface. */
export type NewsStyle = InAppMode | DesktopMode;

/** What the news needs of the hub: what it holds now, and the claim. */
export type PcNewsHub = Pick<HubSession, 'getState' | 'claimRelay'>;

export interface PcNewsDeps {
  /** The hub session as it is now; null with none (signed out). */
  hub: () => PcNewsHub | null;
  /** This device among the person's own: each piece of news is said by one of them. */
  device: string;
  /** Whose alert settings apply: the phone and website's, or the desktop's. */
  surface: 'in_app' | 'desktop';
  /**
   * Can she speak now, and how: in the call that is on, as a line of her
   * own in the chat, or not just now (null: something else is going on, or
   * they are not there to hear it).
   */
  where: () => 'call' | 'chat' | null;
  /**
   * In a call: brings it up at their next turn. False when this is not the
   * moment. True means the call took it, and will tell `outcome` once whether
   * they heard it: they can speak over it before a word of it comes.
   */
  sayInCall: (note: string, outcome: (said: boolean) => void) => boolean;
  /**
   * Has her say it as a line of her own, the way the style asks (aloud for
   * `speak`). Resolves with her words, or null if she could not say it.
   */
  say: (note: string, style: NewsStyle) => Promise<string | null>;
  /** The desktop, for the `os_toast` style: her words as a notification outside the app. */
  notify?: (words: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface PcNewsState {
  /** News not said yet, the oldest first: at most MAX_RELAYS (lib/pcRelay.ts). */
  waiting: readonly Relay[];
}

export class PcNews {
  private readonly deps: PcNewsDeps;
  private readonly held = new StateHolder<PcNewsState>({ waiting: [] });
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private seen: RelaySeen = NO_RELAYS_SEEN;
  /** Waiting news this device may say: the hub said so. */
  private readonly claimed = new Set<string>();
  /** A claim or a line of hers is under way. */
  private working = false;
  /** The piece a call has taken and not yet said whether they heard, and since when. */
  private inCall: { id: string; since: number } | null = null;
  /** The piece she could not say, how many times, and when to try next. */
  private tried: { id: string; times: number; notBefore: number } | null = null;
  private timer: unknown = null;
  /** Goes up at each stop: what was under way before changes nothing. */
  private generation = 0;

  constructor(deps: PcNewsDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  readonly getState = (): PcNewsState => this.held.get();
  readonly subscribe = (listener: () => void): (() => void) => this.held.subscribe(listener);

  /** Looks for news, and says the next piece if now is the moment. */
  tick(): void {
    this.look();
    this.sayNext();
  }

  /** Lets go of the timer and everything waiting. The next look is a first look again. */
  stop(): void {
    this.generation += 1;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.working = false;
    this.inCall = null;
    this.tried = null;
    this.claimed.clear();
    this.seen = NO_RELAYS_SEEN;
    if (this.held.get().waiting.length) this.held.set({ waiting: [] });
  }

  private look(): void {
    const hub = this.deps.hub()?.getState();
    // The first look is at what the hub has when it first answers: all of that was there before.
    if (!hub?.loaded) return;
    const { sessions, tasks, asks, events } = hub.snapshot;
    const found = findRelays({ sessions, tasks, asks, events }, this.seen, this.now());
    this.seen = found.seen;
    if (found.relays.length) this.setWaiting(queueRelays(this.held.get().waiting, found.relays));
  }

  private sayNext(): void {
    while (!this.working) {
      const now = this.now();
      const waiting = this.held.get().waiting;
      const { next, rest } = nextRelay(waiting, now);
      // Those too old to matter are let go.
      if (waiting.length !== rest.length + (next ? 1 : 0)) this.setWaiting(next ? [next, ...rest] : []);
      if (!next) return;
      const hub = this.deps.hub();
      if (!hub) return;
      const style = resolveAlertStyle(hub.getState().snapshot.prefs, next.alert, this.deps.surface);
      if (style === 'off') {
        this.setWaiting(rest);
        continue;
      }
      const where = this.deps.where();
      if (!where) return;
      if (!this.claimed.has(next.id)) {
        this.claim(hub, next);
        return;
      }
      // A call has a piece and has not said how it went: nothing is said
      // anywhere until it does (the call may just have ended, and what it
      // says next is whether they heard it), or until it has had long enough.
      if (this.inCall) {
        const left = this.inCall.since + CALL_SAID_WAIT_MS - now;
        if (left > 0) {
          this.again(left);
          return;
        }
        this.inCall = null;
      }
      const tried = this.tried?.id === next.id ? this.tried : null;
      if (tried && now < tried.notBefore) {
        this.again(tried.notBefore - now);
        return;
      }
      // In a call: said at their next turn, while she is quiet.
      if (where === 'call') this.sayInCall(next);
      else this.say(next, style);
      return;
    }
  }

  /** Said by one device only: another of theirs may be saying it already. */
  private claim(hub: PcNewsHub, relay: Relay): void {
    this.working = true;
    const generation = this.generation;
    void (async () => hub.claimRelay(relay.id, this.deps.device))()
      // A hub that could not be asked is no reason to keep it from them.
      .catch(() => true)
      .then((mine) => {
        if (generation !== this.generation) return;
        this.working = false;
        if (mine) this.claimed.add(relay.id);
        else this.setWaiting(this.held.get().waiting.filter((r) => r.id !== relay.id));
        this.tick();
      });
  }

  /**
   * A piece the call takes stays waiting until the call says they heard it:
   * taken and then spoken over before a word came, it is said at the next
   * moment, not lost. A call that never says is asked again after a while.
   */
  private sayInCall(relay: Relay): void {
    const generation = this.generation;
    const mine = { id: relay.id, since: this.now() };
    this.inCall = mine;
    let told = false;
    const taken = this.deps.sayInCall(relay.note, (said) => {
      if (told || generation !== this.generation) return;
      told = true;
      const waited = this.inCall === mine;
      if (waited) this.inCall = null;
      let wait = NEWS_RETRY_MS;
      if (said) {
        // Heard, even if word of it comes after the wait for it was given up.
        this.setWaiting(this.held.get().waiting.filter((r) => r.id !== relay.id));
      } else if (waited) {
        // Spoken over, or she could not say it: held, and offered again after a wait that grows.
        wait = this.notSaid(relay);
      }
      if (waited && this.held.get().waiting.length) this.again(wait);
    });
    if (!taken) {
      // Not the moment (she is speaking, or they are): asked again shortly.
      if (this.inCall === mine) this.inCall = null;
      this.again(NEWS_RETRY_MS);
      return;
    }
    // A call that never says how it went is asked again once it has had long enough.
    if (this.inCall === mine) this.again(CALL_SAID_WAIT_MS);
  }

  /** One more try that did not say it: how long until the next, longer each time. */
  private notSaid(relay: Relay): number {
    const times = (this.tried?.id === relay.id ? this.tried.times : 0) + 1;
    const wait = Math.min(NEWS_RETRY_MS * 2 ** (times - 1), NEWS_RETRY_MAX_MS);
    this.tried = { id: relay.id, times, notBefore: this.now() + wait };
    return wait;
  }

  private say(relay: Relay, style: NewsStyle): void {
    this.working = true;
    const generation = this.generation;
    void (async () => this.deps.say(relay.note, style))()
      .catch(() => null)
      .then((words) => {
        if (generation !== this.generation) return;
        this.working = false;
        let wait = NEWS_RETRY_MS;
        if (words !== null) {
          this.setWaiting(this.held.get().waiting.filter((r) => r.id !== relay.id));
          if (style === 'os_toast') this.deps.notify?.(words);
        } else {
          // She could not say it (a reply was under way just then, or this one failed): it is held, not dropped.
          wait = this.notSaid(relay);
        }
        if (this.held.get().waiting.length) this.again(wait);
      });
  }

  /** Looks again after a wait, in place of any wait already set. */
  private again(ms: number): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.tick();
    }, ms);
  }

  private setWaiting(waiting: readonly Relay[]): void {
    // What is no longer waiting needs no claim kept, and no count of tries.
    for (const id of [...this.claimed]) {
      if (!waiting.some((r) => r.id === id)) this.claimed.delete(id);
    }
    if (this.tried && !waiting.some((r) => r.id === this.tried?.id)) this.tried = null;
    this.held.set({ waiting });
  }
}
