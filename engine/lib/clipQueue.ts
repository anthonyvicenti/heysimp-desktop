/**
 * Her sentences in a call, waiting to be said and being said.
 *
 * The server sends her reply a sentence at a time, each with her voice saying
 * it. They are said one after another, in order, by the avatar stage. One
 * with no voice (speech failed, or the day's cap was crossed mid-reply) is
 * shown as words for as long as they take to read, and then the next one is
 * said. Each is reported to the server as played when it has finished.
 *
 * Pure: the call hook does the playing. Tested without a phone.
 */
import type { Emotion } from './voiceProtocol.ts';

export interface Sentence {
  turn: number;
  seq: number;
  text: string;
  emotion: Emotion;
  /** Her avatar's extra expression for this sentence, if she tagged one. */
  expression?: string;
  /** Base64. "" when there is no voice for it. */
  audio: string;
  mime: string;
}

/** The sentence being said, and how. */
export interface Saying {
  sentence: Sentence;
  /** Unique to this call and sentence: the stage reports on it under this. */
  id: string;
  /** `voice`: handed to the stage; `words`: only shown. */
  mode: 'voice' | 'words';
  /** When it was handed over (voice) or put up (words). */
  since: number;
  /** When her voice was first heard saying it. Null until then, and always for words. */
  startedAt: number | null;
  /** How long her voice takes over it, when the stage said. 0 when not known. */
  durationMs: number;
}

export interface ClipQueue {
  waiting: readonly Sentence[];
  current: Saying | null;
}

export const EMPTY_QUEUE: ClipQueue = { waiting: [], current: null };

/**
 * A reply is a handful of sentences; a runaway server must not fill the phone.
 * Past this the newest sentence is not kept.
 */
export const MAX_WAITING = 32;

/** Reading time for words shown without her voice: easy pace, within bounds. */
export function readingMs(text: string): number {
  return Math.min(7000, Math.max(1800, 900 + text.length * 55));
}

function order(a: Sentence, b: Sentence): number {
  return a.turn - b.turn || a.seq - b.seq;
}

function same(a: Sentence, b: Sentence): boolean {
  return a.turn === b.turn && a.seq === b.seq;
}

/**
 * Add a sentence where it belongs: by turn, then by its place in the turn.
 * One already waiting or being said is not added twice.
 */
export function enqueue(queue: ClipQueue, sentence: Sentence): ClipQueue {
  if (queue.current && same(queue.current.sentence, sentence)) return queue;
  if (queue.waiting.some((waiting) => same(waiting, sentence))) return queue;
  if (queue.waiting.length >= MAX_WAITING) return queue;
  const waiting = [...queue.waiting, sentence].sort(order);
  return { ...queue, waiting };
}

/** The stage's id for a sentence of a call. */
export function sayingId(callTag: string, sentence: Sentence): string {
  return `${callTag}:${sentence.turn}:${sentence.seq}`;
}

/**
 * Begin the next sentence, when none is being said. A sentence with no voice
 * is begun as words.
 */
export function beginNext(
  queue: ClipQueue,
  callTag: string,
  now: number,
): { queue: ClipQueue; begun: Saying | null } {
  if (queue.current || queue.waiting.length === 0) return { queue, begun: null };
  const [sentence, ...rest] = queue.waiting;
  const begun: Saying = {
    sentence,
    id: sayingId(callTag, sentence),
    mode: sentence.audio === '' ? 'words' : 'voice',
    since: now,
    startedAt: null,
    durationMs: 0,
  };
  return { queue: { waiting: rest, current: begun }, begun };
}

/** Her voice has started on the sentence `id`. Anything about another one is old news. */
export function started(queue: ClipQueue, id: string, now: number, durationMs = 0): ClipQueue {
  const current = queue.current;
  if (!current || current.id !== id || current.mode !== 'voice' || current.startedAt !== null) {
    return queue;
  }
  return {
    ...queue,
    current: { ...current, startedAt: now, durationMs: Math.max(0, durationMs) },
  };
}

/**
 * The voice for `id` could not be played (it failed, or never started): its
 * words are shown instead, from now.
 */
export function toWords(queue: ClipQueue, id: string, now: number): ClipQueue {
  const current = queue.current;
  if (!current || current.id !== id || current.mode !== 'voice') return queue;
  return { ...queue, current: { ...current, mode: 'words', since: now, startedAt: null } };
}

/**
 * The sentence `id` has been said (or read) to its end. Returns it, to be
 * reported as played; null when `id` is not the one being said.
 */
export function finish(queue: ClipQueue, id: string): { queue: ClipQueue; finished: Saying | null } {
  const current = queue.current;
  if (!current || current.id !== id) return { queue, finished: null };
  return { queue: { ...queue, current: null }, finished: current };
}

/** Everything dropped: she was interrupted, or the call is over. Nothing is reported played. */
export function clear(): ClipQueue {
  return EMPTY_QUEUE;
}

/** Whether nothing is being said or waiting to be. */
export function idle(queue: ClipQueue): boolean {
  return queue.current === null && queue.waiting.length === 0;
}
