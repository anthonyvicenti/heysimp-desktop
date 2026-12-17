import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProviderOptions, ProviderUpdate, ProviderView } from '../lib/providers';
import type { LocalCharacter } from '../lib/welcome';
import { customChat, customSpeak, validateUrl, type Message } from './customProvider';
import type { LocalSpeech } from './localSpeech';
import { DEFAULT_POCKET_VOICE_ID } from './pocketTts';

interface Vault {
  available(): boolean;
  seal(plain: string): Buffer;
  open(bytes: Buffer): string;
}
interface Profile {
  options: ProviderOptions;
  llmKey?: string;
  ttsKey?: string;
}

function defaults(connected: boolean, hasPocket = false): Profile {
  return { options: {
    chat: connected ? 'heysimp' : 'agent',
    voice: connected ? 'heysimp' : (hasPocket ? 'pocket' : 'system'),
    pocketVoice: DEFAULT_POCKET_VOICE_ID,
    systemVoice: '',
    ollama: { url: 'http://127.0.0.1:11434', model: '' },
    llm: { url: 'https://api.openai.com/v1', model: '', hasKey: false },
    tts: { url: 'http://127.0.0.1:8880/v1', model: 'kokoro', voice: 'af_heart', hasKey: false },
  } };
}

function field(value: unknown, required = false, max = 160): string {
  if (typeof value !== 'string' || value.length > max || /[\0-\x1f\x7f]/.test(value) || (required && !value.trim())) {
    throw Error('Check the provider address, model and voice.');
  }
  return value.trim();
}

function key(input: unknown, saved: string | undefined, same: boolean): string | undefined {
  if (input === undefined) {
    if (saved && !same) throw Error('Enter a new key or remove the saved key for this address.');
    return saved;
  }
  if (typeof input !== 'string' || input.length > 4096 || /[^!-~]/.test(input)) throw Error('Check your key.');
  return input || undefined;
}

// Construct a new allowlisted object. Secrets only leave this class on a
// request to the exact endpoint they were saved for, never in a UI snapshot.
function parse(input: ProviderUpdate, old: Profile, connected: boolean): Profile {
  if (!input || !input.llm || !input.tts || !input.ollama) throw Error('Check provider settings.');
  const { chat, voice } = input;
  if (!(chat === 'agent' || chat === 'ollama' || chat === 'llama_server' || chat === 'compatible' || (connected && chat === 'heysimp')) ||
      !(voice === 'pocket' || voice === 'system' || voice === 'compatible' || (connected && voice === 'heysimp'))) {
    throw Error('Choose an available chat and voice.');
  }
  const llm = validateUrl(field(input.llm.url, true, 512));
  const tts = validateUrl(field(input.tts.url, true, 512));
  const llmKey = key(input.llmKey, old.llmKey, llm === old.options.llm.url);
  const ttsKey = key(input.ttsKey, old.ttsKey, tts === old.options.tts.url);
  const options: ProviderOptions = {
    chat, voice, pocketVoice: field(input.pocketVoice ?? old.options.pocketVoice ?? DEFAULT_POCKET_VOICE_ID) || DEFAULT_POCKET_VOICE_ID,
    systemVoice: field(input.systemVoice),
    ollama: { url: validateUrl(field(input.ollama.url, true, 512), true), model: field(input.ollama.model, chat === 'ollama') },
    llm: { url: llm, model: field(input.llm.model, chat === 'compatible'), hasKey: !!llmKey },
    tts: { url: tts, model: field(input.tts.model, voice === 'compatible'),
      voice: field(input.tts.voice, voice === 'compatible'), hasKey: !!ttsKey },
  };
  return { options, llmKey, ttsKey };
}

export class ProviderProfile {
  private profile: Profile;
  private readonly file: string;
  private turns: Message[] = [];
  private windowsVoice?: Promise<void>;
  private lifetime = new AbortController();
  private readonly persistent: boolean;

  constructor(
    private readonly folder: string,
    readonly connected: boolean,
    private readonly vault: Vault,
    private readonly speech: Pick<LocalSpeech, 'speak'>,
    private readonly request = fetch,
    private readonly pocket?: { speak(text: string, opts?: { voiceId?: string; signal?: AbortSignal }): Promise<string> },
  ) {
    this.file = join(folder, 'providers.sealed');
    this.profile = defaults(connected, Boolean(pocket));
    this.persistent = vault.available();
    if (this.persistent && existsSync(this.file)) {
      try {
        const saved: Profile = JSON.parse(vault.open(readFileSync(this.file)));
        this.profile = parse({ ...saved.options, llmKey: saved.llmKey, ttsKey: saved.ttsKey }, this.profile, connected);
      } catch { /* An unreadable profile cannot supply a key. */ }
    }
  }

