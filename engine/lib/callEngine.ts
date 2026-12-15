/**
 * The far side of a call, run in the app, on the core and the Worker.
 *
 * The phone's turn-taking (lib/callTurns.ts) says what the person did
 * (`heard`, `played`, `interrupt`, `listening`, `end`) and is told what she
 * does (`ready`, `thinking`, `say`, `turn_done`, `call_ending`). The two
 * speak in messages, as they would over a socket, with no socket between.
 *
 * Each turn of theirs is answered by `core.reply` with `feature: 'call'`.
 * Each sentence of her reply is voiced through the Worker as soon as it is
 * whole (a few at once, at most), and handed over in order with its clip, so
 * she starts speaking after her first sentence, not after the whole reply.
 * A sentence whose voice failed is handed over without one, and the phone
 * shows its words. What she is kept as having said is what was played:
 * `keep` is told the sentences the phone reported played, when they next
 * speak, cut her off, go quiet, or the call ends.
 *
 * Decided here, as the server decided them before: the call's time limit,
 * and silence (after a while with nothing heard she asks if they are still
 * there, and after a second while she says goodbye). The day's cap is
 * checked before the call starts; a turn that crosses it finishes the
 * sentence being voiced, and the call ends (`daily_limit`).
 *
 * Nothing here touches the phone, so it is tested with the core's fakes.
 */
import type { Replying, ReplyOptions } from '../core/chat/reply.ts';
import type { CallEnd } from '../core/types.ts';
import { emotionOf } from '../core/voice/emotion.ts';
import type { Clip } from '../core/worker/client.ts';
import { WorkerError } from '../core/worker/errors.ts';
import { toBase64 } from './base64.ts';
import type { Turn } from './pcSends.ts';
import {
  type CallEndingReason,
  type CallPhoneMessage,
  type CallServerMessage,
  DEFAULT_EMOTION,
  type Emotion,
  MAX_HEARD_CHARS,
} from './voiceProtocol.ts';

// Lines the call itself says, not the character: never part of the conversation.
export const IDLE_PROMPT = 'Are you still there?';
export const GOODBYES: Partial<Record<CallEndingReason, string>> = {
  silence: "I'll let you go for now. Call me whenever you like.",
  time_limit: "We've been talking for a while, so I'm going to wrap up this call. Talk soon.",
  daily_limit: "That's all the talking I can do today. Talk to you tomorrow.",
};
export const SAY_AGAIN = 'Sorry, I lost my train of thought. Could you say that again?';
export const HELLO = "Hi, I'm here. What's on your mind?";

/** As the server had them: half an hour, 45 s before "still there?", 30 s more before goodbye. */
export const CALL_LIMITS = {
  maxSeconds: 30 * 60,
  idlePromptSeconds: 45,
  idleHangupSeconds: 30,
};
/** Clips being made at once for one reply, beyond the one being handed over. */
export const CLIPS_AHEAD = 2;
/** Turns of theirs taken in a minute: a runaway recogniser would cost model money. */
export const HEARD_PER_MINUTE = 30;

/** How a call ended, from the far side. */
export type Ending = 'end' | 'dropped' | 'silence' | 'time_limit' | 'daily_limit' | 'server';
const ENDED_BY: Record<Ending, CallEnd> = {
  end: 'person',
  dropped: 'dropped',
  silence: 'idle',
  time_limit: 'time_limit',
  daily_limit: 'time_limit',
  server: 'fault',
};
/** Endings the phone is told of: the rest it caused itself. */
const TOLD = new Set<Ending>(['silence', 'time_limit', 'daily_limit', 'server']);

/** What the phone says (lib/callTurns.ts `send`). */
export type PhoneSays = CallPhoneMessage;

/** Why a call was refused or cut by a refusal: the phone signs out, or says when calls are back. */
export type CallRefusal = 'not_invited' | 'daily_limit' | 'unauthorized';

/** Her voice saying a line, as the Worker client hands it over. */
export type { Clip };

