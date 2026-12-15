/**
 * The app's side of the Worker (system 1 contract, "The Worker's API"): the
 * one place that holds the keys and passes requests on to OpenRouter and
 * HeyGen. Every request carries the person's Supabase access token and their
 * time zone (the day the cap is counted in).
 *
 * `fetch` is passed in. On the phone it must be one whose responses stream
 * (`expo/fetch`); a fetch without a readable body still works, the reply then
 * arriving all at once at the end.
 */
import { avatarClient } from './avatarClient.ts';
import type { ChatBody, EmbedBody, ListenBody, LookBody, RouteBody, SpeechBody } from '../contract/chat.ts';
import { MAX_EMBED_TEXT_CHARS, MAX_EMBED_TEXTS, MAX_SPEECH_CHARS, MAX_VOICE_NAME_CHARS } from '../limits.ts';
import { abortError, errorFor, WorkerError } from './errors.ts';
import { type ChatUsage, eventsOf, SseLines, Utf8Stream } from './sse.ts';

// What crosses to the Worker is declared once, in contract/chat.ts, which the
// Worker's checks read too. The requests below are those bodies as the core's
// callers write them.
export type { ChatFeature, ChatMessage, SpeechFeature } from '../contract/chat.ts';

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A chat body, with `max_tokens` under the name it has on this side. */
export interface ChatRequest extends Omit<ChatBody, 'max_tokens'> {
  maxTokens?: number;
}

/** Her words as they come, then what the request used. */
export interface ChatStream extends AsyncIterable<string> {
  /** Set once the stream has ended, when OpenRouter reported it. */
  readonly usage: ChatUsage | null;
}

/**
 * A stretch of a call, for listen-in: "you" from their microphone, "them"
 * from the computer's sound. The method called says which `kind` it is.
 */
export type ListenRequest = Omit<ListenBody, 'kind'>;

export interface ListenJudgement {
  /** answer: what they just said on the microphone was to her after all. */
  say: 'answer' | 'nudge' | 'comment' | 'none';
  about: string;
  /** The call's mood, for her face while she listens ('' when not given). */
  mood: string;
}

export type RouteRequest = RouteBody;

export type SpeechRequest = SpeechBody;

export interface Clip {
  audio: Uint8Array;
  mime: string;
}

export type ClonedVoiceStatus = 'pending' | 'ready' | 'failed';

export interface ClonedVoice {
  id: string;
  name: string;
  status: ClonedVoiceStatus;
  problem: string;
  createdAt: Date | null;
}

function voiceStatusOf(value: unknown): ClonedVoiceStatus {
  return value === 'pending' || value === 'ready' || value === 'failed' ? value : 'ready';
}

/** A recording to clone a voice from: a Blob on the web, a file reference on the phone. */
export type VoiceSample = Blob | { uri: string; name: string; type: string };

export interface Spending {
  day: string;
  spentUsd: number;
  /** Null when this person has no cap. */
  capUsd: number | null;
  byFeature: Record<string, number>;
}

export interface WorkerClientOptions {
  /** `WORKER_URL`, without a trailing slash. */
  baseUrl: string;
  fetch: Fetch;
  /** The person's current Supabase access token. Null when signed out. */
  getToken: () => Promise<string | null>;
  /** Their IANA time zone. */
  timezone?: () => string;
  now?: () => Date;
}

export class WorkerClient {
  private readonly options: WorkerClientOptions;

  readonly avatars: ReturnType<typeof avatarClient>;

  constructor(options: WorkerClientOptions) {
    this.options = { ...options, baseUrl: options.baseUrl.replace(/\/+$/, '') };
    this.avatars = avatarClient(this.send.bind(this), this.options.baseUrl);
  }

  /** Her reply, streamed. Throws a WorkerError when refused, before any words. */
  async chat(request: ChatRequest, signal?: AbortSignal): Promise<ChatStream> {
    const body: ChatBody = {
      model: request.model,
      messages: request.messages,
      feature: request.feature,
    };
    if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
    if (request.temperature !== undefined) body.temperature = request.temperature;
    const response = await this.send('/v1/chat', jsonInit(body), signal);
    return streamOf(response, signal);
  }

