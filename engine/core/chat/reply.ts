/**
 * One turn of a conversation: a message in, her reply out. Port of
 * v3/app/chat/turn.py and v3/app/chat/reply.py, without tools (system 2).
 *
 * Typed and spoken turns are the same request to the same model, with the
 * same conversation, memories and briefing. They differ in what she is told
 * about where she is, and in what is kept of her line:
 *
 * - typed (`feature: 'chat'`): her answer is stored when it is done. If
 *   the person stops it, what was written so far is stored, since they saw
 *   it. An unsolicited update is a draft until the app publishes it (`keep`).
 * - on a call (`feature: 'call'`): nothing of hers is stored until the app
 *   says which sentences were played (`keep`). Then what was heard is her
 *   line and the rest is noted as unsaid, so next time she knows where she
 *   was cut off.
 *
 * Either way her words come out as whole sentences as soon as they are
 * written, each with the feeling it was tagged with and how to direct the
 * voice saying it, so a voice can start on the first while the rest is
 * written.
 */
import { modelFor } from '../chatModels.ts';
import { callInstructions, chatInstructions, greeting } from '../characters/persona.ts';
import { allot, type Allotment, type ContextSection, fitted, RANK, wantedBy } from '../context/plan.ts';
import { MAX_CHAT_REQUEST_CHARS, MAX_CHAT_TOKENS, MAX_MESSAGE_CONTENT_CHARS, MAX_UNSAID_CHARS } from '../limits.ts';
import { briefingParts, EPISODES_IN_BRIEFING, joinBriefing, RELATED_EPISODES } from '../memory/briefing.ts';
import type { Embed } from '../memory/embeddings.ts';
import { CHARS_BEFORE_FOR_RECALL, LINES_BEFORE_FOR_RECALL, recall, standingMemories } from '../memory/recall.ts';
import type { Store } from '../store/store.ts';
import { clockOf, isoDay } from '../time.ts';
import type { Call, Channel, Character, Episode, Memory, Message, NewMessage, Profile } from '../types.ts';
import type { Chat } from '../worker/ask.ts';
import { withTimeout } from '../worker/ask.ts';
import type { ChatMessage } from '../worker/client.ts';
import { abortError, isAbort, WorkerError } from '../worker/errors.ts';
import type { ChatUsage } from '../worker/sse.ts';
import { directionFor } from '../voice/direction.ts';
import { DEFAULT_EMOTION, type Emotion, EmotionTagFilter, isEmotion } from '../voice/emotion.ts';
import { ExpressionTagFilter, type ExtraExpression, toneFor, usableExpressions } from '../voice/expressions.ts';
import { withoutMarks } from '../voice/marks.ts';
import { SentenceSplitter, tidy } from '../voice/sentences.ts';
import { CALLS_IN_MIND, recentLines, told, type Turn, withMessage } from './scene.ts';

/** How much recent conversation she is shown. It bounds what one message can cost. */
export const MAX_CONTEXT_CHARS = 6000;
/**
 * The most text one reply's request carries, shared out by the context plan
 * (context/plan.ts). The Worker refuses a request over MAX_CHAT_REQUEST_CHARS;
 * what is left under it is room for the notes between the lines.
 */
export const PROMPT_BUDGET_CHARS = MAX_CHAT_REQUEST_CHARS - 6000;
/** The least of the recent conversation worth showing: the last few lines. */
export const CONVERSATION_FLOOR_CHARS = 1500;
/** The least of her memories worth showing, beyond the words around them. */
export const MEMORIES_FLOOR_CHARS = 400;
/** How many stored lines a reply is written with, at most. */
export const MAX_HISTORY_TURNS = 40;
export const REPLY_TIMEOUT_MS = 30_000;
/** A spoken reply may be waited on while its sentences are said, so it is given longer. */
export const SPOKEN_REPLY_TIMEOUT_MS = 90_000;
/** A spoken reply has at most this many sentences; the rest is noted as unsaid. */
export const MAX_SENTENCES_PER_TURN = 24;
/**
 * How long a typed reply waits for the embeddings that find memories by
 * meaning. A call does not wait at all: there, every moment is heard.
 */
