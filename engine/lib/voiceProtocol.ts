/**
 * A call with the character: what the phone's turn-taking (lib/callTurns.ts)
 * and the far side of the call (lib/callEngine.ts) say to each other, and how
 * she can feel.
 *
 * The far side used to be the server, over a WebSocket; it now runs in the
 * app on the core and the Worker, and the messages stayed as they were. The
 * phone's own recogniser turns the person's speech into text; nothing is
 * ever sent as sound. Her reply comes a sentence at a time: its words, how
 * she feels saying them and her voice saying them, which the phone plays in
 * order.
 *
 * Pure, so it is tested without a phone.
 */
import type { Emotion } from '../core/voice/emotion.ts';

/** How the character can feel in a reply: the core's list (core/voice/emotion.ts), handed on. */
export { DEFAULT_EMOTION, EMOTIONS, type Emotion } from '../core/voice/emotion.ts';

/** One finished turn of theirs is at most this many characters. */
export const MAX_HEARD_CHARS = 1000;

/** Why the far side is ending a call. Her goodbye may follow. */
export const CALL_ENDING_REASONS = [
  'time_limit',
  'daily_limit',
  'silence',
  'server',
  'replaced',
] as const;
export type CallEndingReason = (typeof CALL_ENDING_REASONS)[number];

/** What the far side of the call says. */
export type CallServerMessage =
  | { type: 'ready'; callId: string; maxSeconds: number; silenceSeconds: number }
  | { type: 'thinking'; turn: number }
  /**
   * One sentence of hers. `audio` (base64) is "" when there is no voice for
   * it: show the words. `expression` is the extra expression of her avatar
   * she said it with (core/voice/expressions.ts), when she tagged one.
   */
  | {
      type: 'say';
      turn: number;
      seq: number;
      text: string;
      emotion: Emotion;
      expression?: string;
      audio: string;
      mime: string;
    }
  | { type: 'turn_done'; turn: number }
  | { type: 'call_ending'; reason: CallEndingReason }
  | { type: 'error'; detail: string };

/** What the phone says. */
export type CallPhoneMessage =
  | { type: 'heard'; text: string }
  | { type: 'interrupt' }
  | { type: 'played'; turn: number; seq: number }
  | { type: 'listening' }
  | { type: 'end' };
