/** User-selected endpoints. Called only for an explicit model check or turn. */
export type Endpoint = { url: string; model: string; key?: string; voice?: string };
export type Message = { role: 'system' | 'user' | 'assistant'; content: string };

const jsonLimit = 1024 * 1024;
const audioLimit = 12 * 1024 * 1024;

export function validateUrl(url: string, ollama = false): string {
  const invalid = () => Error(ollama
    ? 'Use a local Ollama base URL on this computer.'
    : 'Use an HTTPS base URL or HTTP on this computer. Leave out credentials, queries and fragments.');
  if (typeof url !== 'string' || url.length > 2048) throw invalid();
  const raw = url.trim();
  if (!/^https?:\/\/[^/]/i.test(raw) || /[\s\\?#\0-\x1f\x7f]/.test(raw) || /^https?:\/\/[^/]*@/i.test(raw)) {
    throw invalid();
  }
  let base: URL;
  try { base = new URL(raw); } catch { throw invalid(); }
  const local = base.hostname === 'localhost' || base.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(base.hostname);
  if (base.username || base.password || (!local && (ollama || base.protocol !== 'https:'))) throw invalid();
  return base.href.replace(/\/+$/, '');
}

type Row = Record<string, unknown>;
function row(value: unknown): value is Row {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function remote(item: Row): boolean {
  return 'remote_host' in item || 'remote_model' in item || item.remote === true || item.cloud === true;
}

function localModel(value: unknown): value is string {
  return typeof value === 'string' && value.length < 256 &&
    /^[a-z0-9][a-z0-9._/-]*(?::[a-z0-9][a-z0-9._-]*)?$/i.test(value) &&
    !/(?:^|[./:_-])cloud(?:$|[./:_-])/i.test(value);
}

function label(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\0-\x1f\x7f]/.test(value)) {
    throw Error('Check your model or voice name.');
  }
  return value.trim();
}

function headersFor(key?: string): Record<string, string> {
  if (key === undefined || key === '') return {};
  if (typeof key !== 'string' || key.length > 4096 || !/^[!-~]+$/.test(key)) {
    throw Error('Check your provider key.');
  }
  return { Authorization: 'Bearer ' + key };
}

interface Call {
  url: string;
  body?: object;
  key?: string;
  audio?: boolean;
  timeout: number;
}

// Cover both response headers and the entire stream with the same deadline.
// Keep provider errors, URLs, request content and abort reasons out of the UI.
async function exchange(call: Call, signal: AbortSignal | undefined, request: typeof fetch): Promise<Buffer> {
  const headers = headersFor(call.key);
  const body = call.body ? JSON.stringify(call.body) : undefined;
  if (body && Buffer.byteLength(body) > 256 * 1024) throw Error('Try a shorter conversation.');
  if (body) headers['Content-Type'] = 'application/json';
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) throw Error('Request cancelled.');
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, call.timeout);
  const active = controller.signal;
  const interrupted = new Promise<never>((_, reject) => {
    active.addEventListener('abort', () => reject(Error()), { once: true });
  });
  let failure = 'Could not reach the provider. Check the address and try again.';
  async function receive() {
    const options = {
      method: body ? 'POST' : 'GET', headers, body, signal: active,
      credentials: 'omit', cache: 'no-store', redirect: 'error',
    } as const;
    const response = await request(call.url, options);
    const limit = call.audio ? audioLimit : jsonLimit;
    const reader = response.body?.getReader();
    const stop = () => { void reader?.cancel().catch(() => {}); };
    active.addEventListener('abort', stop, { once: true });
    try {
      active.throwIfAborted();
      if (response.redirected || !response.ok) {
        failure = response.status === 401 || response.status === 403
          ? 'The provider declined access. Check your key and model permissions.'
          : 'The provider refused the request. Check the base URL and model.';
        throw Error();
      }
      failure = 'The provider returned an invalid response.';
      if (!reader || Number(response.headers.get('content-length')) > limit) throw Error();
      const chunks: Uint8Array[] = [];
      let used = 0;
      for (;;) {
        const part = await reader.read();
        active.throwIfAborted();
        if (part.done) break;
        if (used + part.value.byteLength > limit) throw Error();
        chunks.push(part.value);
        used += part.value.byteLength;
      }
      return Buffer.concat(chunks, used);
    } catch {
      stop();
      throw Error();
    } finally {
      active.removeEventListener('abort', stop);
      reader?.releaseLock();
    }
  }
  try {
    return await Promise.race([receive(), interrupted]);
  } catch {
    if (signal?.aborted) throw Error('Request cancelled.');
    if (active.aborted) throw Error('The provider timed out. Try again.');
    throw Error(failure);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

function parse(bytes: Buffer): Row {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (row(value) && !('error' in value)) return value;
  } catch { /* Never forward a JSON parser error containing part of a reply. */ }
  throw Error('The provider did not return a usable response.');
}