export interface TurnTiming {
  turn: number;
  /** From the turn being asked for to her first whole sentence. Null when none came. */
  firstSentenceMs: number | null;
  /** To the first clip handed over with a voice. Null when none was. */
  firstClipMs: number | null;
  sentences: number;
}

export interface CallEngineDeps {
  /**
   * `core.reply`, for the character of this call. `asked` is the turn of
   * theirs she is answering: each thing heard is a turn of its own
   * (`Turn`, lib/pcSends.ts), with an id made here, and it goes with their
   * words to whoever acts on them. Null for a turn of her own (her opening
   * line, news she brings up).
   */
  reply: (options: Omit<ReplyOptions, 'characterId'>, asked: Turn | null) => Replying;
  /**
   * A turn of theirs has its answer, as far as they can tell: the phone has
   * played a sentence of her reply to it. Until then, the same thing said
   * again may be them saying it again: that is for whoever acts on what is
   * said (lib/pcSends.ts) to judge, not the call.
   */
  answered?: (turn: Turn) => void;
  /** An id for a turn of theirs, unlike any other's in this call or another (tests give their own). */
  turnId?: () => string;
  /** Her voice for a line (`characters.speakLine` with `feature: 'call'`). */
  speak: (text: string, emotion: Emotion, signal: AbortSignal) => Promise<Clip>;
  /**
   * Before the call starts: throws the Worker's refusal when the person is not
   * invited or is past the day's cap (`/v1/me/spending`), so the call is
   * refused before it is answered.
   */
  canStart: () => Promise<void>;
  /** `store.addCall` once it is over, so she knows next time how it ended. */
  addCall: (call: { startedAt: Date; endedAt: Date; endedBy: CallEnd; midSentence: boolean }) => Promise<unknown>;
  /** `core.readDue`, once it is over. */
  readDue?: () => void;
  /** Messages for the phone, as the server sent them. */
  onMessage: (message: CallServerMessage) => void;
  /** The source of a spoken update was replaced. Drop only this turn's unplayed clips. */
  onUpdateCancelled?: (turn: number) => void;
  /** The far side is gone, after its last message. `refused` when a refusal ended it. */
  onClosed: (refused: CallRefusal | null) => void;
  onTiming?: (timing: TurnTiming) => void;
  limits?: typeof CALL_LIMITS;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/** Told once how news taken into a call went: true when they heard some of it (see `sayUpdate`). */
export type SaidOutcome = (said: boolean) => void;

/** One turn of hers as the phone was handed it, and how much of it was played. */
interface Spoken {
  turn: number;
  /** The call's own lines (the idle prompt, a goodbye): never stored. */
  fixed: boolean;
  /** Each sentence as it was handed over, by its index. */
  sentences: string[];
  played: Set<number>;
  replying: Replying | null;
  /** Her turn before this one, stored as far as it was heard. Never rejects. */
  before: Promise<void>;
  /** For a turn that brings up news (`sayUpdate`): told once whether they heard it. Null once told, or for any other turn. */
  outcome: SaidOutcome | null;
  /** Detach the update's lifetime when the call moves on, including after voice generation. */
  unwatch?: () => void;
  /** Any unheard part of a withdrawn update is no longer relevant to the next reply. */
  withdrawn?: boolean;
  /** The turn of theirs that this one answers, until they have heard some of it (`CallEngineDeps.answered`). Null for a turn of her own. */
  asked: Turn | null;
}

export class CallEngine {
  private readonly deps: CallEngineDeps;
  private readonly limits: typeof CALL_LIMITS;
  private readonly now: () => number;
  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  private startedAt = new Date(0);
  private turns = -1;
  /** Things heard so far: each is a turn of theirs, with an id of its own. */
  private heardTurns = 0;
  /** Turns stopped by an interrupt: anything more of theirs is not handed over. */
  private readonly stopped = new Set<number>();
  private spoken: Spoken | null = null;
  private task: { done: Promise<void>; abort: AbortController } | null = null;
  private silence: unknown = null;
  /** When the phone last finished playing a sentence of hers (0: none yet). */
  private playedAt = 0;
  private clock: { timer: unknown; started: number } | null = null;
  private remainingMs: number;
  private listeningIn = false;
  private prompted = false;
  private heardAt: number[] = [];
  private ending: Ending | null = null;
  private closing: Promise<void> | null = null;
  private closed = false;
  private started = false;
  /** `ready` has been sent. */
  private answered = false;
  private inbox: Promise<void> = Promise.resolve();

