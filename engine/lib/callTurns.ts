/**
 * Taking turns in a call, without a phone: who is talking, and what the
 * phone does about it.
 *
 * Half-duplex. The phone's recogniser listens while it is their turn; their
 * turn ends with the recogniser's finished sentence and a short wait for more
 * words, and its text goes to the far side of the call (`heard`; it runs in
 * the app on the core, lib/callEngine.ts, where it once was a server at the
 * end of a WebSocket, hence "server" below). The recogniser is then
 * stopped, so it never hears her through the speaker, and started again once
 * the last sentence of her reply has been said (`listening`). Tapping her, or
 * the stop control, cuts her off (`interrupt`) and listens again. A sentence
 * of hers that was cut off is not reported as played, and the rest of that
 * reply is dropped when it arrives.
 *
 * `step` takes the call as it is and one thing that happened, and returns the
 * call as it is now and what the phone must do (effects). The call hook
 * (hooks/useCall.ts) does those things and feeds back what happens. Nothing
 * here touches the phone, so the whole of it is tested without one.
 */
import type { StageState } from '../avatar/protocol.ts';
import type { CaptionTiming } from './captions.ts';
import {
  beginNext,
  type ClipQueue,
  clear,
  EMPTY_QUEUE,
  enqueue,
  finish,
  idle,
  readingMs,
  started,
  toWords,
} from './clipQueue.ts';
import type { ConversationLine } from './conversation.ts';
import { type Heard, hear, heardEnough, heardText, NOTHING_HEARD } from './dictation.ts';
import {
  type CallEndingReason,
  type CallPhoneMessage,
  type CallServerMessage,
  DEFAULT_EMOTION,
  type Emotion,
  MAX_HEARD_CHARS,
} from './voiceProtocol.ts';

/** A refusal that ended the call as it closed (lib/callEngine.ts). */
export type ClosedBy = 'not_invited' | 'daily_limit' | 'unauthorized' | null;

/**
 * After the recogniser finishes a sentence, how long to wait for more words
 * before their turn is over. The recogniser has already waited for a pause.
 */
export const END_OF_TURN_MS = 700;
/**
 * A guess the recogniser never finishes (it stalled) is taken as said after
 * this long with nothing new.
 */
export const STALE_GUESS_MS = 2500;
/** No `ready` this long after the call was asked for: nobody is answering. */
export const READY_TIMEOUT_MS = 15_000;
/** After her goodbye, the server closes the call; if it does not by now, the phone does. */
export const CLOSE_WAIT_MS = 5_000;
/** Waiting on her reply this long with nothing from the server: stop waiting and listen. */
export const QUIET_TIMEOUT_MS = 25_000;
/** A clip handed to the stage that has not started by now is not going to. */
export const START_TIMEOUT_MS = 8_000;
/** Response times kept for the median shown in a call. */
const LATENCY_KEPT = 50;

export type CallPhase =
  /** Asked for; no `ready` yet. */
  | 'connecting'
  /** Their turn: the recogniser is on (unless muted). */
  | 'listening'
  /** Their turn went; her reply has not started. */
  | 'thinking'
  /** Her turn: a sentence is being said, or more are on their way. */
  | 'speaking'
  /** The server is ending the call: her goodbye, then it closes. */
  | 'ending'
  | 'over';

/** How a call finished. */
export type CallOutcome =
  /** They hung up, left the app, or left the screen. */
  | { kind: 'hung_up' }
  /** The server ended it, for this reason. */
  | { kind: 'ended'; reason: CallEndingReason }
  /** The connection went without a goodbye. There is no resuming it. */
  | { kind: 'dropped' }
  /** The server would not start it. */
  | { kind: 'refused'; refusal: 'not_invited' | 'daily_limit' | 'busy' | 'unauthorized' }
  /** Nobody answered, or the phone stopped hearing them. */
  | { kind: 'failed'; why: 'no_answer' | 'stopped_hearing' };

