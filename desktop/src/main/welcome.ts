import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { blankDraft, LOCAL_BUDGET, readDraft, renderPersona, withNames, type StudioDraft } from '../lib/studio';
import type { LocalCharacter, WelcomeMode, WelcomeView } from '../lib/welcome';
import { openLocalAgent } from './localAgent';
import type { ProviderProfile } from './providerProfile';
import type { LocalSpeech } from './localSpeech';

const presets: LocalCharacter[] = [
  { name: 'Nova', personality: 'Warm and curious. Listen like an old friend, with a little playful teasing.' },
  { name: 'Luna', personality: 'Gentle, patient and thoughtful. Make space to talk and enjoy quiet moments.' },
  { name: 'Sage', personality: 'Practical and candid. Think things through together, with dry humor.' },
  { name: 'Riley', personality: 'An upbeat, spontaneous friend who loves games and telling stories.' },
];
interface Preferences extends LocalCharacter {
  studio?: StudioDraft;
  mode: WelcomeMode;
  muted: boolean;
  copied: boolean;
}

export function initialPreferences(data: unknown): Preferences {
  const state = (data && typeof data === 'object' ? data : {}) as Partial<Preferences>;
  const name = typeof state.name === 'string' && state.name.trim() ? state.name.trim().slice(0, 48) : presets[0]!.name;
  const personality = typeof state.personality === 'string' ? state.personality.slice(0, 1024) : presets[0]!.personality;
  let studio: StudioDraft | undefined;
  if (state.studio) {
    try {
      const saved = readDraft(state.studio);
      const rendered = renderPersona(saved);
      if (saved.name === name && rendered && rendered.length <= LOCAL_BUDGET) studio = saved;
    } catch { /* Keep the original basic profile if a stored editor draft was damaged. */ }
  }
  return {
    mode: state.mode === 'account' || state.mode === 'local' ? state.mode : 'home',
    name, personality: studio ? renderPersona(studio) : personality, studio, muted: state.muted === true, copied: state.copied === true && state.mode === 'local',
  };
}

interface Ports {
  folder: string;
  speech: Pick<LocalSpeech, 'speak' | 'transcribe' | 'prepare' | 'close'>;
  push(view: WelcomeView): void;
  copy(message: string): boolean;
  connect(): Promise<void>;
  back(): void;
  modules(): void;
  profile?: ProviderProfile;
  providers?(): void;
  studio?(): void;
  ollama?(): Promise<boolean>;
}

// The local profile never starts the signed-in desktop or touches an account.
export class Welcome {
  private prefs: Preferences;
  private file: string;
  private agent?: ReturnType<typeof openLocalAgent>;
  private operation?: AbortController;
  private preparing?: Promise<void>;
  private speech: WelcomeView['speech'] = 'off';
  private note = '';
  private closed = false;

  constructor(private readonly ports: Ports) {
    this.file = path.join(ports.folder, 'startup.json');
    let saved: unknown;
    try { saved = JSON.parse(readFileSync(this.file, 'utf8')); } catch { /* First launch. */ }
    this.prefs = initialPreferences(saved);
  }

  resume(): void {
    if (this.prefs.mode !== 'local') return;
    if (this.ports.profile?.label) { void this.prepare(); return; }
    if (!this.prefs.copied) return;
    try {
      this.pair();
      void this.prepare();
    } catch {
      this.prefs.copied = false;
      this.note = 'Copy the setup message to reconnect your agent.';
    }
  }

  view(): WelcomeView {
    const state = this.agent?.view();
    const provider = this.ports.profile?.label;
    const { studio, ...prefs } = this.prefs;
    return { ...prefs, presets, speech: this.speech, provider, customized: !!studio,
      look: studio?.look, greeting: studio && withNames(studio.firstMessage, prefs.name),
      agent: provider ? 'ready' : state?.status ?? 'waiting', note: this.note };
  }

  draft(): StudioDraft {
    return structuredClone(this.prefs.studio ?? blankDraft(this.prefs.name, this.prefs.personality));
  }

  edit(draft: StudioDraft): void {
    const personality = renderPersona(draft);
    if (this.closed || this.prefs.mode !== 'local' || this.operation) throw Error('Finish this turn first.');
    if (!draft.name || !personality || personality.length > LOCAL_BUDGET) throw Error('Review the name and personality.');
    const prefs = { ...this.prefs, name: draft.name, personality, studio: draft };
    try { this.write(prefs); } catch { throw Error('Could not save the character on this PC.'); }
    this.prefs = prefs;
    this.note = '';
    this.ports.profile?.resetTurns();
    if (this.agent && this.agent.view().status !== 'closed') {
      try { this.agent.setCharacter(draft.name, personality); } catch {
        this.agent.close();
        this.note = 'Character saved. Copy setup again to reconnect your agent.';
      }
    }
    this.push();
  }