export const TYPED_EMBEDDING_MS = 1500;

/** The model gave no usable reply, or there was nothing to reply to. For logs, not the person. */
export class ReplyFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplyFailed';
  }
}

/** One sentence of hers, as soon as it is written. */
export interface Sentence {
  /** 0, 1, 2... in the order said. `keep` is told these. */
  index: number;
  text: string;
  /** The reply's feeling, for her face. */
  emotion: Emotion;
  /**
   * The extra expression she tagged this sentence with (voice/expressions.ts),
   * one of `ReplyOptions.expressions`. Null for none.
   */
  expression: string | null;
  /** The feeling her voice says it in: the expression's, where it has one, else `emotion`. */
  tone: Emotion;
  /** What to lead the voice with (voice/direction.ts), for `tone`: '' for none. */
  direction: string;
}

export interface Replied {
  /** Everything she wrote, without her feeling's tag or any expression tag. */
  text: string;
  emotion: Emotion;
  usage: ChatUsage | null;
  /** Their stored line. Null for a call's greeting. */
  message: Message | null;
  /** Her stored answer. Null on a call or unsolicited update (see `keep`), or when nothing was written. */
  answer: Message | null;
  /** True when it was stopped (the signal, or `keep` on a call) before the end. */
  interrupted: boolean;
  sentences: Sentence[];
}

/** A reply on its way: its sentences as they come, and how it ended. */
export interface Replying extends AsyncIterable<Sentence> {
  /**
   * Resolves when she is done, or stopped. Rejects with a WorkerError (the
   * Worker refused or failed: `daily_limit`, `upstream`...) or a ReplyFailed,
   * having taken their line back out of the conversation so they can send it
   * again. The sentences simply end in that case.
   */
  readonly done: Promise<Replied>;
  /**
   * On a call: store her line as far as it was heard. `played` are the
   * indexes of the sentences the person heard in full. Stops the reply if it
   * is still being written. Stores once; a second call returns the same.
   * Null when nothing was heard. A withdrawn update can omit the unheard
   * tail from future prompts. On a typed answer this waits for `done`.
   * For an unsolicited typed update, call `keep([])` when publishing the
   * finished draft. Cancellation before that point leaves no history.
   */
  keep(played: Iterable<number>, options?: { discardUnheard?: boolean }): Promise<Message | null>;
}

export interface ReplyDeps {
  store: Store;
  chat: Chat;
  /** Embeddings for finding memories by meaning. Null matches by words alone. */
  embed?: Embed | null;
  now?: () => Date;
}

export interface ReplyOptions {
  characterId: string;
  /** What they said. '' only on a call, for her opening line. */
  message: string;
  feature: Channel;
  /** When the call connected: its own lines are the conversation going on. */
  joinedAt?: Date;
  /**
   * The extra expressions of the avatar on stage (its model's
   * `customExpressions`), as plain data. She is told of these and no others;
   * none, or left out, and she is told of none.
   */
  expressions?: readonly ExtraExpression[];
  /**
   * What else she is shown, a section at a time (context/plan.ts): their
   * computer (lib/pcRouter.ts in the app), a call she is listening in on,
   * their screen. Each gets its share of the prompt's budget, the least
   * important giving way first. A reader is called once, after messageNote
   * settles, so a turn that changes what she watches sees the new context.
   */
  context?: readonly ContextSection[] | (() => readonly ContextSection[]);
  /**
   * Something that just happened for her to tell them about, in place of a
   * message of theirs (`message` is then ''): an assistant on their computer
   * finished, or asks them something (lib/pcRelay.ts in the app). Her line is
   * stored on delivery (`keep`), with nothing of theirs.
   */
  update?: string;
  /**
   * A note about this message for her prompt, still being decided as she is
   * asked (whether the app sent it to their computer: lib/pcRouter.ts in the
   * app). Awaited once her prompt is gathered; '' adds nothing. It must
   * settle quickly on its own: the app caps it.
   */
  messageNote?: Promise<string>;
  signal?: AbortSignal;
}

