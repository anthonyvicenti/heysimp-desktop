/**
 * The conversation on screen: lines from calls and typed lines, in one thread.
 *
 * The core keeps the conversation (in Supabase). What is here is the part of
 * it on screen: loaded when the screen opens, then added to as people talk.
 * Nothing is written to the phone's storage.
 */
import { MAX_SPEECH_CHARS } from '../core/limits.ts';
import type { ExpressionCue } from './faceCues.ts';
import type { Emotion } from './voiceProtocol.ts';

export interface ConversationLine {
  id: string;
  speaker: 'user' | 'agent';
  text: string;
  /** How the character felt saying it. Known for typed replies only. */
  emotion?: Emotion;
  /**
   * Her avatar's extra expressions in it, where each sentence that had one
   * starts (lib/faceCues.ts). Known only for a reply written on this screen.
   */
  expressions?: ExpressionCue[];
  /**
   * True for a line the app puts in her place (the day's words are used up).
   * It is captioned and kept in the chat, never said aloud or replayed, and
   * the server has no copy of it.
   */
  quiet?: boolean;
}

/** A piece of the character's voice: base64 audio and what kind it is. */
export interface SpeechClip {
  audio: string;
  mime: string;
}

/** A long conversation must not grow without limit. */
export const MAX_LINES = 100;
/**
 * The most a person can type or dictate in one message. A stored line may be
 * longer (core/limits.ts MAX_MESSAGE_CONTENT_CHARS, the database's bound):
 * that one is what the core holds a message to, and room for her replies.
 */
export const MAX_MESSAGE_CHARS = 2000;
/** The longest line said aloud: what the Worker voices in one go (core/limits.ts). */
export { MAX_SPEECH_CHARS };

/** Add a line, or replace the one with the same id (a call's lines grow as they are spoken). */
export function upsertLine(
  lines: readonly ConversationLine[],
  line: ConversationLine,
  maxLines = MAX_LINES,
): ConversationLine[] {
  if (line.text.trim() === '') return lines as ConversationLine[];
  const index = lines.findIndex((existing) => existing.id === line.id);
  if (index >= 0) {
    const next = lines.slice();
    next[index] = line;
    return next;
  }
  return [...lines, line].slice(-maxLines);
}

/**
 * The conversation as the server has it, in place of what is on screen.
 * Returns `shown` itself when nothing changed, so the screen does not redraw.
 */
export function refreshed(
  server: readonly ConversationLine[],
  shown: readonly ConversationLine[],
  maxLines = MAX_LINES,
): ConversationLine[] {
  const next = server.slice(-maxLines);
  const same =
    next.length === shown.length &&
    next.every((line, index) => line.id === shown[index]!.id && line.text === shown[index]!.text);
  return same ? (shown as ConversationLine[]) : next;
}

export function removeLine(lines: readonly ConversationLine[], id: string): ConversationLine[] {
  return lines.filter((line) => line.id !== id);
}

/**
 * Whether a line gets a play button: the character's, short enough to be
 * spoken, and not one the app says quietly in her place.
 */
export function canReplay(line: ConversationLine): boolean {
  const length = line.text.trim().length;
  return line.speaker === 'agent' && !line.quiet && length > 0 && length <= MAX_SPEECH_CHARS;
}

/** Where the person is when a typed reply arrives. */
export interface Moment {
  /** The main screen, with the character on it, is the one showing. */
  onScreen: boolean;
  /** The app is in front, not in the background. */
  appInFront: boolean;
  inCall: boolean;
}

/**
 * Whether a typed reply is said out loud as it arrives. Only where she can be
 * seen saying it, and never over a call. A line too long to speak is only shown.
 */
export function saidOnArrival(line: ConversationLine, moment: Moment): boolean {
  return canReplay(line) && moment.onScreen && moment.appInFront && !moment.inCall;
}
