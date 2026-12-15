/**
 * The person's requests on their way to their computer, the same on the
 * phone and the desktop (lib/pcRouter.ts says how it is decided, never by
 * the character, and what each send's chip says).
 *
 * This is the one place that says what a request is. Whatever way it comes
 * in (a message typed to her, something said in a call, a form filled in by
 * hand), it becomes one `PcRequest` here, and from then on that record is
 * all there is to it: the id the hub knows it by, where it goes, how far it
 * has got, the task it became. Every try to deliver a request goes under its
 * id (`client_id` at the hub), so a retry, or a first try that did arrive
 * and whose answer was lost, is the task it already is there: one request is
 * one task, however often it is tried.
 *
 * Which request a message is, is carried by the interaction. It is not read
 * back out of the message's words.
 *  - A turn (`Turn`) is one submission of a message to her: one press of
 *    send, one dictation, one thing heard in a call. Whoever runs the turn
 *    mints its id and says how the words came in: typed chat
 *    (lib/textChat.ts) for a message sent or dictated there, the call
 *    (lib/callEngine.ts) for each thing heard. Every layer between hands the
 *    turn on as it got it.
 *  - `route(message, turn)`: a turn already known here is the request it
 *    went to; any other turn is a new request (but for the one case below).
 *    So an instruction typed again is asked for again, whatever became of
 *    the first, and what is typed is never compared with any request.
 *  - `answered(turn)`: her reply to that turn was shown, or heard.
 *  - Retry is delivery and nothing else: which request a later message is
 *    does not depend on whether, or when, it was pressed.
 *
 * Text is compared in three places only, each where the same thing is put in
 * again and there is no id to carry:
 *  1. A message handed back (typed chat, when her reply to it did not come)
 *     and sent again exactly as it was handed back is that turn again. Typed
 *     chat says so (`TextChat.send`), to the letter: with anything changed it
 *     is a new turn, and so a request of its own.
 *  2. Something heard that is, as words (`requestWords`: speech has no
 *     capitals and no full stops of its own), the last thing heard, said
 *     again before she answered it and within REQUEST_OPEN_MS, is that
 *     request: they said it again because nothing came back. Speech against
 *     speech only: typed after said, or said after typed, is two requests.
 *  3. Each form keeps its own `HandDraft` across retries.
 *
 * A request is kept while it is on screen or something of it is under way,
 * and otherwise for REQUEST_OPEN_MS after it last came in (OPEN_KEPT of
 * those at most). A live unanswered turn keeps its own link to the same PC
 * request beyond those limits, even if a different turn got its answer.
 * Manual drafts have their own lifetime, independent of this chip cache.
 *
 * `route` is called with each message as it is sent, typed or spoken, as the
 * character is asked for her reply; her reply waits (briefly) for its
 * answer, so she says she is checking with their computer when, and only
 * when, the message went there. A yes becomes a send: a moment for Undo,
 * then their words go to one session, then it follows that task until it is
 * answered, and goes. One that could not be sent stays, to be tried again
 * (where there is no way to try again, it is shown a while and goes too).
 *
 * No React and no platform here: hooks/usePcRouter.ts is the phone's way in,
 * desktop/src/main/companion.ts the desktop's.
 */
import type { AgentTask } from './agentHub.ts';
import type { ConversationLine } from './conversation.ts';
import type { HubSession } from './hubSession.ts';
import {
  FINISHED_SHOWN_MS,
  handedOverNote,
  MAX_SENDS,
  nextTarget,
  NOT_CONNECTED_NOTE,
  onlineSessions,
  type PcSend,
  type PcSendPhase,
  pcSendView,
  PICKUP_WAIT_MS,
  pickTarget,
  quoted,
  type RouteAsk,
  routeAsk,
  ROUTE_WAIT_MS,
  routingActive,
  targetName,
  UNDO_MS,
} from './pcRouter.ts';
import { StateHolder } from './stateHolder.ts';

