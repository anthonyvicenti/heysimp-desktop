/**
 * What one pass over a person's conversations may spend: requests to the
 * model, and time to start them in. Reading and forgetting spend from the
 * same one (read.ts, forget.ts), and neither starts a request once it is
 * used up: what is left to do is kept, and the next pass goes on from it.
 */
import type { Chat } from '../worker/ask.ts';

export const REQUESTS_PER_PASS = 12;
export const PASS_MS = 2 * 60_000;

/** What is left of one pass's allowance. */
export interface Allowance {
  requests: number;
  /** No request is started after this (ms). */
  until: number;
}

export const allowanceFrom = (now: Date, requests: number = REQUESTS_PER_PASS): Allowance => ({
  requests: Math.min(Math.floor(requests) || 0, REQUESTS_PER_PASS),
  until: now.getTime() + PASS_MS,
});

export const usedUp = (allowance: Allowance, now: () => Date): boolean =>
  allowance.requests <= 0 || now().getTime() >= allowance.until;

/** The model, with each request to it taken off the allowance. */
export function counted(chat: Chat, allowance: Allowance): Chat {
  return {
    chat: (request, signal) => {
      allowance.requests -= 1;
      return chat.chat(request, signal);
    },
  };
}