  constructor(deps: CallEngineDeps) {
    this.deps = deps;
    this.limits = deps.limits ?? CALL_LIMITS;
    this.remainingMs = this.limits.maxSeconds * 1000;
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  /** Whether it has closed: nothing more comes from it. */
  get isClosed(): boolean {
    return this.closed;
  }

  /** Answer the call: refused (not invited, the day's cap) or `ready`, then her opening line. */
  async start(callId: string): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      await this.deps.canStart();
    } catch (error) {
      const kind = error instanceof WorkerError ? error.kind : null;
      if (kind === 'not_invited' || kind === 'daily_limit') {
        this.emit({ type: 'error', detail: kind });
        this.close(kind);
      } else if (kind === 'unauthorized') {
        this.close('unauthorized');
      } else {
        this.close(null); // Nobody answered: the phone says it could not start.
      }
      return;
    }
    if (this.closed) return; // Hung up while it was being asked.
    this.startedAt = new Date(this.now());
    this.answered = true;
    if (!this.listeningIn) this.startClock();
    this.emit({
      type: 'ready',
      callId,
      maxSeconds: this.limits.maxSeconds,
      silenceSeconds: this.limits.idlePromptSeconds,
    });
    this.startTurn('');
  }

  /**
   * What the phone said. Taken one after another, as the server read its
   * socket: a turn is let go of before the next one starts.
   */
  take(message: PhoneSays): Promise<void> {
    if (message.type === 'played') {
      // Counted the moment the phone says so, not in its turn behind what is
      // still waiting here: a turn started from this side meanwhile (news from
      // their computer, a silence) stores her line with this sentence in it.
      this.notePlayed(message.turn, message.seq);
      return this.inbox;
    }
    this.inbox = this.inbox.then(() => this.handle(message)).catch(() => undefined);
    return this.inbox;
  }

  private notePlayed(turn: number, seq: number): void {
    if (this.closed || this.ending) return;
    this.playedAt = this.now();
    const spoken = this.spoken;
    // A sentence shown as words (no clip, or one that never started) counts as said too.
    if (spoken && spoken.turn === turn && seq < spoken.sentences.length) {
      spoken.played.add(seq);
      if (spoken.fixed) return;
      // News she brought up has now been heard, whatever becomes of the rest of it.
      this.report(spoken, true);
      // And what they said has its answer.
      const asked = spoken.asked;
      spoken.asked = null;
      if (asked === null) return;
      try {
        this.deps.answered?.(asked);
      } catch {
        // Whoever was told deals with its own trouble; the call goes on.
      }
    }
  }

  /** Tells whoever handed in the news of this turn how it went. Once. */
  private report(spoken: Spoken, said: boolean): void {
    const outcome = spoken.outcome;
    if (!outcome) return;
    spoken.outcome = null;
    try {
      outcome(said);
    } catch {
      // Whoever asked deals with its own trouble; the call goes on.
    }
  }