  /** One 512-number vector per text, in order. 1 to 32 texts. */
  async embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length < 1 || texts.length > MAX_EMBED_TEXTS) {
      throw new WorkerError('bad_request', `${texts.length} texts in one request`);
    }
    const sent = texts.map((text) => text.slice(0, MAX_EMBED_TEXT_CHARS));
    if (sent.some((text) => !text.trim())) throw new WorkerError('bad_request', 'a blank text');
    const body: EmbedBody = { texts: sent, feature: 'memory' };
    const response = await this.send('/v1/embed', jsonInit(body), signal);
    const data = (await readJson(response)) as { vectors?: unknown };
    const vectors = data?.vectors;
    if (
      !Array.isArray(vectors) ||
      vectors.length !== sent.length ||
      !vectors.every((v) => Array.isArray(v) && v.every((x) => typeof x === 'number'))
    ) {
      throw new WorkerError('upstream', 'the embeddings came back unreadable');
    }
    return vectors as number[][];
  }

  /**
   * Whether a message asks for work on the person's computer (`POST /v1/route`,
   * a small fast model). False for anything the router did not clearly call PC.
   */
  async route(request: RouteRequest, signal?: AbortSignal): Promise<boolean> {
    const text = request.text.trim();
    if (!text) return false;
    const body: RouteBody = {
      text,
      history: request.history ?? [],
      assistants: request.assistants ?? [],
      feature: request.feature,
    };
    const response = await this.send('/v1/route', jsonInit(body), signal);
    const data = (await readJson(response)) as { pc?: unknown };
    return data?.pc === true;
  }

  /**
   * The desktop's listen-in (`POST /v1/listen`): whether she should speak up
   * about a call now ("judge"), or meeting notes for it ("notes").
   */
  async listenJudge(request: ListenRequest, signal?: AbortSignal): Promise<ListenJudgement> {
    const body: ListenBody = { ...request, kind: 'judge' };
    const response = await this.send('/v1/listen', jsonInit(body), signal);
    const data = (await readJson(response)) as { say?: unknown; about?: unknown; mood?: unknown };
    // "funny" is what the server called a comment before.
    const said = data?.say === 'funny' ? 'comment' : data?.say;
    const say = said === 'answer' || said === 'nudge' || said === 'comment' ? said : 'none';
    return {
      say,
      about: say === 'none' || typeof data.about !== 'string' ? '' : data.about,
      mood: typeof data?.mood === 'string' ? data.mood.slice(0, 20) : '',
    };
  }

  async listenNotes(request: ListenRequest, signal?: AbortSignal): Promise<string> {
    const body: ListenBody = { ...request, kind: 'notes' };
    const response = await this.send('/v1/listen', jsonInit(body), signal);
    const data = (await readJson(response)) as { notes?: unknown };
    if (typeof data?.notes !== 'string' || !data.notes.trim()) throw new WorkerError('upstream', 'no notes');
    return data.notes;
  }

  /** A short memory of a call she listened in on, from its notes: under 560 characters. */
  async listenBrief(request: { notes: string; name?: string }, signal?: AbortSignal): Promise<string> {
    const body: ListenBody = { kind: 'brief', lines: [], earlier: request.notes, ...(request.name ? { name: request.name } : {}) };
    const response = await this.send('/v1/listen', jsonInit(body), signal);
    const data = (await readJson(response)) as { brief?: unknown };
    if (typeof data?.brief !== 'string' || !data.brief.trim()) throw new WorkerError('upstream', 'no brief');
    return data.brief.trim();
  }

  /** A screenshot they asked her to look at (`POST /v1/look`), described in words for her. */
  async look(request: LookBody, signal?: AbortSignal): Promise<string> {
    const response = await this.send('/v1/look', jsonInit(request), signal);
    const data = (await readJson(response)) as { description?: unknown };
    if (typeof data?.description !== 'string' || !data.description.trim()) throw new WorkerError('upstream', 'no description');
    return data.description;
  }

  /** Her voice saying `text`, as an MP3. */
  async speech(request: SpeechRequest, signal?: AbortSignal): Promise<Clip> {
    const text = request.text.trim();
    if (!text || text.length > MAX_SPEECH_CHARS) {
      throw new WorkerError('bad_request', `a line of ${text.length} characters`);
    }
    const body: SpeechBody = { text, voice: request.voice, feature: request.feature };
    if (request.emotion) body.emotion = request.emotion;
    if (request.direction) body.direction = request.direction;
    const response = await this.send('/v1/speech', jsonInit(body), signal);
    const audio = new Uint8Array(await response.arrayBuffer());
    if (!audio.length) throw new WorkerError('upstream', 'an empty clip');
    const mime = (response.headers.get('content-type') ?? 'audio/mpeg').split(';')[0]!.trim();
    return { audio, mime };
  }

  /** The voices this person cloned. */
  async listVoices(signal?: AbortSignal): Promise<ClonedVoice[]> {
    const response = await this.send('/v1/voices', { method: 'GET' }, signal);
    const data = (await readJson(response)) as { voices?: unknown };
    const voices = Array.isArray(data?.voices) ? data.voices : [];
    return voices.flatMap((raw) => {
      const voice = raw as { id?: unknown; name?: unknown; status?: unknown; problem?: unknown; created_at?: unknown };
      if (typeof voice.id !== 'string' || typeof voice.name !== 'string') return [];
      const at = typeof voice.created_at === 'string' ? new Date(voice.created_at) : null;
      return [
        {
          id: voice.id,
          name: voice.name,
          status: voiceStatusOf(voice.status),
          problem: typeof voice.problem === 'string' ? voice.problem : '',
          createdAt: at && !Number.isNaN(at.getTime()) ? at : null,
        },
      ];
    });
  }

  /** Clone a voice from a recording (10 MB at most): HeyGen makes it. */
  async cloneVoice(name: string, sample: VoiceSample, signal?: AbortSignal): Promise<ClonedVoice> {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > MAX_VOICE_NAME_CHARS) throw new WorkerError('bad_request', 'a voice name out of bounds');
    const form = new FormData();
    form.append('name', trimmed);
    // React Native's FormData takes a file reference ({uri, name, type}) in place of a Blob.
    form.append('sample', sample as Blob);
    const response = await this.send('/v1/voices', { method: 'POST', body: form }, signal);
    const data = (await readJson(response)) as { id?: unknown; name?: unknown; status?: unknown; problem?: unknown };
    if (typeof data?.id !== 'string') throw new WorkerError('upstream', 'the voice came back unreadable');
    return {
      id: data.id,
      name: typeof data.name === 'string' ? data.name : trimmed,
      status: voiceStatusOf(data.status),
      problem: typeof data.problem === 'string' ? data.problem : '',
      createdAt: null,
    };
  }

  /** Delete a voice they cloned. False when it was not theirs (404). */
  async deleteVoice(id: string, signal?: AbortSignal): Promise<boolean> {
    try {
      await this.send(`/v1/voices/${encodeURIComponent(id)}`, { method: 'DELETE' }, signal);
      return true;
    } catch (error) {
      if (error instanceof WorkerError && error.kind === 'not_found') return false;
      throw error;
    }
  }

  /** What today has cost them so far, and their cap. */
  async spending(signal?: AbortSignal): Promise<Spending> {
    const response = await this.send('/v1/me/spending', { method: 'GET' }, signal);
    const data = (await readJson(response)) as Record<string, unknown>;
    const byFeature: Record<string, number> = {};
    if (data?.by_feature && typeof data.by_feature === 'object') {
      for (const [feature, amount] of Object.entries(data.by_feature as Record<string, unknown>)) {
        if (typeof amount === 'number') byFeature[feature] = amount;
      }
    }
    return {
      day: typeof data?.day === 'string' ? data.day : '',
      spentUsd: typeof data?.spent_usd === 'number' ? data.spent_usd : 0,
      capUsd: typeof data?.cap_usd === 'number' ? data.cap_usd : null,
      byFeature,
    };
  }

  /**
   * One request to the avatar builder (`/v1/pro2d/...`, the shapes of
   * `lib/pro2d.ts`), with the person's sign-in: its JSON, read but not
   * checked (the app's parsers do that). Throws a WorkerError when refused.
   */
  async pro2d(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    if (!path.startsWith('/v1/pro2d/') || path.includes('..')) {
      throw new WorkerError('bad_request', 'not an avatar builder path');
    }
    const init: RequestInit = body === undefined ? { method } : { ...jsonInit(body), method };
    return readJson(await this.send(path, init, signal));
  }

  /** One request with the person's sign-in. Resolves only for a 2xx; throws a WorkerError otherwise. */
  private async send(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    if (signal?.aborted) throw abortError();
    const token = await this.options.getToken();
    if (!token) throw new WorkerError('unauthorized', 'not signed in', { status: 401 });
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    const timezone = this.options.timezone?.();
    if (timezone) headers.set('X-Timezone', timezone);
    let response: Response;
    try {
      response = await this.options.fetch(`${this.options.baseUrl}${path}`, { ...init, headers, signal });
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw abortError();
      throw new WorkerError('network', 'could not reach the Worker');
    }
    if (response.ok) return response;
    let refusal: { detail?: unknown; reason?: unknown } | null = null;
    try {
      refusal = (await response.json()) as { detail?: unknown; reason?: unknown };
    } catch {
      // Not JSON: the status says enough.
    }
    throw errorFor(
      response.status,
      refusal?.detail ?? null,
      response.headers.get('retry-after'),
      this.options.now?.() ?? new Date(),
      refusal?.reason ?? null,
      refusal,
    );
  }
}

