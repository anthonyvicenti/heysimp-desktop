/**
 * What to tell the person when something from the core or the Worker went
 * wrong: one short, calm line, never a code.
 *
 * The two refusals of a shared app keep the words the sharing round gave
 * them (lib/refusals.ts): not invited signs the person out and the sign-in
 * screen says why; the day's cap is her line in her place in the chat, and
 * "Calls are back tomorrow" on the call button. Elsewhere (a screen that is
 * not the chat) the cap is said plainly.
 *
 * Pure, so it is tested without a phone.
 */
import { CharacterProblem } from '../core/characters/service.ts';
import { DraftFailed } from '../core/characters/draft.ts';
import { ReplyFailed } from '../core/chat/reply.ts';
import {
  MAX_ARCHIVED_CHARACTERS_PER_USER,
  MAX_CHARACTERS_PER_USER,
  MAX_OWN_VOICES,
  OWN_VOICES_MADE_PER_DAY,
} from '../core/limits.ts';
import { ForgetFailed } from '../core/memory/forget.ts';
import { StoreError } from '../core/store/store.ts';
import { WorkerError, type WorkerErrorKind } from '../core/worker/errors.ts';
import { NOT_INVITED_SHORT } from './refusals.ts';

export const SIGN_IN_AGAIN = 'Please sign in again.';
/** Too many requests in a minute: the Worker asks for a moment. */
export const SLOW_DOWN = 'That was a lot at once. Give it a few seconds and try again.';
/** OpenRouter or HeyGen failed, or the reply broke off. */
export const NOT_GETTING_THROUGH = "Couldn't get through just now. Try again in a moment.";
export const NO_CONNECTION = 'Could not reach the server. Check your connection.';
/** The day's cap, said on a screen other than the chat. */
export const LIMIT_FOR_TODAY = "That's the limit for today. It's back tomorrow.";
/** A cloned voice HeyGen is still finishing, or could not make from the recording. */
export const VOICE_NOT_READY = 'That voice is still being made. Give it a few seconds.';
export const VOICE_FAILED = 'That voice could not be made. Try another recording.';
/** The Worker's daily count of new voices (429 `rate_limited`, reason `voices_made`). Deleting one doesn't give it back. */
export const VOICES_MADE_TODAY = `You've made ${OWN_VOICES_MADE_PER_DAY} new voices today, the most for one day. Deleted voices still count. You can make more after midnight.`;
/** Their own voices are full (400 `bad_request`, reason `too_many_voices`). */
export const VOICES_FULL = `You have ${MAX_OWN_VOICES} voices, the most you can keep. Delete one to make room.`;

const WORKER_WORDS: Partial<Record<WorkerErrorKind, string>> = {
  unauthorized: SIGN_IN_AGAIN,
  not_invited: NOT_INVITED_SHORT,
  daily_limit: LIMIT_FOR_TODAY,
  rate_limited: SLOW_DOWN,
  upstream: NOT_GETTING_THROUGH,
  cut: NOT_GETTING_THROUGH,
  network: NO_CONNECTION,
};

/** The line for a failure from the core or the Worker, or `fallback` for anything else. */
export function wordsFor(failure: unknown, fallback: string): string {
  if (failure instanceof WorkerError) {
    if (failure.reason === 'cleanup_pending') return 'Avatar removal is incomplete. Try again to finish erasing your data.';
    if (failure.reason === 'voice_not_ready') return VOICE_NOT_READY;
    if (failure.reason === 'voice_failed') return VOICE_FAILED;
    if (failure.reason === 'voices_made') return VOICES_MADE_TODAY;
    if (failure.reason === 'too_many_voices') return VOICES_FULL;
    return WORKER_WORDS[failure.kind] ?? fallback;
  }
  if (failure instanceof StoreError) {
    switch (failure.kind) {
      case 'too_many_characters':
        return `You have ${MAX_CHARACTERS_PER_USER} characters, the most there can be. Archive one to make room.`;
      case 'archive_full':
        return `The archive holds ${MAX_ARCHIVED_CHARACTERS_PER_USER} characters and is full.`;
      case 'memory_full':
        return 'They remember as much as they can hold. Forget something first.';
      case 'memory_is_history':
        return 'That one has already been replaced by something newer.';
      default:
        return fallback;
    }
  }
  if (failure instanceof CharacterProblem) {
    if (failure.field === 'sample') {
      return 'That recording cannot be used: it is empty, over 10 MB, or not a sound file.';
    }
    if (failure.field === 'voice') return 'That voice is not one on offer any more. Pick another.';
    return fallback;
  }
  if (failure instanceof ReplyFailed) return 'No reply came back. Try again.';
  if (failure instanceof DraftFailed) return 'Nothing usable was written. Try again.';
  if (failure instanceof ForgetFailed) return 'That could not be forgotten. Nothing was removed. Try again.';
  return fallback;
}

/** Whether a failure is the Worker saying this person is not on the invite list. */
export function isNotInvited(failure: unknown): boolean {
  return failure instanceof WorkerError && failure.kind === 'not_invited';
}

/** Whether a failure is the day's cap. */
export function isDailyLimit(failure: unknown): boolean {
  return failure instanceof WorkerError && failure.kind === 'daily_limit';
}

/** Whether a failure is the caller having stopped it, which is nothing to report. */
export function isStopped(failure: unknown): boolean {
  return failure instanceof Error && failure.name === 'AbortError';
}
