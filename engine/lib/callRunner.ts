/**
 * One call with her, run: what the phone and the desktop both do around the
 * call's turn-taking (lib/callTurns.ts) and its far side (lib/callEngine.ts).
 *
 * `callTurns` says whose turn it is and what to do about it; this does those
 * things and tells it what happened. It holds the call as it is, the far
 * side, and the waits (for their turn to end, for words shown without a
 * voice to be read, for a clip to start, for her goodbye to close the call,
 * for the call to be answered, for a far side gone quiet), and it tells them
 * talking over her from her own voice coming back (lib/bargeIn.ts).
 *
 * What differs from one platform to the next comes in from outside: the ears
 * (the phone's recogniser, the browser's, the desktop's own), the stage that
 * plays her voice, what the far side needs to write and voice her replies,
 * and what the platform is told (the conversation's lines, the call after
 * every step, how it ended). Nothing here touches a platform, so it is tested
 * without one.
 */
import { judgeBargeIn, theirWords } from './bargeIn.ts';
import { CallEngine, type CallEngineDeps, type SaidOutcome } from './callEngine.ts';
import {
  type CallEffect,
  type CallEvent,
  type CallOutcome,
  type CallState,
  newCall,
  QUIET_TIMEOUT_MS,
  READY_TIMEOUT_MS,
  START_TIMEOUT_MS,
  step,
  waitingOnServer,
} from './callTurns.ts';
import type { ConversationLine } from './conversation.ts';

/**
 * The platform's ears: its microphone and its recogniser. They are told when
 * to hear, and say what they heard through `heard` (on their turn),
 * `heardOverHer` (on hers) and `earsGone`.
 */
export interface CallEars {
  /**
   * Their turn: hear them. `cutIn`: they took it by talking over her, and the
   * sentence they are still saying is theirs.
   */
  listen: (cutIn: boolean) => void;
  /**
   * Her turn, and they are not muted: ears that can go on hearing do, and
   * what they hear is only checked for them talking over her (`heardOverHer`).
   * Ears that cannot stop here.
   */
  hold: () => void;
  /** Hear nothing: they muted, or the call is over. */
  stop: () => void;
}

/** Where her voice is played. */
export interface CallStage {
  /**
   * Play a clip. What becomes of it comes back through `playback`, under
   * `id`. False when there is nothing to play it on: its words are shown
   * instead.
   */
  play: (id: string, audio: string, mime: string) => boolean | void;
  /** Her voice stops, and no clip is left waiting. */
  stop: () => void;
}

/** What the far side of a call needs (lib/callEngine.ts), but for hearing back from it: that is wired here. */
export type CallFarSide = Omit<CallEngineDeps, 'onMessage' | 'onClosed' | 'onUpdateCancelled'>;

export interface CallRunnerOptions {
  /** A call's tag starts with this, and with it the ids of its lines and clips: `playback` knows a call's clip by it. */
  prefix: string;
  ears: CallEars;
  stage: CallStage;
  /** A line of the call for the conversation, given again with the same id as it grows. */
  onLine: (line: ConversationLine) => void;
  /** A line of theirs that never went (she started talking over a half-said sentence). */
  onUnline?: (id: string) => void;
  /** The call after each step, for what the platform shows. */
  onState: (state: CallState) => void;
  /**
   * The call is over, and everything it held is let go: how it ended, and the
   * call as it ended. `outcome` is null when it was let go of without ending
   * (`release`).
   */
  onOver: (outcome: CallOutcome | null, ended: CallState) => void;
  /**
   * Asked before something heard counts as their turn: false when it was not
   * said to her (the desktop, while they are on a call with friends).
   */
  takes?: (text: string, isFinal: boolean) => boolean;
  /** Asked before them talking over her cuts her off: false when it was not meant to. */
  stops?: (text: string) => boolean;
  /** Their turn again: the ears were just told to hear them. */
  onListening?: () => void;
  /** Their words as they count for their turn, just before the turn takes them. */
  onHeard?: (text: string, isFinal: boolean) => void;
  /** Notes for a log: when their turn ended, and when they cut in. */
  log?: (message: string) => void;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

type TimerName = 'turnEnd' | 'words' | 'startGuard' | 'noStage' | 'closeWait' | 'ready' | 'quiet';

/** Her words a recogniser may be hearing back now: her turn so far, and the sentence being said. */
function herWordsNow(state: CallState): string {
  return [state.herLine?.text ?? '', state.queue.current?.sentence.text ?? ''].join(' ');
}

export class CallRunner {
  private readonly options: CallRunnerOptions;
  private readonly now: () => number;
  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly dropTimer: (timer: unknown) => void;

