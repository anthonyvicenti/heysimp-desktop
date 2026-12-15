/**
 * Typed chat with the character, the same on the phone and the desktop: no
 * call and no microphone, only the model.
 *
 * Her reply is written by the core (`core.reply`, through the Worker) and
 * the conversation is kept in Supabase by it, so a message goes alone. While
 * she writes, the reply grows (`grow`); the finished line (`upsert`, and
 * what `send` resolves with) is what is captioned and said, so her face is
 * never ahead of her voice. Lines end up under the ids they were stored
 * with, so loading the conversation again later matches them.
 *
 * What differs between the phone and the desktop is handed in, not decided
 * here: what a failed message leads to (`failed`), and being told how far
 * her voice got (`reportHeard`). What follows a reply is the same on both,
 * and is here: conversations gone quiet are read for what to remember.
 *
 * Each sending of a message is a turn (`Turn`, lib/pcSends.ts), made here:
 * one press of send or one dictation, with an id of its own. It goes with
 * the message to whoever acts on it (`onUserMessage`, `answered`), so that
 * nobody has to work out from the words which sending this is. A message
 * that got no reply is handed back to be sent again: sent again exactly as
 * it was handed back, it is the turn it was (`handedBack`).
 *
 * No React and no platform here: hooks/useTextChat.ts is the phone's way in,
 * desktop/src/main/companion.ts the desktop's.
 */
import type { ContextSection } from '../core/context/plan.ts';
import type { Core, ExtraExpression, Message, Replied, Replying } from '../core/index.ts';
import { MAX_MESSAGE_CONTENT_CHARS } from '../core/limits.ts';
import { StoreError } from '../core/store/store.ts';
import { emotionOf } from '../core/voice/emotion.ts';
import { type ConversationLine, MAX_MESSAGE_CHARS } from './conversation.ts';
import { cuesFrom } from './faceCues.ts';
import type { Turn } from './pcSends.ts';
import { isStopped } from './problems.ts';
import { StateHolder } from './stateHolder.ts';
import { DEFAULT_EMOTION } from './voiceProtocol.ts';

/** What is said when the model answered with nothing. */
export const NO_REPLY = 'No reply came back. Try again.';
const HISTORY_UNCONFIRMED = 'History save unconfirmed';

// Both error.name and error.message can come from outside the app.
function failureClass(failure: unknown): string {
  if (failure instanceof StoreError) return 'StoreError';
  if (failure instanceof TypeError) return 'TypeError';
  return failure instanceof Error ? 'Error' : 'Unknown';
}

/** How far her voice got through a reply of hers that was stopped. */
export interface HeardSoFar {
  id: string;
  chars: number;
}

/** How a message is sent, besides its words. */
export interface SendOptions {
  /** How far her voice had got through her last reply, when this message is what stopped it. */
  heard?: HeardSoFar;
  /**
   * The words were dictated (the microphone, outside a call) and not typed:
   * their capitals and full stops are the recogniser's (`Turn.heard`).
   */
  dictated?: boolean;
}

export interface TextChatState {
  /** True from sending a message until its reply, or its failure; and while she writes something unasked. */
  pending: boolean;
  /** A message failed or a delivered update's history save is unconfirmed. */
  error: string | null;
}