export interface PromptParts {
  character: Character;
  profile: Pick<Profile, 'displayName' | 'about' | 'timezone'>;
  /** The stored conversation before this message, oldest first. */
  before: readonly Message[];
  calls: readonly Call[];
  episodes: readonly Episode[];
  remembered: readonly Memory[];
  /** Older conversations that share words with the message (briefing `related`). */
  related?: readonly Episode[];
  message: string;
  channel: Channel;
  now: Date;
  joinedAt?: Date;
  /** Her avatar's extra expressions, already checked (`usableExpressions`). */
  expressions?: readonly ExtraExpression[];
  /** More for her prompt, a section at a time (ReplyOptions.context). */
  context?: readonly ContextSection[];
  /** A note about this very message (ReplyOptions.messageNote, settled). Always shown. */
  messageNote?: string;
  /** Said first, prompted by this note, when there is no message (ReplyOptions.update). */
  update?: string;
}

/** A prompt, and how its budget was shared (for tests, and for seeing what gave way). */
export interface Planned {
  messages: ChatMessage[];
  plan: Allotment;
}

/**
 * What the model is shown: who she is with what she knows about them, then
 * the recent conversation with its notes, then the message (or, on a call
 * just connected, how to open it). All of it within PROMPT_BUDGET_CHARS: when
 * it would not fit, the context plan says what is told in less.
 */
export function planFor(parts: PromptParts): Planned {
  const { before, message, now } = parts;
  const update = parts.update?.trim();
  const opening = message ? '' : update || greeting(before.length > 0);
  const instructions = parts.channel === 'call' ? callInstructions : chatInstructions;
  const expressions = parts.expressions ?? [];
  const tell = {
    now,
    lastSpoke: before.length ? before[before.length - 1]!.createdAt : null,
    episodes: parts.episodes,
    related: parts.related ?? [],
  };
  let about = briefingParts(parts.profile, parts.remembered, tell);
  let shown = recentLines(before, MAX_CONTEXT_CHARS - message.length);
  const note = parts.messageNote?.trim() ?? '';
  const sections = (parts.context ?? []).filter((section) => section.text.trim());

  const always =
    instructions(parts.character, about.about, expressions).length + note.length + message.length + opening.length;
  const conversation = shown.reduce((sum, line) => sum + line.content.trim().length, 0);
  // The words around the lines are told with them or not at all.
  const aroundMemories = about.memories.length - about.sizes.memoryLines;
  const aroundLatest = about.latest.length - about.sizes.latestLines;
  const plan = allot(
    [
      { name: 'always', rank: RANK.always, wants: always },
      { name: 'conversation', rank: RANK.conversation, wants: conversation, floor: CONVERSATION_FLOOR_CHARS },
      { name: 'memories', rank: RANK.memories, wants: about.memories.length, floor: aroundMemories + MEMORIES_FLOOR_CHARS },
      { name: 'latest', rank: RANK.earlier, wants: about.latest.length, floor: aroundLatest + about.sizes.latestFirst },
      { name: 'related', rank: RANK.earlier, wants: about.related.length },
      ...sections.map(wantedBy),
    ],
    PROMPT_BUDGET_CHARS,
  );
  const [, forConversation, forMemories, forLatest, forRelated, ...forSections] = plan.shares.map((share) => share.chars);
  if (forConversation! < conversation) shown = recentLines(before, forConversation!);
  if (forMemories! < about.memories.length || forLatest! < about.latest.length || forRelated! < about.related.length) {
    about = briefingParts(parts.profile, parts.remembered, {
      ...tell,
      memoryChars: forMemories ? about.sizes.memoryLines - (about.memories.length - forMemories) : 0,
      episodeChars: forLatest ? about.sizes.latestLines - (about.latest.length - forLatest) : 0,
      relatedShown: forRelated! >= about.related.length,
    });
  }

  let turns: Turn[] = told(shown, parts.calls, {
    now,
    timezone: parts.profile.timezone,
    then: parts.channel,
    joined: parts.joinedAt,
  });
  // A call's opening is a note, not words of theirs. With nothing of theirs
  // before it, the model needs a user turn to answer at all (DeepSeek sent an
  // empty reply to system messages only, every time, on 8 Dec 2026), so there
  // the note goes as one.
  const greetAs = turns.some((turn) => turn.role === 'user') ? 'system' : 'user';
  turns = message ? withMessage(turns, message) : [...turns, { role: greetAs, text: opening }];
  const system = [
    instructions(parts.character, joinBriefing(about), expressions),
    ...sections.map((section, index) => fitted(section, forSections[index] ?? 0)),
    note,
  ]
    .filter(Boolean)
    .join('\n\n');
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    ...turns.map((turn) => ({ role: turn.role, content: turn.text })),
  ];
  // Guard against inter-message told() notes pushing total chars past the Worker's hard cap.
  let total = messages.reduce((sum, item) => sum + item.content.length, 0);
  while (total > MAX_CHAT_REQUEST_CHARS && messages.length > 2) {
    const dropped = messages.splice(1, 1)[0]!;
    total -= dropped.content.length;
  }
  return { messages, plan };
}