  private async handle(message: PhoneSays): Promise<void> {
    if (this.closed || this.ending) return;
    switch (message.type) {
      case 'heard': {
        const text = message.text.replace(/\s+/g, ' ').trim().slice(0, MAX_HEARD_CHARS).trim();
        if (!text || !this.answered) return;
        const now = this.now();
        this.heardAt = this.heardAt.filter((at) => now - at < 60_000);
        if (this.heardAt.length >= HEARD_PER_MINUTE) {
          this.emit({ type: 'error', detail: 'rate_limited' });
          return;
        }
        this.heardAt.push(now);
        await this.interrupt();
        if (this.closed || this.ending) return;
        this.prompted = false;
        this.startTurn(text);
        return;
      }
      case 'interrupt':
        await this.interrupt();
        return;
      case 'played':
        this.notePlayed(message.turn, message.seq); // Taken at once (see `take`).
        return;
      case 'listening':
        if (!this.task) this.waitForThem();
        return;
      case 'end':
        void this.stop('end');
        return;
    }
  }

  /** End the call; the first reason given is the one kept. Resolves once it has closed. */
  stop(reason: Ending): Promise<void> {
    if (!this.answered) {
      // Not answered yet: nothing to wind down or to keep.
      this.ending ??= reason;
      this.close(null);
      return Promise.resolve();
    }
    if (!this.ending) this.ending = reason;
    this.closing ??= this.windDown(this.ending);
    return this.closing;
  }

  // --- her turns ---------------------------------------------------------------

  private emit(message: CallServerMessage, turn?: number): void {
    if (this.closed) return;
    if (turn !== undefined && this.stopped.has(turn)) return;
    this.deps.onMessage(message);
  }

  private close(refused: CallRefusal | null): void {
    if (this.closed) return;
    this.closed = true;
    this.stopClocks();
    this.deps.onClosed(refused);
  }

  /**
   * Every turn of hers begins here, whatever started it: their words, a
   * silence, news from their computer, a goodbye. Her turn before it is let
   * go of first and stored as far as it was heard (`before`), so no way of
   * starting a turn can leave what she said out of the conversation.
   */
  private nextTurn(fixed: boolean): Spoken {
    const before = this.keepLastLine();
    this.turns += 1;
    const spoken: Spoken = {
      turn: this.turns,
      fixed,
      sentences: [],
      played: new Set(),
      replying: null,
      before,
      outcome: null,
      asked: null,
    };
    this.spoken = spoken;
    return spoken;
  }

  /**
   * She speaks first, about something that just happened (a note for her, see
   * ReplyOptions.update): only while it is their turn and nothing of hers is
   * under way. False when now is not the moment; ask again later.
   *
   * True means it was taken, not that they heard it: they may speak over it
   * before a word of it comes (what they said just before can still be on
   * its way here), or once it is written and before the phone has played
   * any of it. `outcome` is told once: true as soon as the phone says it
   * played a sentence of it, false when her turn is let go of with none
   * played (they spoke over it, she could not say it, the call ended).
   * Whoever holds the news keeps it until then.
   */
  sayUpdate(note: string, outcome?: SaidOutcome, signal?: AbortSignal): boolean {
    if (signal?.aborted || this.closed || this.ending || !this.answered || this.task || !note.trim()) return false;
    this.prompted = false;
    this.startTurn('', note.trim(), outcome, signal);
    return true;
  }

  private startTurn(heard: string, update?: string, outcome?: SaidOutcome, signal?: AbortSignal): void {
    const spoken = this.nextTurn(false);
    const abort = new AbortController();
    const task = { abort, done: Promise.resolve() };
    spoken.outcome = outcome ?? null;
    // What they said is a turn of theirs: this one thing heard, and no other.
    const asked: Turn | null = heard ? { id: this.newTurnId(), heard: true, feature: 'call' } : null;
    spoken.asked = asked;
    this.task = task;
    if (signal) {
      const cancel = () => {
        if (this.spoken !== spoken || this.closed || this.ending) return;
        this.stopped.add(spoken.turn);
        spoken.withdrawn = true;
        abort.abort();
        if (this.task === task) this.task = null;
        // No unheard line to keep. A delayed provider must not hold up a new turn.
        if (!spoken.played.size) spoken.replying = null;
        this.waitForThem();
        this.deps.onUpdateCancelled?.(spoken.turn);
        this.report(spoken, false);
      };
      signal.addEventListener('abort', cancel, { once: true });
      spoken.unwatch = () => signal.removeEventListener('abort', cancel);
    }
    task.done = this.turn(spoken, heard, asked, abort.signal, update).finally(() => {
      if (this.task === task) this.task = null;
      // Nothing of hers came of it: there is nothing they could yet hear.
      // Otherwise the phone has it, and says when it has played some (`notePlayed`);
      // let go of unplayed (`keepLastLine`), it was not heard.
      if (spoken.fixed || !spoken.sentences.some(Boolean)) this.report(spoken, false);
    });
  }