export interface TextChatDeps {
  /** The core for whoever is signed in. It may throw when nobody is: that is a failure like any other. */
  core: () => Pick<Core, 'reply' | 'readDue'>;
  /** The character being talked to, read as each message is sent. */
  characterId: () => string;
  /** A finished line: theirs as it is sent, hers once it is whole. */
  upsert: (line: ConversationLine) => void;
  /** Her reply as it grows: to be read as it comes, never captioned or said. */
  grow?: (line: ConversationLine) => void;
  remove: (id: string) => void;
  /** The extra expressions of the avatar on stage, read at each message: she is told of these. */
  expressions?: () => readonly ExtraExpression[];
  /** More for her prompt, read at each message: their computer (lib/pcRouter.ts), what she is following. */
  context?: () => readonly ContextSection[];
  /**
   * Each message as it is sent, with its turn, at the same time as she is
   * asked: the PC router decides from it whether it is work for their
   * computer. She never does. A message that got no reply is handed back to
   * be sent again, and comes through here again then, under the turn it had
   * if it is sent as it was handed back, and under a new one otherwise.
   */
  onUserMessage?: (message: string, turn: Turn) => Promise<string> | void;
  /** A turn of theirs has its reply in the conversation. */
  answered?: (turn: Turn) => void;
  /** An id for a turn, unlike any other's (tests give their own). */
  turnId?: () => string;
  /** Tells the server how much of her last reply was heard, before this message is answered. */
  reportHeard?: (heard: HeardSoFar) => Promise<void>;
  /**
   * A message got no reply, and was not stopped: their line is already taken
   * back out. Returns the words to show for it, or null when it has been
   * dealt with another way (the phone has her say she is out of words for
   * the day, and signs out someone who is not invited).
   */
  failed: (failure: unknown) => string | null;
  /** The desktop uses a short notice for updates instead of rendering the chat's error state. */
  notice?: (text: string) => void;
  log?: (text: string) => void;
  now?: () => number;
}

export class TextChat {
  private readonly deps: TextChatDeps;
  private readonly held = new StateHolder<TextChatState>({ pending: false, error: null });
  private readonly now: () => number;
  /** What she is writing now, and whether it answers a message of theirs. */
  private writing: { abort: AbortController; asked: boolean } | null = null;
  private linesMade = 0;
  private turnsMade = 0;
  /**
   * The last message that got no reply, as it was handed back, and the turn
   * it was: sent again to the letter, it is that turn. Forgotten when
   * anything else is sent, and when a reply comes.
   */
  private handedBack: { text: string; turn: Turn } | null = null;
  /** Goes up at each stop: a reply from before delivers nothing. */
  private generation = 0;