/** The prompt alone (see `planFor`). */
export function promptFor(parts: PromptParts): ChatMessage[] {
  return planFor(parts).messages;
}

/** A note being decided, or '' if it fails or the reply is stopped first. */
function settledOr(note: Promise<string>, signal: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve('');
    const onStop = () => resolve('');
    signal.addEventListener('abort', onStop, { once: true });
    note.then(
      (text) => resolve(typeof text === 'string' ? text : ''),
      () => resolve(''),
    ).finally(() => signal.removeEventListener('abort', onStop));
  });
}

/** A queue of sentences one side fills and the other reads, ending once. */
class Outbox {
  private items: Sentence[] = [];
  private waiting: ((result: IteratorResult<Sentence>) => void)[] = [];
  private ended = false;

  put(item: Sentence): void {
    const next = this.waiting.shift();
    if (next) next({ value: item, done: false });
    else this.items.push(item);
  }

  end(): void {
    this.ended = true;
    for (const next of this.waiting.splice(0)) next({ value: undefined, done: true });
  }

  next(): Promise<IteratorResult<Sentence>> {
    const item = this.items.shift();
    if (item) return Promise.resolve({ value: item, done: false });
    if (this.ended) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => this.waiting.push(resolve));
  }
}

/**
 * What her answer is written with, read from the store in one round of
 * requests at once (each is a trip to the database, so they are not chained).
 */
async function readScene(deps: ReplyDeps, characterId: string) {
  const { store } = deps;
  const [character, profile, before, calls, episodes] = await Promise.all([
    store.getCharacter(characterId),
    store.getProfile(),
    store.recentMessages(characterId, MAX_HISTORY_TURNS),
    store.recentCalls(characterId, CALLS_IN_MIND),
    store.recentEpisodes(characterId, EPISODES_IN_BRIEFING),
  ]);
  if (!character) throw new ReplyFailed('no such character');
  return { character, profile, before, calls, episodes };
}

/** What she remembers that bears on this message. */
function recallFor(
  deps: ReplyDeps,
  options: ReplyOptions,
  scene: Awaited<ReturnType<typeof readScene>>,
  now: Date,
  standing: Promise<Memory[]>,
) {
  return recall(deps.store, options.characterId, {
    standing,
    message: options.message || null,
    cameBefore: scene.before
      .slice(-LINES_BEFORE_FOR_RECALL)
      .map((line) => line.content)
      .join(' ')
      .slice(-CHARS_BEFORE_FOR_RECALL),
    embed: deps.embed ?? null,
    embeddingMs: options.feature === 'call' ? 0 : TYPED_EMBEDDING_MS,
    today: isoDay(clockOf(now, scene.profile.timezone)),
  });
}

/**
 * Answer one message, storing both sides (hers on a call once `keep` says
 * what was heard). Start reading the sentences, or await `done`, at once:
 * the reply is written whether or not anyone reads it.
 */
