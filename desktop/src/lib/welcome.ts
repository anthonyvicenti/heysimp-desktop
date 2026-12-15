export type WelcomeMode = 'home' | 'local' | 'account';
export interface LocalCharacter {
  name: string;
  personality: string;
}
export interface WelcomeView extends LocalCharacter {
  mode: WelcomeMode;
  muted: boolean;
  copied: boolean;
  provider?: string;
  look?: string;
  greeting?: string;
  customized?: boolean;
  agent: 'waiting' | 'ready' | 'responding' | 'closed';
  speech: 'off' | 'preparing' | 'ready' | 'failed';
  note: string;
  presets: LocalCharacter[];
}
export interface WelcomeAPI {
  view(): Promise<WelcomeView>;
  listen(onView: (view: WelcomeView) => void): () => void;
  choose(mode: WelcomeMode): Promise<void>;
  copy(): Promise<boolean>;
  setCharacter(name: string, personality: string): Promise<void>;
  mute(muted: boolean): Promise<void>;
  modules(): Promise<void>;
  providers(): Promise<void>;
  studio(): Promise<void>;
  ollama(): Promise<boolean>;
  send(text: string): Promise<{ text: string; audio: string; note: string }>;
  cancel(): void;
  transcribe(samples: Float32Array): Promise<string>;
  speech(): Promise<void>;
}
declare global {
  interface Window { welcome: WelcomeAPI }
}