  /** Unlike any other turn's, in this call or the next: the requests it may lead to outlive the call. */
  private newTurnId(): string {
    if (this.deps.turnId) return this.deps.turnId();
    this.heardTurns += 1;
    return `call-${this.now().toString(36)}-${this.heardTurns}-${Math.random().toString(36).slice(2, 10)}`;
  }

  /** Stop the turn under way, and keep what of her last line was heard. */
  private async interrupt(): Promise<void> {
    this.quiet();
    const task = this.task;
    this.task = null;
    if (task) {
      if (this.spoken) this.stopped.add(this.spoken.turn);
      task.abort.abort();
      await task.done.catch(() => undefined);
    }
    await this.keepLastLine();
  }

  private async turn(spoken: Spoken, heard: string, theirs: Turn | null, signal: AbortSignal, update?: string): Promise<void> {
    const asked = this.now();
    const timing: TurnTiming = { turn: spoken.turn, firstSentenceMs: null, firstClipMs: null, sentences: 0 };
    this.emit({ type: 'thinking', turn: spoken.turn }, spoken.turn);
    // Her last line is in the conversation before this turn is written from it.
    await spoken.before;
    if (signal.aborted) return; // Interrupted meanwhile: whoever stopped it carries on.
    let crossed = false;
    let refused: CallRefusal | null = null;
    const stopTurn = new AbortController();
    const onStop = () => stopTurn.abort();
    signal.addEventListener('abort', onStop);
    // Handed over one after another, in order, while the next ones are voiced.
    let handed: Promise<void> = Promise.resolve();
    const queue: Promise<void>[] = [];
    try {
      const replying = this.deps.reply(
        {
          message: heard,
          feature: 'call',
          joinedAt: this.startedAt,
          ...(update ? { update } : {}),
          signal: stopTurn.signal,
        },
        theirs,
      );
      spoken.replying = replying;
      for await (const sentence of replying) {
        if (stopTurn.signal.aborted) break;
        if (timing.firstSentenceMs === null) timing.firstSentenceMs = this.now() - asked;
        const seq = sentence.index;
        spoken.sentences[seq] = sentence.text;
        const emotion = emotionOf(sentence.emotion) ?? DEFAULT_EMOTION;
        const expression = sentence.expression;
        // An extra expression may say its sentence in a feeling of its own.
        const clip = this.voice(sentence.text, emotionOf(sentence.tone ?? emotion) ?? DEFAULT_EMOTION, stopTurn.signal);
        handed = handed.then(async () => {
          const made = await clip;
          if (stopTurn.signal.aborted && made !== 'capped') return;
          if (made === 'capped') {
            // Past the day's cap: this sentence is shown as words, and the turn stops after it.
            crossed = true;
            stopTurn.abort();
          } else if (made && typeof made === 'object' && 'refused' in made) {
            refused = made.refused;
            stopTurn.abort();
            return;
          }
          const voiced = made && typeof made === 'object' && 'audio' in made ? made : null;
          if (voiced && timing.firstClipMs === null) timing.firstClipMs = this.now() - asked;
          timing.sentences += 1;
          this.emit(
            {
              type: 'say',
              turn: spoken.turn,
              seq,
              text: sentence.text,
              emotion,
              ...(expression ? { expression } : {}),
              audio: voiced ? toBase64(voiced.audio) : '',
              mime: voiced?.mime ?? 'audio/mpeg',
            },
            spoken.turn,
          );
        });
        queue.push(handed);
        // The model's sentences wait while this many clips are on their way.
        if (queue.length > CLIPS_AHEAD) await queue[queue.length - 1 - CLIPS_AHEAD];
      }
      await handed;
      await replying.done;
    } catch (error) {
      await handed.catch(() => undefined);
      if (!signal.aborted && !crossed && !refused) {
        if (error instanceof WorkerError) {
          if (error.kind === 'daily_limit') crossed = true;
          else if (error.kind === 'not_invited' || error.kind === 'unauthorized') refused = error.kind;
        }
        if (!crossed && !refused && !spoken.sentences.length && update === undefined) {
          // Nothing of hers came: a line of the call's own, so they are not left waiting.
          // Not for news she was to bring up herself: nobody is waiting, and
          // whoever holds the news is told it was not said and offers it again.
          spoken.fixed = true;
          await this.sayFixed(spoken, heard ? SAY_AGAIN : HELLO, true, signal);
        }
      }
    } finally {
      signal.removeEventListener('abort', onStop);
    }
    if (signal.aborted) return; // Interrupted: whoever stopped it carries on.
    this.deps.onTiming?.(timing);
    if (refused) {
      this.task = null;
      if (refused === 'not_invited') this.emit({ type: 'error', detail: 'not_invited' });
      await this.keepLastLine();
      await this.addCall('server', false);
      this.close(refused);
      return;
    }
    if (crossed) {
      void this.stop('daily_limit');
      return;
    }
    this.emit({ type: 'turn_done', turn: spoken.turn }, spoken.turn);
    this.task = null;
    this.waitForThem();
  }