export function reply(deps: ReplyDeps, options: ReplyOptions): Replying {
  const { store } = deps;
  const onCall = options.feature === 'call';
  const now = (deps.now ?? (() => new Date()))();
  const outbox = new Outbox();
  const stop = new AbortController();
  const onStop = () => stop.abort();
  if (options.signal?.aborted) stop.abort();
  options.signal?.addEventListener('abort', onStop);

  const said: Sentence[] = [];
  const splitter = new SentenceSplitter();
  const expressions = usableExpressions(options.expressions ?? []);
  // Expression tags come out first and leave marks; the feeling's tag is
  // found behind them. The marks ride the sentences and come off in `emit`.
  const faces = new ExpressionTagFilter(expressions);
  const filter = new EmotionTagFilter();
  const written: string[] = [];
  // Written on a call past the most one turn may say.
  const overflow: string[] = [];
  let failed = false;
  let draft: NewMessage | null = null;

  const emit = (sentences: string[]) => {
    for (const marked of sentences) {
      const { text, expression } = faces.unmark(marked);
      if (!text) continue;
      if (onCall && said.length >= MAX_SENTENCES_PER_TURN) {
        overflow.push(text);
        continue;
      }
      const emotion = filter.emotion ?? DEFAULT_EMOTION;
      const tone = toneFor(expression, emotion);
      const sentence: Sentence = {
        index: said.length,
        text,
        emotion,
        expression: expression?.id ?? null,
        tone,
        direction: directionFor(text, tone),
      };
      said.push(sentence);
      outbox.put(sentence);
    }
  };

  const run = async (): Promise<Replied> => {
    const message = options.message.trim();
    const update = message ? undefined : options.update?.trim() || undefined;
    if (!message && !onCall && !update) throw new ReplyFailed('nothing to reply to');
    if (message.length > MAX_MESSAGE_CONTENT_CHARS) throw new ReplyFailed('the message is too long');
    const timeout = onCall ? SPOKEN_REPLY_TIMEOUT_MS : REPLY_TIMEOUT_MS;
    const bound = withTimeout(stop.signal, timeout);
    let mine: Message | null = null;
    let usage: ChatUsage | null = null;
    try {
      // What needs nothing but the message is asked for with the conversation,
      // in the same round: her standing memories, and older conversations
      // (and calls she listened in on) that share words with the message.
      const standing = standingMemories(store, options.characterId);
      standing.catch(() => undefined);
      const relating: Promise<Episode[]> = message
        ? store.searchEpisodes(options.characterId, message, RELATED_EPISODES + EPISODES_IN_BRIEFING).catch(() => [])
        : Promise.resolve([]);
      const scene = await readScene(deps, options.characterId);
      if (stop.signal.aborted) throw abortError();
      // Their message is stored while her memories are searched, after the
      // history was read (so it is not in it twice) and before the model is
      // asked, so two messages sent close together keep the order they were
      // sent in.
      const recalling = recallFor(deps, { ...options, message }, scene, now, standing);
      recalling.catch(() => undefined);
      if (message) mine = await store.addMessage(options.characterId, { role: 'user', content: message, channel: options.feature });
      const gathered = { ...scene, remembered: await recalling, related: await relating };
      if (stop.signal.aborted) {
        // Stopped before she was asked: as if it had never been sent.
        if (mine) await store.deleteMessage(mine.id).catch(() => false);
        mine = null;
        throw abortError();
      }
      const note = options.messageNote ? (await settledOr(options.messageNote, stop.signal)).trim() : '';
      if (stop.signal.aborted) {
        if (mine) await store.deleteMessage(mine.id).catch(() => false);
        mine = null;
        throw abortError();
      }
      const messages = promptFor({
        ...gathered,
        message,
        channel: options.feature,
        now,
        joinedAt: options.joinedAt,
        expressions,
        context: typeof options.context === 'function' ? options.context() : options.context,
        messageNote: note,
        ...(update ? { update } : {}),
      });
      const stream = await deps.chat.chat(
        { model: modelFor(gathered.profile.chatModel), messages, feature: options.feature, maxTokens: MAX_CHAT_TOKENS },
        bound.signal,
      );
      try {
        for await (const delta of stream) {
          const words = filter.feed(faces.feed(delta));
          written.push(withoutMarks(words));
          emit(splitter.push(words));
        }
      } finally {
        usage = stream.usage;
      }
      // A cancelled watch update has no user message to answer. A provider
      // can finish normally after cancellation, even with an unread tail.
      if (update && stop.signal.aborted) throw abortError();
      const tail = filter.feed(faces.flush()) + filter.flush();
      written.push(withoutMarks(tail));
      emit(splitter.push(tail));
      emit(splitter.flush());
      const text = written.join('').trim();
      if (!text) throw new ReplyFailed('the model sent an empty reply');
      const emotion = filter.emotion ?? DEFAULT_EMOTION;
      let answer: Message | null = null;
      if (!onCall) {
        const line: NewMessage = { role: 'assistant', content: text.slice(0, MAX_MESSAGE_CONTENT_CHARS), emotion, channel: 'chat' };
        if (update) draft = line;
        else answer = await store.addMessage(options.characterId, line);
      }
      return { text, emotion, usage, message: mine, answer, interrupted: false, sentences: said };
    } catch (error) {
      const stopped = stop.signal.aborted && !bound.timedOut();
      if (stopped && (isAbort(error) || error instanceof WorkerError)) {
        // Stopped, not failed. Typed, what was written was seen, so it is kept.
        const text = written.join('').trim();
        const emotion = filter.emotion ?? DEFAULT_EMOTION;
        const answer =
          !onCall && text && mine
            ? await store.addMessage(options.characterId, {
                role: 'assistant',
                content: text.slice(0, MAX_MESSAGE_CONTENT_CHARS),
                emotion,
                channel: 'chat',
              })
            : null;
        return { text, emotion, usage, message: mine, answer, interrupted: true, sentences: said };
      }
      failed = true;
      // They are told it failed and send it again, so it must not stay in the
      // conversation. On a call, once she has started speaking, it was answered.
      if (mine && !(onCall && said.length)) await store.deleteMessage(mine.id).catch(() => false);
      if (bound.timedOut()) throw new WorkerError('upstream', `no reply within ${timeout / 1000}s`);
      throw error;
    } finally {
      bound.done();
      options.signal?.removeEventListener('abort', onStop);
      outbox.end();
    }
  };

  const done = run();
  // Whoever reads only the sentences is not troubled by an unhandled failure;
  // whoever awaits `done` still sees it.
  done.catch(() => undefined);

  let kept: Promise<Message | null> | null = null;
  const keep: Replying['keep'] = (played, { discardUnheard = false } = {}) => {
    if (kept) return kept;
    // The app publishes a typed draft synchronously with keep. Once the
    // person has it, a later watch change cannot retract that delivery.
    if (draft) {
      kept = options.signal?.aborted ? Promise.resolve(null) : store.addMessage(options.characterId, draft);
      return kept;
    }
    const heardSet = new Set(played);
    if (onCall) stop.abort();
    kept = (async () => {
      const result = await done.catch(() => null);
      if (!onCall) {
        if (draft) {
          return options.signal?.aborted ? null : store.addMessage(options.characterId, draft);
        }
        return result?.answer ?? null;
      }
      const heard = said.filter((sentence) => heardSet.has(sentence.index));
      if (!heard.length) return null;
      const text = heard.map((sentence) => sentence.text).join(' ');
      const felt = heard.map((sentence) => sentence.emotion).find((emotion) => emotion !== DEFAULT_EMOTION);
      const unsaid = [
        ...said.filter((sentence) => !heardSet.has(sentence.index)).map((sentence) => sentence.text),
        ...overflow,
        tidy(withoutMarks(splitter.pending)),
      ]
        .join(' ')
        .trim();
      try {
        return await store.addMessage(options.characterId, {
          role: 'assistant',
          content: text.slice(0, MAX_MESSAGE_CONTENT_CHARS),
          emotion: felt && isEmotion(felt) ? felt : DEFAULT_EMOTION,
          channel: 'call',
          cutShort: Boolean(unsaid) || failed,
          unsaid: discardUnheard ? '' : unsaid.slice(0, MAX_UNSAID_CHARS),
        });
      } catch {
        // Losing a line of history is better than disturbing the call.
        return null;
      }
    })();
    return kept;
  };

  return {
    done,
    keep,
    [Symbol.asyncIterator]: () => ({ next: () => outbox.next() }),
  };
}