export interface CallLatency {
  /** From their turn going to her voice starting, this turn. */
  turnMs: number;
  medianMs: number;
  turns: number;
}

export interface CallState {
  /** Unique to this call on this phone: ids of its lines and clips start with it. */
  tag: string;
  phase: CallPhase;
  /** What `ready` said, and when. Null until then. */
  ready: { callId: string; maxSeconds: number; silenceSeconds: number; at: number } | null;
  muted: boolean;
  queue: ClipQueue;
  /**
   * The newest turn the server has spoken of. Starts at 0, her opening line's
   * turn, whether or not she has one: their first turn is answered as turn 1.
   */
  latestTurn: number;
  /** Their turn was sent and no newer turn of hers has begun. */
  awaitingAnswer: boolean;
  /** Turns up to this one were cut off: anything more of them is dropped. */
  droppedThrough: number;
  /** Turns up to this one are finished (`turn_done`). */
  doneThrough: number;
  /** Set once the server says the call is ending. */
  ending: CallEndingReason | null;
  /** The connection has closed. */
  closed: boolean;
  /** The last `error` the server sent. */
  lastError: string | null;
  /** What the recogniser has heard this turn of theirs. */
  heard: Heard;
  heardChangedAt: number;
  /** How many turns of theirs have been sent. Their lines are numbered with it. */
  turnsSent: number;
  /** When their last turn was sent, until her voice answers it. */
  sentAt: number | null;
  /** Their last turn, for its caption while she thinks. */
  yourLast: { id: string; text: string; at: number } | null;
  /** Her line for the turn being said, as far as it has been said. */
  herLine: { turn: number; text: string; emotion: Emotion } | null;
  /** Her voice has been heard in the turn being said. */
  voicedThisTurn: boolean;
  /** Her last sentence, said to its end, for its caption to linger. */
  lastSaid: { id: string; text: string; endedAt: number } | null;
  /** How she feels in the sentence handed to the stage. */
  emotion: Emotion;
  /**
   * Her avatar's extra expression, from the sentence that last had one, until
   * her turn is over. `key` is that sentence's: the same expression on a later
   * sentence is shown afresh.
   */
  expression: { id: string; key: string } | null;
  latency: CallLatency | null;
  latencies: readonly number[];
  outcome: CallOutcome | null;
}

/** What the phone must do. */
export type CallEffect =
  | { kind: 'send'; message: CallPhoneMessage }
  /** Start the recogniser. */
  | { kind: 'listen' }
  | { kind: 'stop_listening' }
  /** (Re)start the end-of-turn timer; `turn_end_due` when it runs out. */
  | { kind: 'arm_turn_end'; ms: number }
  | { kind: 'disarm_turn_end' }
  /** Hand a clip to the stage; it reports `started` and then `ended` or `failed` under `id`. */
  | { kind: 'play'; id: string; audio: string; mime: string }
  /** Words are up without a voice; `words_done` with `id` after `ms`. */
  | { kind: 'show_words'; id: string; ms: number }
  | { kind: 'stop_playback' }
  /** `close_wait_due` after `ms`, unless the call is over first. */
  | { kind: 'arm_close_wait'; ms: number }
  /** Put this line in the conversation, or replace the one with its id. */
  | { kind: 'line'; line: ConversationLine }
  /** Take a line out of the conversation: words that never went. */
  | { kind: 'unline'; id: string }
  /** The call is over: release everything it holds. */
  | { kind: 'over'; outcome: CallOutcome };

export type CallEvent =
  | { type: 'server'; message: CallServerMessage }
  /** The far side is gone (lib/callEngine.ts), after its last message. */
  | { type: 'closed'; refused: ClosedBy }
  | { type: 'transcript'; text: string; isFinal: boolean }
  | { type: 'turn_end_due' }
  /** The recogniser stopped by itself (it cannot hear any more). */
  | { type: 'recogniser_gone' }
  | { type: 'playback'; id: string; status: 'started' | 'ended' | 'failed'; durationMs?: number }
  /** A clip did not start in time. */
  | { type: 'clip_stuck'; id: string }
  | { type: 'words_done'; id: string }
  | { type: 'cancel_update'; turn: number }
  | { type: 'interrupt' }
  | { type: 'hang_up' }
  | { type: 'toggle_mute' }
  | { type: 'ready_timeout' }
  | { type: 'close_wait_due' }
  /** Waited on her too long with nothing from the server. */
  | { type: 'quiet_timeout' };

