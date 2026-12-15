/**
 * A message that is spoken instead of typed: what the phone's recogniser has
 * made of it so far.
 *
 * The recogniser reports a sentence in pieces. While it is being said it
 * sends guesses, each replacing the last; when the sentence ends it sends the
 * finished one. This keeps the finished sentences and the current guess, and
 * says what the message is at any moment. Pure, so it is tested without a phone.
 */
import { MAX_MESSAGE_CHARS } from './conversation.ts';

export interface Heard {
  /** Sentences the recogniser has finished with. */
  finished: readonly string[];
  /** Its guess at the one being said, replaced as it goes. */
  guess: string;
}

export const NOTHING_HEARD: Heard = { finished: [], guess: '' };

/** A message is one thing said, not a recording of an afternoon. */
export const MAX_LISTEN_MS = 120_000;

function tidy(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The message as heard so far, no longer than a typed one may be. */
export function heardText(heard: Heard, max: number = MAX_MESSAGE_CHARS): string {
  return tidy([...heard.finished, heard.guess].join(' ')).slice(0, Math.max(0, max)).trim();
}

/** Whether as much has been heard as one message can hold. */
export function heardEnough(heard: Heard, max: number = MAX_MESSAGE_CHARS): boolean {
  return tidy([...heard.finished, heard.guess].join(' ')).length >= max;
}

/** What has been heard, after the recogniser reports `text`. */
export function hear(heard: Heard, text: string, isFinal: boolean): Heard {
  const words = tidy(text);
  if (!isFinal) return words === heard.guess ? heard : { ...heard, guess: words };
  // An empty finished sentence only clears the guess it replaces.
  if (words === '') return heard.guess === '' ? heard : { ...heard, guess: '' };
  return { finished: [...heard.finished, words], guess: '' };
}