  async assist(prompt: string, signal: AbortSignal): Promise<string> {
    if (!this.paired || !this.agent) throw Error('Connect your agent or choose a model in AI & voice first.');
    return this.agent.assist(prompt, signal);
  }

  async replyAgent(
    text: string,
    signal: AbortSignal,
    persona?: { name: string; personality: string },
  ): Promise<string> {
    if (!this.paired || !this.agent) throw Error('Connect your CLI agent in Settings → AI Engine first.');
    if (persona) {
      const name = persona.name.replace(/[\0-\x1f\x7f]/g, ' ').trim().slice(0, 48) || this.prefs.name;
      const personality = persona.personality.replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').trim().slice(0, LOCAL_BUDGET);
      const current = this.agent.view();
      if (current.name !== name || current.personality !== personality) {
        this.agent.setCharacter(name, personality);
      }
    }
    return this.agent.reply(text, signal);
  }

  get paired(): boolean {
    const status = this.agent?.view().status;
    return status === 'ready' || status === 'responding';
  }

  get agentStatus(): 'idle' | 'waiting' | 'ready' | 'responding' | 'closed' {
    return this.agent?.view().status ?? 'idle';
  }

  get agentInstructionFile(): string {
    return this.agent?.instructionFile ?? '';
  }

  providersChanged(): void {
    this.cancel();
    if (this.ports.profile?.label) {
      this.agent?.close();
      this.agent = undefined;
      this.prefs.copied = false;
      this.note = '';
      void this.prepare();
    }
    this.save();
  }

  private push(): void {
    if (!this.closed) this.ports.push(this.view());
  }

  private write(prefs: Preferences): void {
    mkdirSync(this.ports.folder, { recursive: true, mode: 0o700 });
    writeFileSync(this.file + '.next', JSON.stringify(prefs), { mode: 0o600 });
    renameSync(this.file + '.next', this.file);
  }

  private save(): void {
    try {
      this.write(this.prefs);
    } catch {
      this.note = 'Could not save setup. Check the free space on this PC.';
    }
    this.push();
  }

  private pair(): void {
    if (this.agent) return;
    this.agent = openLocalAgent({
      root: path.join(this.ports.folder, 'agent'),
      character: { name: this.prefs.name, personality: this.prefs.personality },
      setupSpeech: () => this.prepare(),
      changed: (next) => {
        if (this.prefs.mode !== 'local' || this.closed) return;
        if (next.status === 'closed') {
          this.prefs.copied = false;
          this.save();
          return;
        }
        if (this.prefs.name !== next.name || this.prefs.personality !== next.personality) {
          if (this.prefs.studio && this.prefs.personality === next.personality) {
            this.prefs.studio.name = next.name;
          } else this.prefs.studio = undefined;
          this.prefs.name = next.name;
          this.prefs.personality = next.personality;
          this.save();
        } else this.push();
      },
    });
  }

  private async prepare(): Promise<void> {
    if (this.speech === 'ready' || this.closed || this.prefs.mode !== 'local') return;
    if (this.preparing) return this.preparing;
    this.speech = 'preparing';
    this.note = 'Preparing Whisper on this PC…';
    this.push();
    this.preparing = this.ports.speech.prepare((f) => {
      if (this.prefs.mode !== 'local') return;
      this.note = 'Preparing Whisper… ' + Math.round(f * 100) + '%';
      this.push();
    }).then(() => {
      this.speech = 'ready';
      this.note = '';
    }, () => {
      this.speech = 'failed';
      this.note = 'Whisper could not start. You can type or retry voice setup.';
    }).finally(() => {
      this.preparing = undefined;
      this.push();
    });
    return this.preparing;
  }

  private cancel(): void {
    this.operation?.abort();
    this.operation = undefined;
  }

