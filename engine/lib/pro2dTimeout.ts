/**
 * Every request to the avatar builder ends: a picture upload (a new avatar, a
 * tweak, an expression, an answer) within 90 s, anything else within 20 s.
 * Past that the request is stopped and a WorkerError (`network`, reason
 * `timeout`) says so, so a form is never left on "Sending the picture…".
 *
 * The caller's own signal still stops it as before (an AbortError, not a failure).
 */
import { abortError, isAbort, WorkerError } from '../core/worker/errors.ts';

export const PRO2D_UPLOAD_TIMEOUT_MS = 90 * 1000;
export const PRO2D_TIMEOUT_MS = 20 * 1000;
/** An upload still going after this is said to be still going. */
export const PRO2D_SLOW_SEND_MS = 10 * 1000;

export const PRO2D_STILL_SENDING = 'Still sending… (large pictures take a moment)';
export const PRO2D_NOT_SENT = "Couldn't send the picture. Check your connection and try again.";

export interface Timers {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export const REAL_TIMERS: Timers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * `send`, with `stillGoing` called once if it has not ended after
 * PRO2D_SLOW_SEND_MS: a big picture on a slow connection is said to be still
 * going, not stuck. Nothing is said once it has ended, however it ended.
 */
export async function withSlowNote<T>(
  send: () => Promise<T>,
  stillGoing: () => void,
  timers: Timers = REAL_TIMERS,
): Promise<T> {
  const slow = timers.setTimeout(stillGoing, PRO2D_SLOW_SEND_MS);
  try {
    return await send();
  } finally {
    timers.clearTimeout(slow);
  }
}

/** True for the error a request that took too long ends with. */
export function isPro2dTimeout(failure: unknown): boolean {
  return failure instanceof WorkerError && failure.kind === 'network' && failure.reason === 'timeout';
}

/**
 * `run` with a signal that is stopped after `ms`, or when `signal` is. Past
 * `ms` it ends with the timeout error, whatever `run` does with the stop.
 */
export async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms: number,
  signal?: AbortSignal,
  timers: Timers = REAL_TIMERS,
): Promise<T> {
  if (signal?.aborted) throw abortError();
  const controller = new AbortController();
  let timedOut = false;
  let endRace: (error: Error) => void = () => {};
  const ended = new Promise<never>((_, reject) => {
    endRace = reject;
  });
  // Their stop ends it at once, even if the request does not listen.
  const stop = () => {
    controller.abort();
    endRace(abortError());
  };
  signal?.addEventListener('abort', stop);
  const handle = timers.setTimeout(() => {
    timedOut = true;
    controller.abort();
    endRace(new WorkerError('network', 'the avatar builder took too long', { reason: 'timeout' }));
  }, ms);
  try {
    return await Promise.race([run(controller.signal), ended]);
  } catch (failure) {
    if (timedOut && (isAbort(failure) || !(failure instanceof WorkerError) || failure.kind === 'network')) {
      throw new WorkerError('network', 'the avatar builder took too long', { reason: 'timeout' });
    }
    throw failure;
  } finally {
    timers.clearTimeout(handle);
    signal?.removeEventListener('abort', stop);
  }
}

/** What an upload's failure is said as: not sent (too long, or no connection), else as `words` says. */
export function uploadWordsFor(failure: unknown, words: (failure: unknown) => string): string {
  if (isPro2dTimeout(failure) || (failure instanceof WorkerError && failure.kind === 'network')) return PRO2D_NOT_SENT;
  return words(failure);
}