  private call: CallState | null = null;
  /** The far side of the call. */
  private engine: CallEngine | null = null;
  private readonly timers = new Map<TimerName, unknown>();
  /** The clip handed to the stage that has not been heard of since. */
  private startGuardId: string | null = null;
  /**
   * They cut in by talking over her: her words when they did, stripped from
   * the sentence they are still saying, until it is finished.
   */
  private barge: { her: string; open: boolean } | null = null;

  constructor(options: CallRunnerOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.dropTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  /** The call as it is. Null when there is none. */
  get state(): CallState | null {
    return this.call;
  }

  /**
   * Ask for a call. `state` is the new call when this returns; nothing is
   * told of it until its first step. A call already under way is left as it is.
   */
  start(farSide: CallFarSide): void {
    if (this.call) return;
    const callId = `${this.options.prefix}${this.now().toString(36)}`;
    this.call = newCall(callId);
    const engine: CallEngine = new CallEngine({
      ...farSide,
      onMessage: (message) => {
        if (this.engine !== engine) return;
        this.clearTimer('quiet'); // The far side is there; any wait starts again from here.
        if (message.type === 'ready') this.clearTimer('ready');
        this.dispatch({ type: 'server', message });
      },
      onUpdateCancelled: (turn) => {
        if (this.engine === engine) this.dispatch({ type: 'cancel_update', turn });
      },
      onClosed: (refused) => {
        if (this.engine !== engine) return;
        this.dispatch({ type: 'closed', refused });
      },
    });
    this.engine = engine;
    this.later('ready', READY_TIMEOUT_MS, { type: 'ready_timeout' });
    void engine.start(callId);
  }

  hangUp(): void {
    this.dispatch({ type: 'hang_up' });
  }

  toggleMute(): void {
    this.dispatch({ type: 'toggle_mute' });
  }

  /** Cut her off (a tap on her, or the stop control), and listen again. */
  interrupt(): void {
    this.dispatch({ type: 'interrupt' });
  }

  /**
   * A turn of theirs typed instead of spoken, given to the call exactly as the
   * recogniser's finished sentence would be.
   */
  typed(text: string): void {
    const said = text.trim();
    if (said) this.dispatch({ type: 'transcript', text: said, isFinal: true });
  }

  /**
   * She brings up something that just happened (a note for her, see
   * ReplyOptions.update), at once if it is their turn and she is quiet. False
   * when now is not the moment, or there is no call: ask again later.
   */
  sayUpdate(note: string, outcome?: SaidOutcome, signal?: AbortSignal): boolean {
    return this.call?.phase === 'listening' ? (this.engine?.sayUpdate(note, outcome, signal) ?? false) : false;
  }

  /** Pause the silence and time limits while listening in on another call. */
  setListeningIn(active: boolean): void {
    this.engine?.setListeningIn(active);
  }

  /**
   * The stage says how a clip went: `durationSeconds`, with `started`, is how
   * much sound is about to be heard. False when the clip is not a call's (a
   * replay's, say): the news is for someone else.
   */
  playback(id: string, status: 'started' | 'ended' | 'failed', durationSeconds?: number): boolean {
    if (!id.startsWith(this.options.prefix)) return false;
    if (this.startGuardId === id) {
      this.clearTimer('startGuard');
      this.startGuardId = null;
    }
    this.dispatch({
      type: 'playback',
      id,
      status,
      durationMs: durationSeconds === undefined ? undefined : durationSeconds * 1000,
    });
    return true;
  }

  // --- what the ears heard ---------------------------------------------------------------

  /** Heard on their turn: a sentence so far, or finished. */
  heard(text: string, isFinal: boolean): void {
    if (!this.call) return;
    if (this.options.takes && !this.options.takes(text, isFinal)) return;
    const barge = this.barge;
    if (barge?.open) {
      // The sentence they cut in with: her words heard before theirs are not theirs.
      text = theirWords(text, barge.her);
      if (isFinal) barge.open = false;
    }
    this.options.onHeard?.(text, isFinal);
    this.dispatch({ type: 'transcript', text, isFinal });
  }

  /**
   * Heard while she talks: her voice from the speaker, or them talking over
   * her. The second cuts her off as a tap on her does, and what they said so
   * far starts their turn.
   */
  heardOverHer(text: string, isFinal: boolean): void {
    const state = this.call;
    if (!state || state.muted || (state.phase !== 'thinking' && state.phase !== 'speaking')) return;
    const her = herWordsNow(state);
    const verdict = judgeBargeIn(text, isFinal, her);
    if (!verdict.bargeIn) return;
    if (this.options.stops && !this.options.stops(text)) return;
    this.options.log?.('[call] talked over her: cut off');
    // The rest of their sentence, if it is still being said, comes as theirs.
    this.barge = { her, open: !isFinal };
    this.dispatch({ type: 'interrupt' });
    this.dispatch({ type: 'transcript', text: verdict.theirs, isFinal });
  }

  /** The ears stopped by themselves and cannot hear any more: the call ends. */
  earsGone(): void {
    this.dispatch({ type: 'recogniser_gone' });
  }

  /** Let go of everything a call holds, with no word on how it ended. Safe to call more than once. */
  release(): void {
    this.letGo(null);
  }

  // --- the call's steps and what they ask for ----------------------------------------------

  private dispatch(event: CallEvent): void {
    const before = this.call;
    if (!before) return;
    const { state, effects } = step(before, event, this.now());
    this.call = state;
    for (const effect of effects) this.run(effect);
    if (this.call !== state) return; // Released.
    // Waiting on her with nothing from the far side: not for ever.
    if (!waitingOnServer(state)) this.clearTimer('quiet');
    else if (!this.timers.has('quiet')) this.later('quiet', QUIET_TIMEOUT_MS, { type: 'quiet_timeout' });
    this.options.onState(state);
  }

  private run(effect: CallEffect): void {
    switch (effect.kind) {
      case 'send': {
        const engine = this.engine;
        const message = effect.message;
        if (message.type === 'heard') this.options.log?.('[timing] call: their turn ended');
        if (!engine || engine.isClosed) break;
        // Hanging up is taken at once, ahead of anything still queued, so it is
        // stored as theirs and not as the call dropping.
        if (message.type === 'end') void engine.stop('end');
        else void engine.take(message);
        break;
      }
      case 'listen':
        this.options.ears.listen(this.barge !== null);
        this.options.onListening?.();
        break;
      case 'stop_listening':
        // Her turn: the ears go on hearing, to catch them talking over her.
        // Muted means the microphone off.
        this.stopHearing(this.call !== null && !this.call.muted);
        break;
      case 'arm_turn_end':
        this.later('turnEnd', effect.ms, { type: 'turn_end_due' });
        break;
      case 'disarm_turn_end':
        this.clearTimer('turnEnd');
        break;
      case 'play':
        this.startGuardId = effect.id;
        this.later('startGuard', START_TIMEOUT_MS, { type: 'clip_stuck', id: effect.id });
        if (this.options.stage.play(effect.id, effect.audio, effect.mime) === false) {
          // Nothing to play it on. Said after this step, like every other outcome.
          this.later('noStage', 0, { type: 'playback', id: effect.id, status: 'failed' });
        }
        break;
      case 'show_words':
        this.later('words', effect.ms, { type: 'words_done', id: effect.id });
        break;
      case 'stop_playback':
        this.clearTimer('startGuard');
        this.startGuardId = null;
        this.options.stage.stop();
        break;
      case 'arm_close_wait':
        this.later('closeWait', effect.ms, { type: 'close_wait_due' });
        break;
      case 'line':
        this.options.onLine(effect.line);
        break;
      case 'unline':
        this.options.onUnline?.(effect.id);
        break;
      case 'over':
        this.letGo(effect.outcome);
        break;
    }
  }

  /** `keep`: the ears may go on hearing, for them talking over her. */
  private stopHearing(keep: boolean): void {
    this.barge = null;
    if (keep) this.options.ears.hold();
    else this.options.ears.stop();
  }

  private letGo(outcome: CallOutcome | null): void {
    const ended = this.call;
    this.call = null;
    const engine = this.engine;
    this.engine = null;
    // Its reply and voices stop; how the call ended is stored as it closes.
    // A call left without hanging up (a dropped turn, a stuck clip) ends here.
    if (engine && !engine.isClosed) void engine.stop('dropped');
    this.stopHearing(false);
    // Her voice stops with the call, and no clip of it is left waiting.
    if (ended) this.options.stage.stop();
    this.startGuardId = null;
    for (const name of [...this.timers.keys()]) this.clearTimer(name);
    if (ended) this.options.onOver(outcome, ended);
  }

  private later(name: TimerName, ms: number, event: CallEvent): void {
    this.clearTimer(name);
    this.timers.set(
      name,
      this.setTimer(() => {
        this.timers.delete(name);
        this.dispatch(event);
      }, ms),
    );
  }

  private clearTimer(name: TimerName): void {
    if (!this.timers.has(name)) return;
    this.dropTimer(this.timers.get(name));
    this.timers.delete(name);
  }
}