  get chat() { return this.profile.options.chat; }
  get voice() { return this.profile.options.voice; }
  get label(): string {
    const { chat, ollama, llm } = this.profile.options;
    return chat === 'ollama' ? 'Ollama · ' + ollama.model : chat === 'compatible' ? llm.model : '';
  }

  view(paired: boolean): ProviderView {
    return { ...structuredClone(this.profile.options), connected: this.connected, persistent: this.persistent, paired };
  }

  assertActive(): void { this.lifetime.signal.throwIfAborted(); }

  save(input: ProviderUpdate): void {
    this.assertActive();
    const next = parse(input, this.profile, this.connected);
    if (this.persistent) {
      try {
        const bytes = this.vault.seal(JSON.stringify(next));
        mkdirSync(this.folder, { recursive: true, mode: 0o700 });
        writeFileSync(this.file + '.next', bytes, { mode: 0o600 });
        renameSync(this.file + '.next', this.file);
      } catch { throw Error('Could not save encrypted settings on this computer.'); }
    }
    const old = this.profile.options;
    if (next.options.chat !== old.chat || next.llmKey !== this.profile.llmKey ||
      next.options.llm.url !== old.llm.url || next.options.llm.model !== old.llm.model ||
      next.options.ollama.url !== old.ollama.url || next.options.ollama.model !== old.ollama.model) this.resetTurns();
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.profile = next;
  }

  private signal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal;
  }

  resetTurns(): void { this.turns = []; }

  async localReply(persona: LocalCharacter, text: string, signal: AbortSignal): Promise<string> {
    const turns = this.turns;
    const user: Message = { role: 'user', content: text };
    const answer = await this.complete([
      { role: 'system', content: 'Speak as ' + persona.name + '. ' + persona.personality +
        '\nReply conversationally in the user’s language. Keep it short and natural for speech.' },
      ...turns, user,
    ], signal);
    if (turns === this.turns && !signal.aborted) {
      turns.push(user, { role: 'assistant', content: answer });
      while (turns.length > 16 || turns.reduce((n, item) => n + item.content.length, 0) > 20000) turns.splice(0, 2);
    }
    return answer;
  }

  async complete(messages: Message[], signal?: AbortSignal): Promise<string> {
    const { options, llmKey } = this.profile;
    const { chat, llm, ollama } = options;
    if (chat !== 'ollama' && chat !== 'compatible') throw Error('Choose a chat provider first.');
    const active = this.signal(signal);
    active.throwIfAborted();
    const result = await customChat(chat, chat === 'ollama' ? ollama : { ...llm, key: llmKey }, messages, active, this.request);
    active.throwIfAborted();
    return result;
  }

  // A live turn can request several sentences ahead. System.Speech has a
  // single active synthesizer, so don't let a later clip interrupt the first.
  private async systemClip(text: string, active: AbortSignal, name: string): Promise<string> {
    const before = this.windowsVoice;
    let done!: () => void;
    const queued = this.windowsVoice = new Promise<void>(resolve => { done = resolve; });
    try {
      if (before) await before;
      active.throwIfAborted();
      return await this.speech.speak(text, active, name);
    } finally {
      if (this.windowsVoice === queued) this.windowsVoice = undefined;
      done();
    }
  }

  async speak(text: string, signal?: AbortSignal, preview?: ProviderUpdate): Promise<string> {
    const { options, ttsKey } = preview ? parse({ ...preview, chat: this.chat, llm: this.profile.options.llm,
      ollama: this.profile.options.ollama, llmKey: undefined }, this.profile, this.connected) : this.profile;
    if (options.voice === 'heysimp') throw Error('Preview this voice on your HeySimp character.');
    const active = this.signal(signal);
    active.throwIfAborted();
    const audio = options.voice === 'pocket'
      ? (this.pocket
        ? await this.pocket.speak(text, { voiceId: options.pocketVoice, signal: active })
        : await this.systemClip(text, active, options.systemVoice))
      : options.voice === 'system'
        ? await this.systemClip(text, active, options.systemVoice)
        : await customSpeak({ ...options.tts, key: ttsKey }, text, active, this.request);
    active.throwIfAborted();
    return audio;
  }

  close(): void {
    this.lifetime.abort();
    this.resetTurns();
    this.profile = defaults(this.connected);
  }
}