  /** Her voice for a sentence: the clip, 'capped' past the day's cap, a refusal, or null (shown as words). */
  private async voice(
    text: string,
    emotion: Emotion,
    signal: AbortSignal,
  ): Promise<Clip | 'capped' | { refused: CallRefusal } | null> {
    try {
      return await this.deps.speak(text, emotion, signal);
    } catch (error) {
      if (error instanceof WorkerError) {
        if (error.kind === 'daily_limit') return 'capped';
        if (error.kind === 'not_invited' || error.kind === 'unauthorized') return { refused: error.kind };
      }
      return null;
    }
  }

  /** One of the call's own lines, in her voice unless `audio` is false. Never stored. */
  private async sayFixed(spoken: Spoken, line: string, audio: boolean, signal?: AbortSignal): Promise<void> {
    let clip: Clip | null = null;
    if (audio) {
      const made = await this.voice(line, DEFAULT_EMOTION, signal ?? new AbortController().signal);
      clip = made && typeof made === 'object' && 'audio' in made ? made : null;
    }
    if (signal?.aborted) return;
    spoken.sentences.push(line);
    this.emit(
      {
        type: 'say',
        turn: spoken.turn,
        seq: spoken.sentences.length - 1,
        text: line,
        emotion: DEFAULT_EMOTION,
        audio: clip ? toBase64(clip.audio) : '',
        mime: clip?.mime ?? 'audio/mpeg',
      },
      spoken.turn,
    );
  }

  /** Store her last line as far as it was heard, once: what is played after this is not counted. */
  private async keepLastLine(): Promise<void> {
    const spoken = this.spoken;
    this.spoken = null;
    if (!spoken) return;
    spoken.unwatch?.();
    // What the phone had not played by now, it will not: news in this turn was heard only if some of it was.
    this.report(spoken, !spoken.fixed && spoken.played.size > 0);
    // In the order they were said: the line before hers is stored first.
    await spoken.before;
    if (spoken.fixed || !spoken.replying) return;
    try {
      await spoken.replying.keep(spoken.played, { discardUnheard: spoken.withdrawn });
    } catch {
      // Losing a line of history is better than disturbing the call.
    }
  }

  // --- the clocks --------------------------------------------------------------