  async choose(mode: WelcomeMode): Promise<void> {
    if (this.closed) return;
    if (mode === 'account') {
      if (this.prefs.mode === 'local') return;
      this.prefs.mode = 'account';
      this.note = '';
      this.push();
      try { await this.ports.connect(); } catch {
        this.note = 'Could not open sign-in. Try again or choose Local Only.';
        this.push();
      }
      return;
    }
    if (mode === 'local' && this.prefs.mode !== 'home') return;
    this.cancel();
    this.prefs.mode = mode;
    this.note = '';
    if (mode === 'home') {
      this.agent?.close();
      this.agent = undefined;
      this.prefs.copied = false;
      this.ports.profile?.resetTurns();
      this.ports.back();
    }
    this.save();
    if (mode === 'local' && this.ports.profile?.label) void this.prepare();
  }

  async act(action: unknown, arg?: unknown, extra?: unknown): Promise<unknown> {
    if (this.closed) return;
    if (action === 'view') return this.view();
    if (action === 'choose' && (arg === 'local' || arg === 'account' || arg === 'home')) return this.choose(arg);
    if (this.prefs.mode !== 'local') return;
    if (action === 'studio') return this.ports.studio?.();
    if (action === 'providers') return this.ports.providers?.();
    if (action === 'ollama') return this.ports.ollama?.();
    if (action === 'modules') return this.ports.modules();
    if (action === 'cancel') return this.cancel();
    if (action === 'mute' && typeof arg === 'boolean') {
      this.prefs.muted = arg;
      return this.save();
    }
    if (action === 'character' && typeof arg === 'string' && arg.trim() && typeof extra === 'string') {
      this.cancel();
      const { name, personality } = initialPreferences({ name: arg, personality: extra });
      this.ports.profile?.resetTurns();
      this.prefs.studio = undefined;
      this.prefs.name = name;
      this.prefs.personality = personality;
      this.agent?.setCharacter(name, personality);
      return this.save();
    }
    if (action === 'copy') {
      try {
        this.cancel();
        this.agent?.close();
        this.agent = undefined;
        this.prefs.copied = false;
        this.pair();
        if (!this.ports.copy(this.agent!.instruction)) throw new Error('Clipboard unavailable');
        this.prefs.copied = true;
        this.note = '';
        this.save();
        void this.prepare();
        return true;
      } catch {
        this.agent?.close();
        this.agent = undefined;
        this.prefs.copied = false;
        this.note = 'Could not copy setup. Check clipboard and local folder permissions, then try again.';
        this.save();
        return false;
      }
    }
    if (action === 'speech') return this.prepare();
    if (action === 'transcribe') {
      if (this.operation || !(arg instanceof Float32Array) || !arg.length || arg.length > 480000 ||
        !arg.every(Number.isFinite) || this.speech !== 'ready') return '';
      const task = this.operation = new AbortController();
      try {
        const line = await this.ports.speech.transcribe(arg, task.signal);
        return task.signal.aborted ? '' : line;
      } catch {
        return '';
      } finally { if (this.operation === task) this.operation = undefined; }
    }
    if (action !== 'send') return;
    const blank = { text: '', audio: '', note: '' };
    if (typeof arg !== 'string' || !arg.trim() || arg.length > 4000) return { ...blank, note: 'Send a shorter message.' };
    if (this.operation) return { ...blank, note: 'Wait for this reply or press Stop.' };
    const profile = this.ports.profile;
    if (!profile?.label && (!this.agent || this.agent.view().status !== 'ready')) return { ...blank, note: 'Reconnect your agent to continue.' };
    const task = this.operation = new AbortController();
    try {
      const text = profile?.label
        ? await profile.localReply(this.prefs, arg.trim(), task.signal)
        : await this.agent!.reply(arg.trim(), task.signal);
      if (task.signal.aborted) return blank;
      if (this.prefs.muted) return { ...blank, text };
      try {
        const audio = profile ? await profile.speak(text, task.signal) : await this.ports.speech.speak(text, task.signal);
        if (task.signal.aborted) return blank;
        return { ...blank, text, audio: this.prefs.muted ? '' : audio };
      } catch {
        return task.signal.aborted ? blank : { ...blank, text, note: 'Voice unavailable. Check your voice in AI & voice.' };
      }
    } catch {
      if (task.signal.aborted) return blank;
      if (profile?.label) return { ...blank, note: 'No reply. Check your model, server or key in AI & voice.' };
      return { ...blank, note: 'Your agent didn’t answer. Check the agent or reconnect in Settings.' };
    } finally { if (this.operation === task) this.operation = undefined; }
  }

  connected(): void {
    this.prefs.mode = 'account';
    this.save();
  }

  close(): void {
    this.closed = true;
    this.cancel();
    this.agent?.close(true);
  }
}
