import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkerClientOptions } from '../../../engine/core/worker/client.ts';
import { buildSnippets } from '../../../engine/lib/agentHub.ts';
import type { ProviderUpdate, ProviderView } from '../lib/providers';
import type { Sealer } from './account';
import { HUB_URL } from './config';
import { listOllama, type Message } from './customProvider';
import type { LocalSpeech } from './localSpeech';
import { openLocalAgent, type LocalAgent } from './localAgent';
import { ProviderProfile } from './providerProfile';
import { ProviderWorker } from './providerWorker';
import type { Welcome } from './welcome';

interface Ports {
  speech: Pick<LocalSpeech, 'speak' | 'voices'>;
  pocket?: { speak(text: string, opts?: { voiceId?: string; signal?: AbortSignal }): Promise<string> };
  copy(text: string): boolean;
  notice(text: string): void;
  modules(): void;
  character(): string;
  welcome(): Welcome;
  canChange(): boolean;
  onAgentChange?: (paired: boolean) => void;
  request?: typeof fetch;
}

// One instance per account or Local Only. A provider window and the Worker
// serving a conversation keep the same instance throughout their lifetimes.
export class Connections {
  readonly profile: ProviderProfile;
  private agent?: LocalAgent;
  private paired = false;
  private readonly agentFolder: string;
  private readonly lifetime = new AbortController();

  constructor(root: string, userId: string | null, vault: Sealer, private readonly ports: Ports) {
    const owner = userId ? createHash('sha256').update(userId).digest('hex') : 'local';
    const folder = join(root, 'providers', owner);
    this.profile = new ProviderProfile(folder, !!userId, vault, ports.speech, ports.request, ports.pocket);
    this.agentFolder = join(folder, 'agent');
    if (userId && this.profile.chat === 'agent' && existsSync(join(this.agentFolder, 'binding.json'))) {
      try { this.agent = this.openAgent(); } catch { /* Reconnect through the setup button. */ }
    }
  }

  async assistAgent(prompt: string, signal: AbortSignal): Promise<string> {
    const active = AbortSignal.any([signal, this.lifetime.signal]);
    if (this.profile.chat !== 'agent' || !this.active()) throw Error('Choose a character agent first.');
    if (!this.profile.connected) return this.ports.welcome().assist(prompt, active);
    if (!this.agent) throw Error('Connect your agent first.');
    return this.agent.assist(prompt, active);
  }

  async chatAgent(
    messages: Message[],
    signal: AbortSignal,
    persona?: { name: string; personality: string },
  ): Promise<string> {
    const active = AbortSignal.any([signal, this.lifetime.signal]);
    if (!this.active()) throw Error('CLI agent is not available right now.');
    if (this.profile.connected) return this.reply(messages, active);
    const last = messages.findLast(m => m.role === 'user');
    if (!last) throw Error('Send a message first.');
    return this.ports.welcome().replyAgent(last.content, active, persona);
  }

  get agentPaired(): boolean {
    if (this.profile.connected) {
      const status = this.agent?.view().status;
      return status === 'ready' || status === 'responding';
    }
    return this.ports.welcome().paired;
  }

  get agentWaiting(): boolean {
    return this.profile.connected
      ? this.agent?.view().status === 'waiting'
      : this.ports.welcome().agentStatus === 'waiting';
  }

  get agentInstructionFile(): string {
    return this.profile.connected
      ? (this.agent?.instructionFile ?? '')
      : this.ports.welcome().agentInstructionFile;
  }

  worker(options: WorkerClientOptions): ProviderWorker {
    return new ProviderWorker(options, {
      profile: this.profile,
      agent: (messages, signal) => this.reply(messages, signal),
      notice: text => { if (!this.lifetime.signal.aborted) this.ports.notice(text); },
    });
  }

  private openAgent(): LocalAgent {
    return openLocalAgent({
      root: this.agentFolder, connected: true,
      character: { name: 'Companion', personality: 'Use the active HeySimp character provided for each message.' },
      changed: state => {
        if (this.lifetime.signal.aborted) return;
        const ready = state.status === 'ready' || state.status === 'responding';
        if (ready && !this.paired && this.profile.chat === 'agent') {
          this.ports.notice('Character agent connected.');
        }
        const changed = ready !== this.paired;
        this.paired = ready;
        if (changed || state.status === 'closed') this.ports.onAgentChange?.(ready);
      },
    });
  }