/**
 * How long after it last came in a request is kept once it is off the screen
 * and nothing of it is under way; and how long something heard can still be
 * the last thing heard, said again.
 */
export const REQUEST_OPEN_MS = 10 * 60_000;
/** Requests kept that way at once: far more than are ever in question. Past it, the oldest is let go of. */
export const OPEN_KEPT = 50;

/** While a sent request waits to be picked up, its chip is drawn again this often. */
export const PICKUP_TICK_MS = Math.min(PICKUP_WAIT_MS / 4, 15_000);

/**
 * What was said, as words: for telling whether something heard is the last
 * thing heard, said again. A recogniser writes the same sentence with a capital one time
 * and without the next, and ends it with a full stop or not, so capitals,
 * spacing, and a comma, full stop, question mark or exclamation mark written
 * onto the end of a word are not part of it. Every other mark is, and so is
 * one of those standing by itself or inside a word: "-5" is not "5", "< 80"
 * is not "> 80", "--force" is not "force", "! active" is not "active".
 */
export function requestWords(text: string): string {
  const trimmed = text.trim();
  const words = trimmed
    .toLowerCase()
    .replace(/([\p{L}\p{N}])[,.!?\u2026]+(?=\s|$)/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim();
  return words || trimmed;
}

/**
 * One submission of a message to her: one press of send, one dictation, one
 * thing heard in a call. Made by whoever runs the turn (lib/textChat.ts,
 * lib/callEngine.ts) and handed on as it is by everything between there and
 * here: it, and never the message's words, says which sending this is.
 */
export interface Turn {
  /** Its own: no other turn has it for as long as these requests are kept. */
  id: string;
  /**
   * The words came in as speech: said in a call, or dictated into the chat.
   * Their capitals and full stops are the recogniser's, not the person's.
   */
  heard: boolean;
  /** Where it was sent, for the router's question about it. */
  feature: 'chat' | 'call';
}

/**
 * For her prompt, with a message that is a request already handed over: they
 * sent it again as it was because her reply never came, or said it again when
 * she did not answer. Nothing is sent this time, so she is not told it was.
 */
export function alreadyHandedOverNote(name: string): string {
  const who = quoted(name, 40) || 'their assistant';
  return `[This message] They are asking this again because your reply to it did not reach them. The app handed it to ${who} on their computer the first time they asked, and has not sent it a second time. Tell them, in a few words of your own, that ${who} already has it. Do not say it was sent again, and do not guess what it will find beyond what your notes on their computer say. Then carry on as yourself.`;
}

/** Who a request made by hand is for: any session of an assistant, one session, or (neither) whoever is free. */
export interface HandTarget {
  targetAgent?: string;
  targetSessionId?: string;
}

/** Keep this object until delivery. Editing, retargeting or discarding creates a new draft. */
export interface HandDraft {
  readonly instruction: string;
  readonly target?: string | Readonly<HandTarget>;
}

/**
 * How far a request has got.
 *  - `deciding`: with the router, which has not said yet whether it is for their computer.
 *  - `chat`: the router said it is not. Kept, so the same turn coming in again is not asked about twice.
 *  - `waiting`: for their computer, in its moment for Undo.
 *  - `withdrawn`: taken back in that moment. The same turn coming in again still sends nothing.
 *  - `offline`: for their computer, with nothing of theirs connected to take it.
 *  - `sending`, `sent`, `not_sent`: on its way to the hub, the task it became, or the try that failed.
 */
export type PcRequestPhase = 'deciding' | 'chat' | 'withdrawn' | PcSendPhase;

/** One thing the person asked of their computer. */
export interface PcRequest {
  /** Its name at the hub (`client_id`), unlike any other request of theirs on any device. Every try goes under it. */
  id: string;
  /** The instruction, as it first came in: what goes to their computer. */
  text: string;
  /** It first came in as speech (`Turn.heard`): only then can something heard later be it, said again. */
  heard: boolean;
  /** Where it goes. Null until that is known (the router has not said, or said it is chat). */
  target: PcSend['target'] | null;
  phase: PcRequestPhase;
  /** The task it became at the hub. */
  taskId: string | null;
  /** How many times it has been sent to the hub. */
  tries: number;
  /** What she is told about it, for her reply to the message. */
  note: string;
  /** When a waiting one goes (when it went, once sent), ms since epoch. */
  sendAt: number;
  /** When it last came in (a turn of its own, or one that was it again). Delivery does not move this. */
  at: number;
  /** Made by hand in a form: addressed by them, so no router, no moment for Undo and no chip. */
  byHand: boolean;
  /** Her reply to a turn of it was shown or heard. Said again after that, it is asked for again. */
  answered: boolean;
  /** Has a chip on screen. */
  shown: boolean;
}

/** A request with what is under way for it. */
interface Held extends PcRequest {
  /** While `deciding`: the router's answer on its way, as her note for the message. */
  deciding: Promise<string> | null;
  /** While `sending`: the try that is on its way. */
  delivering: Promise<AgentTask> | null;
}

/**
 * One retry binding per turn. The request itself is the shared receipt:
 * a target change, Undo or delivery updates every sibling even after eviction.
 * It holds no references back to turns, so a live draft cannot retain a call.
 */
interface TurnBinding {
  /** Exactly as this turn came in, before comparing speech with another turn. */
  text: string;
  /** Cleared when answered, edited or when an ordinary chat decision expires. */
  request: Held | null;
}

/** Something of it is under way: with the router, in its moment for Undo, or on its way to the hub. */
const underWay = (phase: PcRequestPhase): boolean => phase === 'deciding' || phase === 'waiting' || phase === 'sending';

export interface PcSendsState {
  /** The requests with a chip: at most MAX_SENDS (lib/pcRouter.ts), the oldest first. */
  sends: PcSend[];
  /** The time the chips are drawn for (moves on while a send waits to be picked up). */
  now: number;
}

/** What the requests need of the hub: their computer as it is now, and a way to send to it. */
export type PcSendsHub = Pick<HubSession, 'getState' | 'dispatchTask'>;

export interface PcSendsDeps {
  /** The hub session as it is now; null with none (signed out). */
  hub: () => PcSendsHub | null;
  /** The Worker's router (the core's `worker`); null when nobody is signed in. */
  router: () => { route(ask: RouteAsk, signal?: AbortSignal): Promise<boolean> } | null;
  /** The conversation so far: the router is shown the turns before the message. */
  lines: () => readonly ConversationLine[];
  /**
   * Where a send that could not go cannot be tried again (the desktop's
   * window has no Retry), it leaves after this long. Left out: it stays
   * until they retry it or put it away.
   */
  notSentShownMs?: number;
  log?: (text: string) => void;
  now?: () => number;
  /** A few random characters for a request's id (tests give their own). */
  random?: () => string;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const chipPhase = (phase: PcRequestPhase): phase is PcSendPhase =>
  phase !== 'deciding' && phase !== 'chat' && phase !== 'withdrawn';

export class PcSends {
  private readonly deps: PcSendsDeps;
  private readonly held: StateHolder<PcSendsState>;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly random: () => string;
  /** Routed requests, by id, in the order they were made (one shown again goes last). */
  private readonly requests = new Map<string, Held>();
  /** A lost response can be retried for as long as its form keeps the same draft. */
  private manual = new WeakMap<HandDraft, Held>();
  /** The request each turn went to, by the turn's id. Let go of with the request. */
  private readonly byTurn = new Map<string, TurnBinding>();
  /**
   * Dispatch/withdrawal receipts keyed by the live retryable `Turn` object.
   * Outlives UI chip eviction and cache timers for as long as the caller holds
   * the unanswered Turn, and is garbage-collected automatically once dropped.
   */
  private receipts = new WeakMap<Turn, TurnBinding>();
  /** The request the last thing heard went to: what is heard next may be it, said again. Null when it went to none. */
  private lastHeard: Held | null = null;
  /** A waiting request's moment for Undo: when it ends, the request goes. */
  private readonly going = new Map<string, unknown>();
  /** A finished chip's time left on screen. */
  private readonly leaving = new Map<string, unknown>();
  /** Questions the router has not answered yet. */
  private readonly asking = new Set<AbortController>();
  /** Replies waiting on the router: each is settled by its answer, or by its limit. */
  private readonly waits = new Set<(note: string) => void>();
  private pickupTimer: unknown = null;
  private made = 0;
  /** Goes up at each stop: what was asked before is not acted on. */
  private generation = 0;

  constructor(deps: PcSendsDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? (() => Math.random().toString(36).slice(2, 12));
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.held = new StateHolder<PcSendsState>({ sends: [], now: this.now() });
  }

  readonly getState = (): PcSendsState => this.held.get();
  readonly subscribe = (listener: () => void): (() => void) => this.held.subscribe(listener);

  /** A request as it stands, by its id: for whoever needs more than its chip. Null once it is let go of. */
  readonly request = (id: string): PcRequest | null => {
    const found = this.requests.get(id);
    if (!found) return null;
    const { id: its, text, heard, target, phase, taskId, tries, note, sendAt, at, byHand, answered, shown } = found;
    return { id: its, text, heard, target, phase, taskId, tries, note, sendAt, at, byHand, answered, shown };
  };

  /**
   * A message of theirs, typed or spoken, as it is sent, with the turn it is
   * (`Turn`). Resolves with a note for her prompt about it ('' when it stays
   * chat), once the router has decided, or with '' after ROUTE_WAIT_MS: her
   * reply never waits longer. The send goes ahead either way.
   *
   * A turn that has been here before is the request it went to then: not
   * asked about again, and not sent twice; one that could not be sent is
   * tried again. Something heard may also be the last thing heard, said again
   * (`saidAgain`). Every other turn is a new request, whatever it says.
   */
  readonly route = (message: string, turn: Turn): Promise<string> => {
    const text = message.trim();
    if (!text) return Promise.resolve('');
    this.tidy();
    // Exact retries win over anything said more recently. A retry from the
    // chat box is not a new utterance, even if it was originally dictated.
    const binding = this.byTurn.get(turn.id) ?? this.receipts.get(turn);
    const exact = binding?.request;
    if (binding && exact && binding.text === text) {
      this.receipts.set(turn, binding);
      // Restore the id index only if the chip is still kept or coming back.
      // Settled, evicted receipts must not grow the strong index again.
      if (this.requests.has(exact.id) || exact.phase === 'not_sent' || exact.phase === 'offline') {
        this.byTurn.set(turn.id, binding);
      }
      exact.at = this.now();
      return this.again(exact);
    }
    if (binding && exact) {
      // A caller reused a turn for an edit. Never reuse its client_id, even
      // when speech normalization would consider the two instructions alike.
      binding.request = null;
      this.byTurn.delete(turn.id);
    }
    const before = !exact && turn.heard ? this.saidAgain(text) : null;
    if (before) {
      before.at = this.now();
      this.bind(turn, text, before);
      return this.again(before);
    }
    // Something else has been heard now: what came before it is no longer the last thing heard.
    if (turn.heard) this.lastHeard = null;

    const pc = this.deps.hub()?.getState();
    if (!pc || !routingActive(pc.connected, pc.snapshot.sessions)) return Promise.resolve('');
    const router = this.deps.router();
    if (!router) return Promise.resolve('');
    const request = this.make(text, turn.heard, false, 'deciding');
    this.bind(turn, text, request);
    if (turn.heard) this.lastHeard = request;
    const ask = routeAsk(text, turn.feature, this.deps.lines(), pc.snapshot.sessions);
    request.deciding = this.decide(request, router, ask);
    return this.noteWithin(request.deciding);
  };

  /**
   * A turn of theirs has its answer, as far as they can tell: her reply to it
   * was shown (typed chat) or heard (a call). The request it went to goes on
   * as it was. All this changes is that the same words heard after it are no
   * longer that request said again (`saidAgain`): they have been answered,
   * so they are asking again.
   */
  readonly answered = (turn: Turn): void => {
    const binding = this.byTurn.get(turn.id) ?? this.receipts.get(turn);
    this.byTurn.delete(turn.id);
    this.receipts.delete(turn);
    if (binding?.request) {
      binding.request.answered = true;
      binding.request = null;
    }
  };

  /**
   * A request made by hand: their own words to whoever they chose, with no
   * router and no moment for Undo. Resolves with the task it became, and
   * rejects when it could not be sent. Sent again as it is while it has not
   * gone (the form still holds it: the same letters, to the same one), it is
   * the same request, under the id it had: the first try may have arrived.
   * Once it has gone, or with a letter changed, or to someone else, it is another.
   */
  readonly send = async (form: HandDraft): Promise<AgentTask> => {
    const text = form.instruction.trim();
    const { target } = form;
    const { targetAgent = '', targetSessionId = '' }: HandTarget = typeof target === 'string' ? { targetAgent: target } : (target ?? {});
    if (!text) {
      this.manual.delete(form);
      throw new Error('nothing to send');
    }
    let request = this.manual.get(form);
    if (!request || request.text !== text || request.target?.agent !== targetAgent || request.target.sessionId !== targetSessionId) {
      request = this.make(text, false, true, 'not_sent');
      request.target = { agent: targetAgent, sessionId: targetSessionId, name: targetAgent || 'your computer' };
      this.manual.set(form, request);
    }
    const task = await this.deliver(request);
    // A late success must not clear a newer edit or another account's request.
    if (this.manual.get(form) === request) this.manual.delete(form);
    return task;
  };

  /** Takes a send back before it goes (or puts any send away). */
  readonly undo = (id: string): void => this.dismiss(id);

  /**
   * Tries again to send one that could not be sent, under the id it had.
   * Delivery, and nothing else: which request a later message is does not
   * depend on whether, or when, this was pressed.
   */
  readonly retry = (id: string): void => {
    const request = this.requests.get(id);
    if (!request) return;
    void this.deliver(request).catch(() => {});
  };

  readonly dismiss = (id: string): void => {
    const request = this.requests.get(id);
    if (!request) return;
    // Taken back before it went: the turn it came from, coming in again, still
    // sends nothing, and she is not told it went.
    if (request.phase === 'waiting') {
      this.clearTimerIn(this.going, id);
      request.phase = 'withdrawn';
      request.note = '';
    }
    request.shown = false;
    this.changed();
  };

  /** Sends a waiting request to the next session instead. */
  readonly changeTarget = (id: string): void => {
    const request = this.requests.get(id);
    if (!request || request.phase !== 'waiting' || !request.target) return;
    const sessions = this.deps.hub()?.getState().snapshot.sessions ?? [];
    const next = nextTarget(request.target.sessionId, onlineSessions(sessions, this.now()));
    if (!next || next.session_id === request.target.sessionId) return;
    // A fresh moment to undo, now that it goes somewhere else.
    request.target = { agent: next.agent, sessionId: next.session_id, name: targetName(next) };
    request.note = handedOverNote(targetName(next));
    this.wait(request);
    this.changed();
  };

  /** The hub's tasks changed: a send whose task is answered is set to leave. */
  hubChanged(): void {
    this.follow();
  }

  /** Lets go of every request, timer and question to the router. */
  stop(): void {
    this.generation += 1;
    for (const timers of [this.going, this.leaving]) {
      for (const timer of timers.values()) this.clearTimer(timer);
      timers.clear();
    }
    if (this.pickupTimer !== null) this.clearTimer(this.pickupTimer);
    this.pickupTimer = null;
    for (const abort of this.asking) abort.abort();
    this.asking.clear();
    // A reply still waiting on the router goes on without its answer.
    for (const settle of [...this.waits]) settle('');
    this.requests.clear();
    this.manual = new WeakMap();
    this.byTurn.clear();
    this.receipts = new WeakMap();
    this.lastHeard = null;
    if (this.held.get().sends.length) this.held.set({ sends: [] });
  }

  // --- what a request is ---

  private make(text: string, heard: boolean, byHand: boolean, phase: PcRequestPhase): Held {
    const now = this.now();
    this.made += 1;
    const request: Held = {
      id: `pc-${now.toString(36)}-${this.made}-${this.random()}`,
      text,
      heard,
      target: null,
      phase,
      taskId: null,
      tries: 0,
      note: '',
      sendAt: now,
      at: now,
      byHand,
      answered: false,
      shown: false,
      deciding: null,
      delivering: null,
    };
    if (!byHand) this.requests.set(request.id, request);
    return request;
  }

  private bind(turn: Turn, text: string, request: Held): void {
    const binding = { text, request };
    this.byTurn.set(turn.id, binding);
    this.receipts.set(turn, binding);
  }

  /**
   * The request something heard is, when it is the last thing heard said
   * again: the same words, before she answered them, soon enough after. The
   * one place a message's words say which request it is, and only for speech
   * against speech: nobody can say a capital, and someone who got no answer
   * says it again.
   */
  private saidAgain(text: string): Held | null {
    const last = this.lastHeard;
    if (!last || last.answered || this.now() - last.at >= REQUEST_OPEN_MS) return null;
    return requestWords(last.text) === requestWords(text) ? last : null;
  }

  /** Drop strong references. Only PC decisions outlive the short-term cache. */
  private drop(request: Held): void {
    this.requests.delete(request.id);
    for (const [id, binding] of this.byTurn) {
      if (binding.request !== request) continue;
      this.byTurn.delete(id);
      if (request.phase === 'chat' || request.phase === 'deciding') binding.request = null;
    }
    if (this.lastHeard === request) this.lastHeard = null;
  }

  /**
   * Lets go of what nothing needs any more. A request on screen, or with
   * something of it under way, is always kept. Off-screen requests are
   * bounded by REQUEST_OPEN_MS and OPEN_KEPT; any unanswered retryable turn
   * keeps its own dispatch/withdrawal receipt in `this.receipts`.
   */
  private tidy(): void {
    const now = this.now();
    const spare = [...this.requests.values()].filter((request) => !request.shown && !underWay(request.phase));
    for (const [index, request] of spare.entries()) {
      if (now - request.at >= REQUEST_OPEN_MS || spare.length - index > OPEN_KEPT) this.drop(request);
    }
  }

  /**
   * A turn came in that is a request already here (the turn itself again, or
   * the last thing heard said again): what is done about it, and what she is
   * told. Either way her reply to it did not reach them the time before.
   */
  private again(request: Held): Promise<string> {
    switch (request.phase) {
      case 'deciding':
        // Still with the router: not asked twice.
        return request.deciding ? this.noteWithin(request.deciding) : Promise.resolve('');
      case 'offline':
        // Something of theirs may be connected by now. The router already said it is for their computer.
        return Promise.resolve(this.place(request));
      case 'not_sent':
        // Tried again now: on screen (put back there if its chip had left),
        // and under the id it had, so the hub makes one task of it even if
        // the first try did arrive. She is told it is being handed over, as it is.
        this.show(request);
        void this.deliver(request).catch(() => {});
        return Promise.resolve(request.note);
      case 'sent':
        // It went the time before, and is not sent twice: she says who has it, not that it was just sent.
        return Promise.resolve(alreadyHandedOverNote(request.target?.name ?? ''));
      default:
        // In its moment for Undo or on its way: about to go, as she was told. Chat, or taken back: nothing to tell.
        return Promise.resolve(request.note);
    }
  }

  // --- where it goes ---

  /** Asks the router about a message. Resolves with her note for it: '' when it stays chat. */
  private async decide(
    request: Held,
    router: { route(ask: RouteAsk, signal?: AbortSignal): Promise<boolean> },
    ask: RouteAsk,
  ): Promise<string> {
    const abort = new AbortController();
    this.asking.add(abort);
    const generation = this.generation;
    const asked = this.now();
    try {
      const isPc = await router.route(ask, abort.signal);
      this.deps.log?.(`[timing] pc router: ${isPc ? 'pc' : 'chat'} in ${this.now() - asked} ms`);
      if (generation !== this.generation) return '';
      if (isPc) return this.place(request);
      request.phase = 'chat';
      return '';
    } catch (err) {
      // A router that failed is a message that stays chat, and is not a
      // decision: its turn coming in again is asked about again. The session sheet is still there.
      this.deps.log?.(`[pc-router] not routed: ${err instanceof Error ? err.message : String(err)}`);
      if (generation === this.generation && request.phase === 'deciding') this.drop(request);
      return '';
    } finally {
      this.asking.delete(abort);
    }
  }

  /** For their computer: picks who gets it and starts its moment for Undo. Returns her note. */
  private place(request: Held): string {
    const sessions = this.deps.hub()?.getState().snapshot.sessions ?? [];
    const target = pickTarget(request.text, onlineSessions(sessions, this.now()));
    this.clearTimerIn(this.leaving, request.id);
    if (!target) {
      // Nothing of theirs is connected: say so, rather than send it nowhere.
      request.target = { agent: '', sessionId: '', name: 'your computer' };
      request.phase = 'offline';
      request.sendAt = this.now();
      request.note = NOT_CONNECTED_NOTE;
    } else {
      request.target = { agent: target.agent, sessionId: target.session_id, name: targetName(target) };
      request.phase = 'waiting';
      request.note = handedOverNote(targetName(target));
      this.wait(request);
    }
    this.show(request);
    return request.note;
  }

  /** Starts (or starts again) a waiting request's moment for Undo. */
  private wait(request: Held): void {
    this.clearTimerIn(this.going, request.id);
    request.sendAt = this.now() + UNDO_MS;
    this.going.set(
      request.id,
      this.setTimer(() => {
        this.going.delete(request.id);
        void this.deliver(request).catch(() => {});
      }, UNDO_MS),
    );
  }

  /**
   * Sends a request to the hub, under its id. Resolves with the task it is
   * there; rejects when it could not be sent, and it is then `not_sent`. One
   * already on its way is that same try.
   */
  private deliver(request: Held): Promise<AgentTask> {
    if (request.phase === 'sending' && request.delivering) return request.delivering;
    if (request.phase !== 'waiting' && request.phase !== 'not_sent') {
      return Promise.reject(new Error(`a request that is ${request.phase} is not sent`));
    }
    this.clearTimerIn(this.going, request.id);
    this.clearTimerIn(this.leaving, request.id);
    request.phase = 'sending';
    request.tries += 1;
    this.changed();
    request.delivering = this.throughHub(request);
    return request.delivering;
  }

  private async throughHub(request: Held): Promise<AgentTask> {
    const generation = this.generation;
    const target = request.target;
    let task: AgentTask;
    try {
      const hub = this.deps.hub();
      if (!hub) throw new Error('Not connected to your computer.');
      task = await hub.dispatchTask(request.text, {
        ...(target?.agent ? { targetAgent: target.agent } : {}),
        ...(target?.sessionId ? { targetSessionId: target.sessionId } : {}),
        clientId: request.id,
      });
    } catch (failure) {
      if (generation === this.generation) {
        request.phase = 'not_sent';
        this.changed();
      }
      throw failure;
    }
    if (generation !== this.generation) return task;
    request.phase = 'sent';
    request.taskId = task.task_id;
    request.sendAt = this.now();
    this.changed();
    return task;
  }

  /** The router's note, or '' after ROUTE_WAIT_MS: her reply never waits longer. */
  private noteWithin(deciding: Promise<string>): Promise<string> {
    return new Promise<string>((resolve) => {
      const settle = (note: string): void => {
        if (!this.waits.delete(settle)) return;
        this.clearTimer(late);
        resolve(note);
      };
      const late = this.setTimer(() => settle(''), ROUTE_WAIT_MS);
      this.waits.add(settle);
      void deciding.then(settle);
    });
  }

  // --- the chips ---

  /** Puts a request's chip on screen, the newest last. One pushed out by newer ones goes on as it was, unseen. */
  private show(request: Held): void {
    if (request.byHand) return;
    // Last in the order they are drawn in.
    this.requests.delete(request.id);
    this.requests.set(request.id, request);
    request.shown = true;
    const shown = [...this.requests.values()].filter((other) => other.shown);
    for (const pushedOut of shown.slice(0, Math.max(0, shown.length - MAX_SENDS))) {
      pushedOut.shown = false;
      this.clearTimerIn(this.leaving, pushedOut.id);
    }
    this.changed();
  }

  /** Something about the requests changed: the chips are drawn from them again. */
  private changed(): void {
    this.tidy();
    const sends: PcSend[] = [];
    for (const request of this.requests.values()) {
      if (!request.shown || !request.target || !chipPhase(request.phase)) continue;
      sends.push({
        id: request.id,
        text: request.text,
        target: request.target,
        phase: request.phase,
        sendAt: request.sendAt,
        ...(request.taskId ? { taskId: request.taskId } : {}),
      });
    }
    for (const id of [...this.leaving.keys()]) {
      if (!sends.some((send) => send.id === id)) this.clearTimerIn(this.leaving, id);
    }
    const before = this.held.get().sends;
    const same =
      before.length === sends.length &&
      before.every((send, index) => {
        const now = sends[index]!;
        return (
          send.id === now.id &&
          send.text === now.text &&
          send.phase === now.phase &&
          send.sendAt === now.sendAt &&
          send.taskId === now.taskId &&
          send.target.sessionId === now.target.sessionId
        );
      });
    if (!same) this.held.set({ sends });
    this.follow();
  }

  private clearTimerIn(timers: Map<string, unknown>, id: string): void {
    const timer = timers.get(id);
    if (timer !== undefined) this.clearTimer(timer);
    timers.delete(id);
  }

  private tasks(): readonly AgentTask[] {
    return this.deps.hub()?.getState().snapshot.tasks ?? [];
  }

  /** How long a send stays from now on, or null while it is not one to leave by itself. */
  private shownFor(send: PcSend, tasks: readonly AgentTask[]): number | null {
    if (send.phase === 'not_sent') return this.deps.notSentShownMs ?? null;
    if (send.phase !== 'sent' && send.phase !== 'offline') return null;
    return pcSendView(send, tasks, this.now()).finished ? FINISHED_SHOWN_MS : null;
  }

  /** After anything changes: finished sends are set to leave, and a wait to be picked up is watched. */
  private follow(): void {
    const { sends } = this.held.get();
    const tasks = this.tasks();
    // A send whose task is answered, or that could not go anywhere, stays a little, then goes.
    for (const send of sends) {
      if (this.leaving.has(send.id)) continue;
      const shown = this.shownFor(send, tasks);
      if (shown === null) continue;
      this.leaving.set(
        send.id,
        this.setTimer(() => {
          this.leaving.delete(send.id);
          this.dismiss(send.id);
        }, shown),
      );
    }
    // While a sent request waits to be picked up, the chip is redrawn once the wait is long enough to say so.
    const waitingPickup = sends.some(
      (s) => s.phase === 'sent' && !tasks.some((t) => t.task_id === s.taskId && t.status !== 'queued'),
    );
    if (waitingPickup && this.pickupTimer === null) {
      this.pickupTimer = this.setTimer(() => {
        this.pickupTimer = null;
        this.held.set({ now: this.now() });
        this.follow();
      }, PICKUP_TICK_MS);
    } else if (!waitingPickup && this.pickupTimer !== null) {
      this.clearTimer(this.pickupTimer);
      this.pickupTimer = null;
    }
  }
}