  constructor(deps: TextChatDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  readonly getState = (): TextChatState => this.held.get();
  readonly subscribe = (listener: () => void): (() => void) => this.held.subscribe(listener);

  /**
   * Resolves with her reply once it is in the conversation. On failure it
   * resolves with null and the message is taken back out, so it can be
   * handed back to be resent.
   *
   * Each call is a turn of its own, but for one: the message that last got
   * no reply, sent again exactly as it was handed back, is the turn it was.
   */
  readonly send = async (text: string, options: SendOptions = {}): Promise<ConversationLine | null> => {
    const message = text.trim().slice(0, MAX_MESSAGE_CHARS);
    // One message at a time, so the conversation stays in the order it was had.
    if (message === '' || this.writing) return null;
    const { abort, here } = this.begin(true);
    this.held.set({ pending: true, error: null });
    const { heard } = options;
    const back = this.handedBack;
    this.handedBack = null;
    const turn: Turn =
      back && back.text === message ? back.turn : { id: this.newTurnId(), heard: options.dictated === true, feature: 'chat' };
    let answered = false;

    // Whoever they are talking to as it is sent: it is hers, whatever is on stage by the time she answers.
    const characterId = this.deps.characterId();
    const mine: ConversationLine = { id: this.newLineId('message'), speaker: 'user', text: message };
    const hersId = this.newLineId('reply');
    let grown = false;
    const asked = this.now();
    try {
      // The router's decision on it, for her prompt: she says she is checking with their computer only when it went.
      const messageNote = this.deps.onUserMessage?.(message, turn) ?? undefined;
      this.deps.upsert(mine);
      // How much of her last reply reached them, so this one is written knowing it.
      if (heard && this.deps.reportHeard) await this.deps.reportHeard(heard).catch(() => {});
      const streamed = await this.streamReply({
        characterId,
        message,
        hersId,
        signal: abort.signal,
        here,
        messageNote,
        askedAt: asked,
        onGrown: () => {
          grown = true;
        },
      });
      if (!streamed) return null;

      // Under the ids they were stored with, so loading the conversation
      // again later matches these lines instead of repeating them.
      if (streamed.replied.message) {
        this.deps.remove(mine.id);
        this.deps.upsert({ ...mine, id: streamed.replied.message.id });
      }
      if (grown) this.deps.remove(hersId);
      if (!streamed.hers) {
        this.held.set({ error: NO_REPLY });
        return null;
      }
      this.deps.upsert(streamed.hers);
      answered = true;
      this.deps.answered?.(turn);
      this.readForMemories();
      return streamed.hers;
    } catch (failure) {
      if (!here()) return null;
      // Nothing in the conversation should claim a message was delivered when it was not.
      this.deps.remove(mine.id);
      if (grown) this.deps.remove(hersId);
      if (isStopped(failure)) return null;
      const words = this.deps.failed(failure);
      if (words !== null) this.held.set({ error: words });
      return null;
    } finally {
      // No reply to it (failed, stopped, or empty): it is handed back, and is this turn if it is sent as it is.
      if (here() && !answered) this.handedBack = { text: message, turn };
      this.end(abort, here());
    }
  };

  /**
   * She writes first, about something that just happened (a note for her:
   * ReplyOptions.update). Resolves with her line once it is in the
   * conversation, or null if now is not the moment (a reply is under way) or
   * it failed before delivery. An unconfirmed save is reported separately
   * and still returns the line, so nobody announces it again.
   * The desktop can prepare audio while the draft is still cancellable,
   * returning a function that delivers the finished caption and voice.
   */
  readonly speakUpdate = async (
    note: string,
    signal?: AbortSignal,
    prepare?: (line: ConversationLine) => Promise<(() => void) | null>,
  ): Promise<ConversationLine | null> => {
    const update = note.trim();
    if (!update || this.writing || signal?.aborted) return null;
    const { abort, here } = this.begin(false);
    const current = () => here() && !signal?.aborted;
    // A watch may end while a provider is still writing. Give the next
    // update its turn even if the provider ignores cancellation.
    let cancel = (): void => {};
    const cancelled = signal && new Promise<null>((resolve) => {
      cancel = () => {
        abort.abort();
        resolve(null);
      };
      signal.addEventListener('abort', cancel, { once: true });
    });
    this.held.set({ pending: true });
    const characterId = this.deps.characterId();
    const hersId = this.newLineId('reply');
    let grown = false;
    try {
      if (!current()) return null;
      const stream = this.streamReply({
        characterId,
        message: '',
        update,
        hersId,
        signal: abort.signal,
        here: current,
        onGrown: () => {
          grown = true;
        },
      });
      const streamed = await (cancelled ? Promise.race([stream, cancelled]) : stream);
      if (!here()) return null;
      if (grown) this.deps.remove(hersId);
      if (!streamed?.hers || !current()) return null;
      const { hers, replying } = streamed;
      let deliver: (() => void) | null = null;
      if (prepare) {
        const ready = prepare(hers);
        deliver = await (cancelled ? Promise.race([ready, cancelled]) : ready);
        if (!deliver || !current()) return null;
      }

      // One publication point. Until here the draft can disappear without
      // a write. From here on the person has seen it, even if the watch
      // ends while the database is assigning its permanent ID.
      signal?.removeEventListener('abort', cancel);
      this.deps.upsert(hers);
      deliver?.();
      const saved = await this.saveUpdate(replying, hersId, here);
      if (!here()) return null;
      if (!saved || hers.id === saved.id) return hers;
      const stored = { ...hers, id: saved.id };
      this.deps.remove(hers.id);
      this.deps.upsert(stored);
      return stored;
    } catch (failure) {
      if (here() && grown) this.deps.remove(hersId);
      if (current() && !isStopped(failure)) {
        this.deps.log?.(`[pc-relay] not said: ${failureClass(failure)}`);
      }
      return null;
    } finally {
      signal?.removeEventListener('abort', cancel);
      this.end(abort, here());
    }
  };

  /** The insert may have committed even when its response never arrived. */
  private async saveUpdate(replying: Replying, operation: string, here: () => boolean): Promise<Message | null> {
    let failure = 'NoConfirmation';
    try {
      const saved = await replying.keep([]);
      if (saved) {
        if (here() && this.held.get().error === HISTORY_UNCONFIRMED) this.held.set({ error: null });
        return saved;
      }
    } catch (error) {
      failure = failureClass(error);
    }
    // Only an account change retires the delivery. A replacement watch
    // cannot retract it or make a missing confirmation safe to retry.
    if (here()) {
      this.held.set({ error: HISTORY_UNCONFIRMED });
      try {
        this.deps.notice?.(HISTORY_UNCONFIRMED);
        this.deps.log?.(`${HISTORY_UNCONFIRMED} operation=${operation} failure=${failure}`);
      } catch {
        // Reporting a failure must never turn a delivered line into a retry.
      }
    }
    return null;
  }

  /**
   * Stops her reply to a message as she writes it. Something she is saying
   * unasked is short, and is left to finish.
   */
  hush(): void {
    if (this.writing?.asked) this.writing.abort.abort();
  }

  /** Stops whatever she is writing. Nothing of it is delivered after this. */
  stop(): void {
    this.generation += 1;
    this.writing?.abort.abort();
    this.writing = null;
    this.handedBack = null;
    this.held.set({ pending: false, error: null });
  }

  private async streamReply(request: {
    characterId: string;
    message: string;
    update?: string;
    messageNote?: Promise<string>;
    hersId: string;
    signal: AbortSignal;
    here: () => boolean;
    askedAt?: number;
    onGrown: () => void;
  }): Promise<{ replying: Replying; replied: Replied; hers: ConversationLine | null } | null> {
    const replying = this.deps.core().reply({
      characterId: request.characterId,
      message: request.message,
      feature: 'chat',
      expressions: this.deps.expressions?.() ?? [],
      ...(request.update ? { update: request.update } : {}),
      ...(this.deps.context ? { context: this.deps.context } : {}),
      ...(request.messageNote ? { messageNote: request.messageNote } : {}),
      signal: request.signal,
    });
    let soFar = '';
    let first = true;
    for await (const sentence of replying) {
      if (first && request.askedAt !== undefined) {
        this.deps.log?.(`[timing] typed reply: first sentence ${this.now() - request.askedAt} ms`);
      }
      first = false;
      soFar = soFar ? `${soFar} ${sentence.text}` : sentence.text;
      request.onGrown();
      if (request.here()) {
        this.deps.grow?.({ id: request.hersId, speaker: 'agent', text: soFar, emotion: sentence.emotion });
      }
    }
    const replied = await replying.done;
    if (request.askedAt !== undefined) {
      this.deps.log?.(`[timing] typed reply: whole reply ${this.now() - request.askedAt} ms`);
    }
    if (!request.here()) return null;
    const said = replied.answer?.content ?? replied.text.slice(0, MAX_MESSAGE_CONTENT_CHARS);
    if (!said.trim() || (request.update && replied.interrupted)) return { replying, replied, hers: null };
    // Where her extra expressions come in it, for her face as it is said or read.
    const cues = cuesFrom(replied.sentences);
    const hers: ConversationLine = {
      id: replied.answer?.id ?? request.hersId,
      speaker: 'agent',
      text: said,
      emotion: emotionOf(replied.emotion) ?? DEFAULT_EMOTION,
      ...(cues.length ? { expressions: cues } : {}),
    };
    return { replying, replied, hers };
  }

  private begin(asked: boolean): { abort: AbortController; here: () => boolean } {
    const abort = new AbortController();
    this.writing = { abort, asked };
    const generation = this.generation;
    return { abort, here: () => generation === this.generation };
  }

  private end(abort: AbortController, here: boolean): void {
    if (this.writing?.abort === abort) this.writing = null;
    if (here) this.held.set({ pending: false });
  }

  /**
   * After a reply: a conversation gone quiet, this one or another, may be due
   * to be read for memories (`core.readDue`). Never in the way of the chat:
   * the core runs one pass at a time, and a pass that fails is tried again later.
   */
  private readForMemories(): void {
    try {
      void this.deps
        .core()
        .readDue()
        .catch(() => []);
    } catch {
      // Signed out since the reply: nothing to read.
    }
  }

  private newTurnId(): string {
    if (this.deps.turnId) return this.deps.turnId();
    this.turnsMade += 1;
    return `chat-${this.now().toString(36)}-${this.turnsMade}-${Math.random().toString(36).slice(2, 10)}`;
  }

  private newLineId(kind: 'message' | 'reply'): string {
    this.linesMade += 1;
    return `typed-${kind}-${this.now().toString(36)}-${this.linesMade}`;
  }
}