/** A loopback address cannot establish whether an installed server forwards requests. */
export async function listOllama(url: string, signal?: AbortSignal, request = fetch): Promise<string[]> {
  const tags = parse(await exchange({
    url: validateUrl(url, true) + '/api/tags', timeout: 8_000,
  }, signal, request));
  if (remote(tags) || !Array.isArray(tags.models)) throw Error('Could not list local Ollama models.');
  const names = new Set<string>();
  for (const item of tags.models) {
    if (!row(item) || !localModel(item.name) || remote(item) ||
      (item.model !== undefined && item.model !== item.name) ||
      (row(item.details) && remote(item.details)) ||
      (item.size !== undefined && (typeof item.size !== 'number' || !Number.isSafeInteger(item.size) || item.size <= 0)) ||
      (Array.isArray(item.capabilities) && !item.capabilities.some(c => c === 'completion' || c === 'chat'))) continue;
    names.add(item.name);
    if (names.size >= 256) break;
  }
  return [...names];
}

export async function customChat(
  provider: 'ollama' | 'compatible', config: Endpoint, messages: Message[], signal?: AbortSignal, request = fetch,
): Promise<string> {
  const ollama = provider === 'ollama';
  const model = label(config.model);
  if (ollama && !localModel(model)) throw Error('Choose a local Ollama chat model.');
  if (!Array.isArray(messages) || !messages.length || messages.length > 128) throw Error('Check the conversation length.');
  const history = messages.map(({ role, content }) => {
    if (!['system', 'user', 'assistant'].includes(role) || typeof content !== 'string' ||
      !content.trim() || content.length > 60_000) throw Error('Check the message length.');
    return { role, content };
  });
  if (history.reduce((size, message) => size + message.content.length, 0) > 60_000) {
    throw Error('Try a shorter conversation.');
  }
  const response = parse(await exchange({
    url: validateUrl(config.url, ollama) + (ollama ? '/api/chat' : '/chat/completions'),
    key: ollama ? undefined : config.key,
    body: { model, messages: history, stream: false },
    timeout: 120_000,
  }, signal, request));
  const choice = ollama ? response : Array.isArray(response.choices) ? response.choices[0] as unknown : undefined;
  const message = row(choice) ? choice.message : undefined;
  if ((ollama && (remote(response) || response.done === false)) || !row(message) ||
    (message.role !== undefined && message.role !== 'assistant') || typeof message.content !== 'string' ||
    !message.content.trim() || message.content.length > 4000 || message.content.includes('\0')) {
    throw Error('The model did not return a usable reply. Ask for a shorter answer or try another model.');
  }
  return message.content.trim();
}

/** The avatar decodes the clip with atob, so it expects bare base64. */
export async function customSpeak(
  config: Endpoint, text: string, signal?: AbortSignal, request = fetch,
): Promise<string> {
  if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw Error('Choose a shorter line to speak.');
  const bytes = await exchange({
    url: validateUrl(config.url) + '/audio/speech', key: config.key,
    body: { model: label(config.model), voice: label(config.voice ?? 'alloy'), input: text, response_format: 'mp3' },
    audio: true, timeout: 60_000,
  }, signal, request);
  const wave = bytes.length > 44 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE';
  const mp3 = bytes.length > 10 && (bytes.toString('ascii', 0, 3) === 'ID3' ||
    (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0));
  if (!wave && !mp3) throw Error('The voice provider did not return MP3 or WAV audio.');
  return bytes.toString('base64');
}