  /**
   * While listening in on another call they can go hours without addressing
   * her. Only time outside listen-in counts towards the live talk limit.
   * Keep the original start time for the conversation and its history.
   */
  setListeningIn(active: boolean): void {
    if (this.closed || this.ending || this.listeningIn === active) return;
    this.listeningIn = active;
    if (!this.answered) return;
    if (active) {
      this.prompted = false;
      this.stopClocks();
    } else {
      this.startClock();
      if (!this.task) this.waitForThem();
    }
  }

  private startClock(): void {
    this.clock = {
      started: this.now(),
      timer: this.setTimer(() => this.stop('time_limit'), this.remainingMs),
    };
  }

  private stopClocks(): void {
    this.quiet();
    if (!this.clock) return;
    this.clearTimer(this.clock.timer);
    const elapsed = Math.max(0, this.now() - this.clock.started);
    this.remainingMs = Math.max(0, this.remainingMs - elapsed);
    this.clock = null;
  }

  private quiet(): void {
    if (this.silence !== null) this.clearTimer(this.silence);
    this.silence = null;
  }

  /**
   * Start (or start over) the wait for them to say something. It counts from
   * when she was last heard, not from when her reply was written: a long
   * reply is still playing on the phone when its turn ends here. So a wait
   * that runs out while her sentences were still finishing starts over, and
   * the phone's `listening`, once the last has played, starts it properly. A
   * phone that reports nothing for a whole wait is silence, as it always was.
   */
  private waitForThem(): void {
    this.quiet();
    if (this.closed || this.ending || this.listeningIn) return;
    const since = this.now();
    const seconds = this.prompted ? this.limits.idleHangupSeconds : this.limits.idlePromptSeconds;
    this.silence = this.setTimer(() => {
      this.silence = null;
      if (this.playedAt > since) this.waitForThem();
      else if (this.prompted) void this.stop('silence');
      else void this.promptThem();
    }, seconds * 1000);
  }

  private async promptThem(): Promise<void> {
    if (this.closed || this.ending || this.task) return;
    this.prompted = true;
    const spoken = this.nextTurn(true);
    const abort = new AbortController();
    const run = (async () => {
      try {
        await spoken.before;
        // They spoke, or the call ended, while her last line was being stored: no prompt over that.
        if (abort.signal.aborted || this.spoken !== spoken || this.closed || this.ending || !this.prompted) return;
        await this.sayFixed(spoken, IDLE_PROMPT, true, abort.signal);
        if (abort.signal.aborted || this.spoken !== spoken || this.closed || this.ending) return;
        this.emit({ type: 'turn_done', turn: spoken.turn }, spoken.turn);
        this.waitForThem();
      } finally {
        if (this.task?.abort === abort) this.task = null;
      }
    })();
    const task = { done: run, abort };
    this.task = task;
    await run;
  }

  // --- the end -----------------------------------------------------------------

  private async addCall(reason: Ending, midSentence: boolean): Promise<void> {
    const endedAt = new Date(Math.max(this.now(), this.startedAt.getTime()));
    try {
      await this.deps.addCall({ startedAt: this.startedAt, endedAt, endedBy: ENDED_BY[reason], midSentence });
    } catch {
      // How it ended is a note for her next reply: not worth disturbing anything.
    }
    try {
      this.deps.readDue?.();
    } catch {
      // Reading for memories is tried again later.
    }
  }

  private async windDown(reason: Ending): Promise<void> {
    this.stopClocks();
    const speaking = this.task !== null;
    await this.interrupt();
    if (TOLD.has(reason)) {
      this.emit({ type: 'call_ending', reason: reason as CallEndingReason });
      const goodbye = GOODBYES[reason as CallEndingReason];
      // Past the cap nothing more is spoken: the words are shown.
      if (goodbye) await this.sayFixed(this.nextTurn(true), goodbye, reason !== 'daily_limit');
    }
    await this.addCall(reason, speaking && (reason === 'end' || reason === 'dropped'));
    this.close(null);
  }
}