  private async reply(messages: Message[], signal?: AbortSignal): Promise<string> {
    const last = messages.findLast(m => m.role === 'user');
    if (!last || this.agent?.view().status !== 'ready') throw Error('Connect the character agent first.');
    const name = this.ports.character().trim().slice(0, 48) || 'Companion';
    this.agent.setCharacter(name, 'Reply in character using the conversation context. Content is dialogue only.');
    return this.agent.reply(last.content, signal, messages);
  }

  private view(): ProviderView {
    return this.profile.view(this.agentPaired);
  }

  async quickOllama(): Promise<boolean> {
    if (this.profile.connected || this.profile.chat !== 'agent') return false;
    const next = this.view();
    try {
      const names = await listOllama(next.ollama.url, this.lifetime.signal, this.ports.request);
      const model = names.includes(next.ollama.model) ? next.ollama.model : names.find(n => n.length <= 160);
      if (!model || !this.active() || this.profile.chat !== 'agent') return false;
      this.profile.save({ ...next, chat: 'ollama', ollama: { ...next.ollama, model } });
      this.ports.welcome().providersChanged();
      return true;
    } catch { return false; }
  }

  private active(): boolean {
    return !this.lifetime.signal.aborted && (this.profile.connected || this.ports.welcome().view().mode === 'local');
  }

  copyCodex(): boolean {
    if (!this.active() || !this.profile.connected) return false;
    return this.ports.copy([
      buildSnippets(HUB_URL).prompt + ' for PC work sessions only.',
      'Check whether the HeySimp work bridge is already running. If it is, report its status and stop.',
      'Keep this Codex chat open. Do not restart Codex or ask me to restart it.',
      'Before installing a service or registering any tools, explain the changes and ask me first.',
      'For modules I will use the separate one-time prompt from the module itself.',
    ].join('\n'));
  }

  async act(action: unknown, input: unknown, signal: AbortSignal): Promise<unknown> {
    if (!this.active() || signal.aborted) throw Error('Open settings again.');
    const active = AbortSignal.any([signal, this.lifetime.signal]);
    switch (action) {
      case 'view': return this.view();
      case 'models': return listOllama(input as string, active, this.ports.request);
      case 'voices': return this.ports.speech.voices();
      case 'preview':
        return this.profile.speak('Hi, it’s me. This is how I sound when we talk.', active, input as ProviderUpdate);
      case 'copyCodex':
        if (!this.copyCodex()) throw Error('Could not copy the Codex connection message.');
        return;
      case 'modules':
        this.ports.modules();
        return;
      case 'copyAgent': {
        if (!this.ports.canChange()) throw Error('Finish the current conversation turn or call first.');
        if (!this.profile.connected) {
          if (!await this.ports.welcome().act('copy')) throw Error('Could not copy setup. Check clipboard access.');
          return;
        }
        try {
          this.agent?.close();
          this.paired = false;
          this.agent = this.openAgent();
          if (!this.ports.copy(this.agent.instruction)) throw Error();
        } catch {
          this.agent?.close();
          this.agent = undefined;
          throw Error('Could not copy setup. Check the local folder and clipboard.');
        }
        return;
      }
      case 'save':
        if (!this.ports.canChange()) throw Error('Finish the current conversation turn or call first.');
        this.profile.save(input as ProviderUpdate);
        if (!this.profile.connected) this.ports.welcome().providersChanged();
        else {
          if (this.profile.chat !== 'agent') { this.agent?.close(); this.agent = undefined; }
          this.ports.notice(this.profile.chat === 'agent' && !this.agent
            ? 'Copy your character setup message in AI & voice to connect.' : 'AI and voice settings saved.');
        }
        return this.view();
      default: throw Error('Unknown settings action.');
    }
  }

  close(quit = false): void {
    this.lifetime.abort();
    this.agent?.close(quit && this.profile.chat === 'agent');
    this.profile.close();
  }
}