function jsonInit(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new WorkerError('upstream', 'the Worker sent something unreadable', { status: response.status });
  }
}

/** The pieces of a response's body as they come, or all of it at once when it cannot stream. */
async function* bodyPieces(response: Response, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const body = response.body as ReadableStream<Uint8Array> | null;
  if (!body || typeof body.getReader !== 'function') {
    const all = new Uint8Array(await response.arrayBuffer());
    if (all.length) yield all;
    return;
  }
  const reader = body.getReader();
  // Only a stream left part-read is cancelled: cancelling one that has ended
  // made expo/fetch's native side log "The stream is not in a state that
  // permits close" after every reply (live walk, 8 Dec 2026).
  let ended = false;
  const cancel = () => {
    if (ended) return;
    ended = true;
    try {
      reader.cancel().catch(() => undefined);
    } catch {
      // Already closed.
    }
  };
  signal?.addEventListener('abort', cancel);
  try {
    for (;;) {
      if (signal?.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (done) ended = true;
      if (signal?.aborted) throw abortError();
      if (done) return;
      if (value?.length) yield value;
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
  }
}

function streamOf(response: Response, signal?: AbortSignal): ChatStream {
  let usage: ChatUsage | null = null;
  let started = false;
  async function* deltas(): AsyncGenerator<string> {
    if (started) throw new Error('a reply stream can be read once');
    started = true;
    const text = new Utf8Stream();
    const lines = new SseLines();
    let finished = false;
    const handle = function* (batch: string[]): Generator<string> {
      for (const line of batch) {
        for (const event of eventsOf(line)) {
          if (event.type === 'delta') yield event.text;
          else if (event.type === 'usage') usage = event.usage;
          else if (event.type === 'error') throw new WorkerError('upstream', 'the model failed mid-reply', { status: 502 });
          else finished = true;
        }
      }
    };
    try {
      for await (const piece of bodyPieces(response, signal)) {
        // After [DONE] the rest (nothing, from the Worker) is read to the
        // stream's own end rather than cut off: cancelling it there is what
        // expo/fetch logged an error for.
        if (!finished) yield* handle(lines.push(text.push(piece)));
      }
    } catch (error) {
      if (finished && !signal?.aborted) return; // Everything that mattered came.
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw abortError();
      if (error instanceof WorkerError) throw error;
      throw new WorkerError('cut', 'the reply stream broke off');
    }
    if (finished) return;
    yield* handle(lines.push(text.end()));
    yield* handle(lines.end());
    if (!finished) throw new WorkerError('cut', 'the reply stream ended before [DONE]');
  }
  return {
    get usage() {
      return usage;
    },
    [Symbol.asyncIterator]: () => deltas(),
  };
}
