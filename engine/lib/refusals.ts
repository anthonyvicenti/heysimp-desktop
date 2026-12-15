/**
 * The two refusals a shared server gives, and what the app makes of them.
 *
 * The app is shared with a list of invited people, each with a daily spending
 * cap. The Worker says so in two fixed ways, on any request, and the core
 * reads them (core/worker/errors.ts):
 *
 * - `not_invited`: this person's address is not (or no longer) on the list.
 *   The app signs them out and says why on the sign-in screen.
 * - `daily_limit`, with the whole seconds until their own midnight: chat and
 *   starting a call are refused until then. She says one short line in her
 *   place, not an error box, and the call button says when calls are back.
 *
 * Neither is ever retried by the app.
 *
 * Nothing here touches the phone, so it is tested without one.
 */
import { oneLine } from '../core/characters/service.ts';
import type { ConversationLine } from './conversation.ts';

/** Her line in her place when the day's words are used up. */
export const OUT_OF_WORDS = "I'm out of words for today. Talk tomorrow?";
/** What the call button says until the cap is lifted. */
export const CALLS_BACK_TOMORROW = 'Calls are back tomorrow';
/** The message of an error for a refusal that is not shown in her place. */
export const NOT_INVITED_SHORT = 'This app is invite-only for now.';

/** An email address is at most this long; anything longer is cut. */
const MAX_EMAIL_CHARS = 254;

/** The next midnight on the phone's own clock, after `now`. */
export function nextLocalMidnight(now: number): number {
  const day = new Date(now);
  day.setHours(24, 0, 0, 0);
  return day.getTime();
}

/**
 * Until when the cap holds, on the phone's clock: what the server said, or
 * the phone's own midnight when it said nothing usable.
 */
export function limitedUntil(now: number, retryAfter: number | null): number {
  return retryAfter === null ? nextLocalMidnight(now) : now + retryAfter;
}

/**
 * The end of the period her line belongs to. A refusal while an earlier one
 * still holds is the same period, so her line is the same line and the chat
 * gets it once, not once per message refused.
 */
export function periodEnd(previous: number | null, now: number, fresh: number): number {
  return previous !== null && previous > now ? previous : fresh;
}

/**
 * Her line in her place. It is the app's, not the server's: never said aloud
 * (her voice would be refused too), and one per period by its id.
 */
export function outOfWordsLine(until: number): ConversationLine {
  return {
    id: `out-of-words-${until}`,
    speaker: 'agent',
    text: OUT_OF_WORDS,
    emotion: 'shy',
    quiet: true,
  };
}

/** What the sign-in screen says to someone who is not on the list. */
export function notInvitedMessage(email: string | null | undefined): string {
  const address = oneLine(email ?? '').slice(0, MAX_EMAIL_CHARS).trim();
  return (
    'This app is invite-only for now. Ask whoever sent you the link to add ' +
    `${address === '' ? 'your address' : address}.`
  );
}

// --- telling the app ----------------------------------------------------------------

type Listener = () => void;
/** Only the sign-in listens. A few more are allowed; past that, the oldest goes. */
const MAX_LISTENERS = 4;
const listeners: Listener[] = [];

/**
 * Called when any request is refused as not invited. Each listener is told;
 * one that throws does not stop the others.
 */
export function tellNotInvited(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // The others must still hear it.
    }
  }
}

/** Hear every not-invited refusal. Returns the way to stop hearing them. */
export function onNotInvited(listener: Listener): () => void {
  listeners.push(listener);
  if (listeners.length > MAX_LISTENERS) listeners.shift();
  return () => {
    const at = listeners.indexOf(listener);
    if (at >= 0) listeners.splice(at, 1);
  };
}
