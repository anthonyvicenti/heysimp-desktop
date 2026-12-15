/**
 * Stand-ins for the Worker, for tests: a fetch that answers as the Worker
 * would, and a chat that streams scripted answers. Nothing leaves the process.
 */
import type { ChatRequest, ChatStream, Fetch } from '../worker/client.ts';
import { abortError } from '../worker/errors.ts';
import type { ChatUsage } from '../worker/sse.ts';

/** `data:` lines as OpenRouter streams them: one per piece of `text`, then usage and [DONE]. */
export function sseLines(pieces: string[], options: { usage?: boolean; done?: boolean } = {}): string {
  const lines = pieces.map((piece) => `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
  if (options.usage ?? true) {
    lines.push(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 5, cost: 0.0001 } })}\n\n`);
  }
  if (options.done ?? true) lines.push('data: [DONE]\n\n');
  return lines.join('');
}

/** A streamed body cut into the byte pieces given, optionally failing after them. */
export function streamedBody(pieces: Uint8Array[], options: { failAfter?: boolean } = {}): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at < pieces.length) {
        controller.enqueue(pieces[at]!);
        at += 1;
      } else if (options.failAfter) {
        controller.error(new TypeError('network connection lost'));
      } else {
        controller.close();
      }
    },
  });
}

/** `bytes` cut every `size` bytes, so pieces split lines and characters anywhere. */
export function chopped(bytes: Uint8Array, size: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += size) out.push(bytes.slice(at, at + size));
  return out;
}

export interface SeenRequest {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

/** A fetch answering with `answer`, recording each request. */
export function fakeFetch(answer: (request: SeenRequest, signal?: AbortSignal | null) => Response | Promise<Response>): {
  fetch: Fetch;
  seen: SeenRequest[];
} {
  const seen: SeenRequest[] = [];
  const fetch: Fetch = async (input, init = {}) => {
    const headers = new Headers(init.headers);
    let body: unknown = init.body ?? null;
    if (typeof body === 'string' && headers.get('content-type')?.includes('json')) body = JSON.parse(body);
    const request = { url: input, method: init.method ?? 'GET', headers, body };
    seen.push(request);
    if (init.signal?.aborted) throw abortError();
    return answer(request, init.signal);
  };
  return { fetch, seen };
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/** One scripted answer: its pieces, or an error thrown when asked (or partway, after `pieces`). */
export interface Scripted {
  pieces?: string[];
  error?: Error;
  /** Throw `error` after the pieces, as a stream cut halfway would. */
  midway?: boolean;
  /** Wait this long before each piece. */
  delayMs?: number;
}

/** A chat that answers each request with the next scripted answer. */
export class FakeChat {
  readonly requests: ChatRequest[] = [];
  private readonly script: Scripted[];

  constructor(script: (Scripted | string)[]) {
    this.script = script.map((item) => (typeof item === 'string' ? { pieces: [item] } : item));
  }

  async chat(request: ChatRequest, signal?: AbortSignal): Promise<ChatStream> {
    this.requests.push(request);
    const next = this.script.shift() ?? { pieces: [''] };
    if (signal?.aborted) throw abortError();
    if (next.error && !next.midway) throw next.error;
    let usage: ChatUsage | null = null;
    async function* deltas(): AsyncGenerator<string> {
      for (const piece of next.pieces ?? []) {
        if (next.delayMs) await waitOrAbort(next.delayMs, signal);
        if (signal?.aborted) throw abortError();
        yield piece;
      }
      if (next.error) throw next.error;
      usage = { promptTokens: 10, completionTokens: 3, cost: null };
    }
    return {
      get usage() {
        return usage;
      },
      [Symbol.asyncIterator]: () => deltas(),
    };
  }
}

function waitOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(abortError());
    });
  });
}

/** An embedding that puts texts sharing a word close together: a stand-in for meaning. */
export function fakeEmbed(dimensions = 512) {
  return async (texts: string[]): Promise<number[][]> =>
    texts.map((text) => {
      const vector = new Array<number>(dimensions).fill(0);
      for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
        let hash = 0;
        for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % dimensions;
        vector[hash]! += 1;
      }
      vector[dimensions - 1] = 0.01;
      return vector;
    });
}
