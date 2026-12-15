/**
 * Reading a chat reply as it streams: OpenRouter's OpenAI-style server-sent
 * events, passed through the Worker unchanged (`data: {...}` lines, ending
 * `data: [DONE]`, with `: comment` lines to keep the connection open).
 *
 * Bytes arrive in pieces that can split a line, and a character, anywhere.
 * `Utf8Stream` and `SseLines` put them back together; `eventsOf` turns
 * the lines into text deltas and the final usage.
 */

/** UTF-8 bytes to text, a piece at a time, holding back a character split across pieces. */
export class Utf8Stream {
  private readonly decoder = new TextDecoder('utf-8');

  push(bytes: Uint8Array): string {
    return this.decoder.decode(bytes, { stream: true });
  }

  end(): string {
    return this.decoder.decode();
  }
}

/** Text in, whole lines out. A line longer than `maxLine` is refused rather than held forever. */
export class SseLines {
  private buffer = '';
  private readonly maxLine: number;

  constructor(maxLine = 1_000_000) {
    this.maxLine = maxLine;
  }

  push(text: string): string[] {
    this.buffer += text;
    // A CR at the very end may be the first half of a CRLF split across pieces.
    const heldCr = this.buffer.endsWith('\r');
    const lines = (heldCr ? this.buffer.slice(0, -1) : this.buffer).split(/\r\n|\n|\r/);
    this.buffer = (lines.pop() ?? '') + (heldCr ? '\r' : '');
    if (this.buffer.length > this.maxLine) throw new Error('a stream line ran past its bound');
    return lines;
  }

  end(): string[] {
    const rest = this.buffer.replace(/\r$/, '');
    this.buffer = '';
    return rest ? [rest] : [];
  }
}

/** What a reply's request used, as OpenRouter reported it. */
export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
  /** US dollars, when OpenRouter said. */
  cost: number | null;
}

export type ChatEvent =
  | { type: 'delta'; text: string }
  | { type: 'usage'; usage: ChatUsage }
  | { type: 'error'; message: string }
  | { type: 'done' };

/** The events in one `data:` payload. Lines that are not data (comments, blanks) give none. */
export function eventsOf(line: string): ChatEvent[] {
  if (!line.startsWith('data:')) return [];
  const payload = line.slice(5).trim();
  if (!payload) return [];
  if (payload === '[DONE]') return [{ type: 'done' }];
  let data: unknown;
  try {
    data = JSON.parse(payload);
  } catch {
    return [];
  }
  if (!data || typeof data !== 'object') return [];
  const events: ChatEvent[] = [];
  const record = data as Record<string, unknown>;
  if (record.error) {
    const error = record.error as { message?: unknown };
    events.push({ type: 'error', message: typeof error.message === 'string' ? error.message : 'stream error' });
    return events;
  }
  const choices = Array.isArray(record.choices) ? record.choices : [];
  for (const choice of choices) {
    const delta = (choice as { delta?: { content?: unknown } } | null)?.delta;
    if (delta && typeof delta.content === 'string' && delta.content) {
      events.push({ type: 'delta', text: delta.content });
    }
  }
  const usage = record.usage as Record<string, unknown> | undefined;
  if (usage && typeof usage === 'object') {
    const count = (value: unknown) => (typeof value === 'number' && value >= 0 ? value : 0);
    events.push({
      type: 'usage',
      usage: {
        promptTokens: count(usage.prompt_tokens),
        completionTokens: count(usage.completion_tokens),
        cost: typeof usage.cost === 'number' ? usage.cost : null,
      },
    });
  }
  return events;
}
