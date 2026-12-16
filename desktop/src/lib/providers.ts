export interface Connection {
  url: string;
  model: string;
  hasKey: boolean;
}

export interface ProviderOptions {
  chat: 'heysimp' | 'agent' | 'ollama' | 'llama_server' | 'compatible';
  voice: 'heysimp' | 'pocket' | 'system' | 'compatible';
  pocketVoice?: string;
  systemVoice: string;
  ollama: { url: string; model: string };
  llm: Connection;
  tts: Connection & { voice: string };
}

export interface ProviderView extends ProviderOptions {
  connected: boolean;
  persistent: boolean;
  paired: boolean;
}

// Omitted keeps the saved key for this endpoint. An empty value deletes it.
export interface ProviderUpdate extends ProviderOptions {
  llmKey?: string;
  ttsKey?: string;
}

export interface ProvidersAPI {
  view(): Promise<ProviderView>;
  save(options: ProviderUpdate): Promise<ProviderView>;
  preview(options: ProviderUpdate): Promise<string>;
  voices(): Promise<string[]>;
  models(url: string): Promise<string[]>;
  copyAgent(): Promise<void>;
  copyCodex(): Promise<void>;
  modules(): Promise<void>;
  close(): void;
}

declare global {
  interface Window { providers: ProvidersAPI }
}