export interface Step {
  state: CallState;
  effects: CallEffect[];
}

export function newCall(tag: string): CallState {
  return {
    tag,
    phase: 'connecting',
    ready: null,
    muted: false,
    queue: EMPTY_QUEUE,
    latestTurn: 0,
    awaitingAnswer: false,
    droppedThrough: -1,
    doneThrough: -1,
    ending: null,
    closed: false,
    lastError: null,
    heard: NOTHING_HEARD,
    heardChangedAt: 0,
    turnsSent: 0,
    sentAt: null,
    yourLast: null,
    herLine: null,
    voicedThisTurn: false,
    lastSaid: null,
    emotion: DEFAULT_EMOTION,
    expression: null,
    latency: null,
    latencies: [],
    outcome: null,
  };
}

function yourLineId(s: CallState): string {
  return `${s.tag}-you-${s.turnsSent}`;
}

function herLineId(s: CallState, turn: number): string {
  return `${s.tag}-her-${turn}`;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/** A step being worked out: the call is copied once, then changed in place. */
class Draft {
  readonly s: CallState;
  readonly now: number;
  readonly effects: CallEffect[] = [];

  constructor(state: CallState, now: number) {
    this.s = { ...state };
    this.now = now;
  }

  do(effect: CallEffect): void {
    this.effects.push(effect);
  }

  send(message: CallPhoneMessage): void {
    // Nothing can be sent once the connection has closed.
    if (!this.s.closed) this.do({ kind: 'send', message });
  }

  done(): Step {
    return { state: this.s, effects: this.effects };
  }

  /** Their turn: the recogniser on (unless muted), and the server told. */
  listen(): void {
    const s = this.s;
    s.phase = 'listening';
    s.heard = NOTHING_HEARD;
    s.heardChangedAt = this.now;
    s.herLine = null;
    s.voicedThisTurn = false;
    s.expression = null; // She has stopped: her face settles back.
    if (!s.muted) this.do({ kind: 'listen' });
    this.send({ type: 'listening' });
  }

  /** Stop listening, and forget words of theirs that never went. */
  stopHearing(): void {
    const s = this.s;
    this.do({ kind: 'stop_listening' });
    this.do({ kind: 'disarm_turn_end' });
    if (heardText(s.heard) !== '') this.do({ kind: 'unline', id: yourLineId(s) });
    s.heard = NOTHING_HEARD;
  }

  /** Their turn is over: what was heard goes to the server, and she answers. */
  sendTurn(): void {
    const s = this.s;
    const text = heardText(s.heard, MAX_HEARD_CHARS);
    this.do({ kind: 'stop_listening' });
    this.do({ kind: 'disarm_turn_end' });
    if (text === '') {
      s.heard = NOTHING_HEARD;
      return;
    }
    const id = yourLineId(s);
    this.do({ kind: 'line', line: { id, speaker: 'user', text } });
    this.send({ type: 'heard', text });
    s.turnsSent += 1;
    s.heard = NOTHING_HEARD;
    s.awaitingAnswer = true;
    s.sentAt = this.now;
    s.yourLast = { id, text, at: this.now };
    s.lastSaid = null;
    s.phase = 'thinking';
  }

  over(outcome: CallOutcome): void {
    const s = this.s;
    s.phase = 'over';
    s.outcome = outcome;
    s.queue = clear();
    s.expression = null;
    this.do({ kind: 'over', outcome });
  }

  /** Her line for the turn being said grows by a sentence, as it is said or shown. */
  grow(text: string, turn: number, emotion: Emotion): void {
    const s = this.s;
    if (text === '') return;
    const before = s.herLine && s.herLine.turn === turn ? s.herLine.text : '';
    s.herLine = { turn, text: before === '' ? text : `${before} ${text}`, emotion };
    this.do({
      kind: 'line',
      line: { id: herLineId(s, turn), speaker: 'agent', text: s.herLine.text, emotion },
    });
  }

  /** Begin her next sentence, or, with none waiting, see whose turn it is. */
  next(): void {
    const s = this.s;
    if (!s.ready) return; // Said once the call is up.
    const { queue, begun } = beginNext(s.queue, s.tag, this.now);
    if (!begun) {
      this.settle();
      return;
    }
    s.queue = queue;
    const { sentence } = begun;
    if (!s.herLine || s.herLine.turn !== sentence.turn) {
      s.herLine = { turn: sentence.turn, text: '', emotion: sentence.emotion };
      s.voicedThisTurn = false;
    }
    if (s.phase !== 'ending') s.phase = 'speaking';
    if (begun.mode === 'voice') {
      this.do({ kind: 'play', id: begun.id, audio: sentence.audio, mime: sentence.mime });
    } else {
      this.showWords(begun.id, sentence.text, sentence.turn, sentence.emotion);
    }
  }

  showFace(id: string): void {
    const current = this.s.queue.current;
    if (current?.id !== id) return;
    this.s.emotion = current.sentence.emotion;
    if (current.sentence.expression) this.s.expression = { id: current.sentence.expression, key: id };
  }

  showWords(id: string, text: string, turn: number, emotion: Emotion): void {
    this.showFace(id);
    this.do({ kind: 'show_words', id, ms: readingMs(text) });
    this.grow(text, turn, emotion);
  }

  /** Nothing is being said: whose turn is it? */
  settle(): void {
    const s = this.s;
    if (!idle(s.queue)) return;
    if (s.closed) {
      this.over(s.ending ? { kind: 'ended', reason: s.ending } : { kind: 'dropped' });
      return;
    }
    if (s.ending) {
      s.phase = 'ending';
      this.do({ kind: 'arm_close_wait', ms: CLOSE_WAIT_MS });
      return;
    }
    if (
      (s.phase === 'speaking' || s.phase === 'thinking') &&
      !s.awaitingAnswer &&
      s.doneThrough >= s.latestTurn
    ) {
      this.listen();
    }
  }

  /** Cut her off: drop what she is saying and what is still to come of it, and listen. */
  cutOff(): void {
    const s = this.s;
    this.send({ type: 'interrupt' });
    this.do({ kind: 'stop_playback' });
    s.queue = clear();
    s.droppedThrough = Math.max(s.droppedThrough, s.latestTurn + (s.awaitingAnswer ? 1 : 0));
    s.awaitingAnswer = false;
    s.sentAt = null;
    s.lastSaid = null;
    s.yourLast = null;
    this.listen();
  }

  /** A newer turn of hers has begun. */
  turnBegins(turn: number): void {
    const s = this.s;
    if (turn > s.latestTurn) {
      s.latestTurn = turn;
      s.awaitingAnswer = false;
    }
  }
}

function onServer(d: Draft, message: CallServerMessage): void {
  const s = d.s;
  switch (message.type) {
    case 'ready':
      if (s.ready) return;
      s.ready = {
        callId: message.callId,
        maxSeconds: message.maxSeconds,
        silenceSeconds: message.silenceSeconds,
        at: d.now,
      };
      // Her opening line, if it came first, is said before they are listened to.
      if (idle(s.queue)) d.listen();
      else d.next();
      return;
    case 'thinking':
      if (message.turn <= s.droppedThrough) return;
      d.turnBegins(message.turn);
      return;
    case 'say': {
      const { turn } = message;
      if (turn <= s.droppedThrough) return; // The rest of a reply that was cut off.
      d.turnBegins(turn);
      if (s.phase === 'listening') {
        // Her turn, by herself (she opens the call, or asks if they are still there).
        // Words of theirs already finished still go, and are answered after.
        if (s.heard.finished.length > 0) {
          d.sendTurn();
        } else {
          d.stopHearing();
          s.phase = 'speaking';
        }
      }
      s.queue = enqueue(s.queue, {
        turn,
        seq: message.seq,
        text: message.text,
        emotion: message.emotion,
        ...(message.expression ? { expression: message.expression } : {}),
        audio: message.audio,
        mime: message.mime,
      });
      if (s.queue.current === null) d.next();
      return;
    }
    case 'turn_done':
      if (message.turn <= s.droppedThrough) return;
      d.turnBegins(message.turn); // A turn with nothing to say is still an answer.
      s.doneThrough = Math.max(s.doneThrough, message.turn);
      if (s.phase === 'thinking' || s.phase === 'speaking') d.settle();
      return;
    case 'call_ending':
      if (s.ending) return;
      s.ending = message.reason;
      if (!s.ready) return; // Said when it closes.
      if (s.phase === 'listening') d.stopHearing();
      // What she is saying is let finish; her goodbye, if any, follows.
      s.phase = 'ending';
      d.settle();
      return;
    case 'error':
      s.lastError = message.detail;
      if (s.ready) return; // About one message; the call goes on.
      if (
        message.detail === 'not_invited' ||
        message.detail === 'daily_limit' ||
        message.detail === 'busy'
      ) {
        d.over({ kind: 'refused', refusal: message.detail });
      }
      return;
  }
}

function onClosed(d: Draft, refused: ClosedBy): void {
  const s = d.s;
  s.closed = true;
  if (!s.ready) {
    const error = s.lastError;
    if (refused === 'not_invited' || error === 'not_invited') {
      d.over({ kind: 'refused', refusal: 'not_invited' });
    } else if (refused === 'daily_limit' || error === 'daily_limit') {
      d.over({ kind: 'refused', refusal: 'daily_limit' });
    } else if (refused === 'unauthorized') {
      d.over({ kind: 'refused', refusal: 'unauthorized' });
    } else if (error === 'busy') {
      d.over({ kind: 'refused', refusal: 'busy' });
    } else if (s.ending) {
      d.over({ kind: 'ended', reason: s.ending });
    } else {
      d.over({ kind: 'failed', why: 'no_answer' });
    }
    return;
  }
  if (refused === 'not_invited' || refused === 'unauthorized') {
    d.over({ kind: 'refused', refusal: refused });
    return;
  }
  if (refused === 'daily_limit' && !s.ending) s.ending = 'daily_limit';
  if (!s.ending) {
    // Gone without a goodbye. What she was saying stops with it.
    d.over({ kind: 'dropped' });
    return;
  }
  // Her goodbye may still be being said: it is let finish.
  if (s.phase === 'listening') d.stopHearing();
  d.settle();
}

function onTranscript(d: Draft, text: string, isFinal: boolean): void {
  const s = d.s;
  if (s.phase !== 'listening' || s.muted) return;
  const heard = hear(s.heard, text, isFinal);
  if (heard === s.heard) return;
  s.heard = heard;
  s.heardChangedAt = d.now;
  const words = heardText(heard, MAX_HEARD_CHARS);
  if (words !== '') {
    d.do({ kind: 'line', line: { id: yourLineId(s), speaker: 'user', text: words } });
  }
  if (heardEnough(heard, MAX_HEARD_CHARS)) {
    d.sendTurn(); // As much as one turn holds.
  } else if (words !== '') {
    d.do({ kind: 'arm_turn_end', ms: isFinal ? END_OF_TURN_MS : STALE_GUESS_MS });
  }
}

function onPlayback(
  d: Draft,
  id: string,
  status: 'started' | 'ended' | 'failed',
  durationMs: number | undefined,
): void {
  const s = d.s;
  const current = s.queue.current;
  if (!current || current.id !== id || current.mode !== 'voice') return; // Old news.
  const { sentence } = current;
  if (status === 'started') {
    const queue = started(s.queue, id, d.now, durationMs ?? 0);
    if (queue === s.queue) return;
    s.queue = queue;
    d.showFace(id);
    s.voicedThisTurn = true;
    s.lastSaid = null;
    s.yourLast = null;
    if (s.sentAt !== null) {
      const turnMs = Math.max(0, d.now - s.sentAt);
      s.latencies = [...s.latencies, turnMs].slice(-LATENCY_KEPT);
      s.latency = { turnMs, medianMs: median(s.latencies), turns: s.latencies.length };
      s.sentAt = null;
    }
    d.grow(sentence.text, sentence.turn, sentence.emotion);
    return;
  }
  if (status === 'ended' && current.startedAt !== null) {
    s.queue = finish(s.queue, id).queue;
    d.send({ type: 'played', turn: sentence.turn, seq: sentence.seq });
    s.lastSaid = { id, text: sentence.text, endedAt: d.now };
    d.next();
    return;
  }
  // Failed, or over before a sound of it was heard: its words instead.
  s.queue = toWords(s.queue, id, d.now);
  d.showWords(id, sentence.text, sentence.turn, sentence.emotion);
}

export function step(state: CallState, event: CallEvent, now: number): Step {
  if (state.phase === 'over') return { state, effects: [] };
  const d = new Draft(state, now);
  const s = d.s;

  switch (event.type) {
    case 'server':
      onServer(d, event.message);
      break;
    case 'closed':
      onClosed(d, event.refused);
      break;
    case 'transcript':
      onTranscript(d, event.text, event.isFinal);
      break;
    case 'turn_end_due':
      if (s.phase === 'listening' && !s.muted) d.sendTurn();
      break;
    case 'recogniser_gone':
      d.send({ type: 'end' });
      d.over({ kind: 'failed', why: 'stopped_hearing' });
      break;
    case 'playback':
      onPlayback(d, event.id, event.status, event.durationMs);
      break;
    case 'clip_stuck': {
      const current = s.queue.current;
      if (current?.id === event.id && current.mode === 'voice' && current.startedAt === null) {
        d.do({ kind: 'stop_playback' });
        onPlayback(d, event.id, 'failed', undefined);
      }
      break;
    }
    case 'words_done': {
      const current = s.queue.current;
      if (current?.id !== event.id || current.mode !== 'words') break;
      s.queue = finish(s.queue, event.id).queue;
      d.send({ type: 'played', turn: current.sentence.turn, seq: current.sentence.seq });
      s.lastSaid = { id: current.id, text: current.sentence.text, endedAt: now };
      d.next();
      break;
    }
    case 'cancel_update': {
      // The engine already stopped this update. Sending a generic interrupt
      // could cut off the person's next turn, or discard a partial transcript.
      const { turn } = event;
      const current = s.queue.current?.sentence.turn === turn;
      if (current) d.do({ kind: 'stop_playback' });
      s.queue = {
        current: current ? null : s.queue.current,
        waiting: s.queue.waiting.filter((sentence) => sentence.turn !== turn),
      };
      s.droppedThrough = Math.max(s.droppedThrough, turn);
      s.doneThrough = Math.max(s.doneThrough, turn);
      if (s.herLine?.turn === turn) {
        s.herLine = null;
        s.lastSaid = null;
        s.expression = null;
      }
      if (s.phase === 'speaking' && !s.queue.current) {
        if (s.awaitingAnswer && idle(s.queue)) s.phase = 'thinking';
        else d.next();
      }
      break;
    }
    case 'interrupt':
      if (s.phase === 'ending') {
        d.do({ kind: 'stop_playback' });
        d.send({ type: 'end' });
        d.over({ kind: 'ended', reason: s.ending ?? 'server' });
      } else if (s.phase === 'thinking' || s.phase === 'speaking') {
        d.cutOff();
      }
      break;
    case 'quiet_timeout':
      if (waitingOnServer(s)) d.cutOff();
      break;
    case 'hang_up':
      d.send({ type: 'end' });
      d.over({ kind: 'hung_up' });
      break;
    case 'toggle_mute':
      if (!s.ready || s.phase === 'ending') break;
      s.muted = !s.muted;
      if (s.phase !== 'listening') break;
      if (s.muted) {
        d.stopHearing();
      } else {
        d.do({ kind: 'listen' });
        d.send({ type: 'listening' });
      }
      break;
    case 'ready_timeout':
      if (s.phase === 'connecting') {
        d.send({ type: 'end' });
        d.over({ kind: 'failed', why: 'no_answer' });
      }
      break;
    case 'close_wait_due':
      if (s.phase === 'ending' && idle(s.queue)) {
        d.over({ kind: 'ended', reason: s.ending ?? 'server' });
      }
      break;
  }
  return d.done();
}

// --- what the screen shows ------------------------------------------------------------

/** Waiting on the server for her: nothing being said, her reply not finished. */
export function waitingOnServer(s: CallState): boolean {
  return (s.phase === 'thinking' || s.phase === 'speaking') && idle(s.queue) && !s.ending;
}

/**
 * How she stands. Never the speaking pose before her voice is heard: until
 * the first sound of a reply she is thinking; between its sentences she
 * stays as she was speaking (her mouth follows her voice alone).
 */
export function stageStateOf(s: CallState): StageState {
  const current = s.queue.current;
  if (current) {
    if (current.mode === 'voice' && (current.startedAt !== null || s.voicedThisTurn)) return 'speaking';
    if (current.mode === 'words') return 'idle';
    return s.phase === 'ending' ? 'idle' : 'thinking';
  }
  switch (s.phase) {
    case 'listening':
      return 'listening';
    case 'thinking':
      return 'thinking';
    case 'speaking':
      return s.voicedThisTurn ? 'speaking' : 'thinking';
    default:
      return 'idle';
  }
}

/** Her voice is being heard right now. */
export function herVoiceOn(s: CallState): boolean {
  const current = s.queue.current;
  return current !== null && current.mode === 'voice' && current.startedAt !== null;
}

/**
 * The caption under her: their words as the recogniser hears them, then her
 * sentence in step with her voice (or as words to read when it has none),
 * lingering a moment after she stops.
 */
export function captionOf(s: CallState): { line: ConversationLine; timing: CaptionTiming } | null {
  if (s.phase === 'over') return null;
  const yours = heardText(s.heard, MAX_HEARD_CHARS);
  if (s.phase === 'listening' && yours !== '') {
    return {
      line: { id: `${s.tag}-you-${s.turnsSent}`, speaker: 'user', text: yours },
      timing: { kind: 'live', changedAt: s.heardChangedAt, speaking: false },
    };
  }
  const current = s.queue.current;
  if (current && current.sentence.text !== '') {
    const line: ConversationLine = {
      id: current.id,
      speaker: 'agent',
      text: current.sentence.text,
      emotion: current.sentence.emotion,
    };
    if (current.mode === 'words') return { line, timing: { kind: 'written', since: current.since } };
    if (current.startedAt !== null) {
      return {
        line,
        timing: { kind: 'voiced', startedAt: current.startedAt, durationMs: current.durationMs },
      };
    }
    return { line, timing: { kind: 'waiting', since: current.since } };
  }
  if (s.lastSaid) {
    return {
      line: { id: s.lastSaid.id, speaker: 'agent', text: s.lastSaid.text },
      timing: { kind: 'heard', endedAt: s.lastSaid.endedAt },
    };
  }
  if (s.yourLast && s.phase === 'thinking') {
    return {
      line: { id: s.yourLast.id, speaker: 'user', text: s.yourLast.text },
      timing: { kind: 'live', changedAt: s.yourLast.at, speaking: false },
    };
  }
  return null;
}
