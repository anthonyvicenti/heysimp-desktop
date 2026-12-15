/**
 * Asking the model for a whole answer that nobody watches arrive (what to
 * remember, what to forget, a character's sheet), and the signals that bound
 * how long anything may take.
 */
import type { ChatRequest, WorkerClient } from './client.ts';
import { abortError, WorkerError } from './errors.ts';
import type { ChatUsage } from './sse.ts';

/** What the core needs of the Worker client: its chat stream. */
export type Chat = Pick<WorkerClient, 'chat'>;

/**
 * A signal that aborts when `signal` does or `ms` passes, and a `done` to
 * call afterwards so the timer goes. `timedOut()` says which it was.
 */
export function withTimeout(
  signal: AbortSignal | undefined,
  ms: number,
): { signal: AbortSignal; done: () => void; timedOut: () => boolean } {
  const controller = new AbortController();
  let late = false;
  const onAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', onAbort);
  const timer = setTimeout(() => {
    late = true;
    controller.abort();
  }, ms);
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
    timedOut: () => late,
  };
}

export interface Answer {
  text: string;
  usage: ChatUsage | null;
}

/**
 * The model's whole answer to `request`. Throws a WorkerError (`upstream` when
 * it takes longer than `ms`), or an AbortError when `signal` stops it.
 */
export async function ask(chat: Chat, request: ChatRequest, ms: number, signal?: AbortSignal): Promise<Answer> {
  const bound = withTimeout(signal, ms);
  try {
    const stream = await chat.chat(request, bound.signal);
    const parts: string[] = [];
    for await (const delta of stream) parts.push(delta);
    return { text: parts.join(''), usage: stream.usage };
  } catch (error) {
    if (bound.timedOut()) throw new WorkerError('upstream', `no answer within ${Math.round(ms / 1000)}s`);
    if (signal?.aborted) throw abortError();
    throw error;
  } finally {
    bound.done();
  }
}
