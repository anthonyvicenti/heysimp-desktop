import {
  WorkerClient, type WorkerClientOptions, type ChatRequest, type ChatStream, type SpeechRequest, type Clip,
} from '../../../engine/core/worker/client.ts';
import { createHybridRuntime, type AiRuntime } from '../../../engine/core/hybrid.ts';
import { WorkerError } from '../../../engine/core/worker/errors.ts';
import type { ProviderProfile } from './providerProfile';
import type { Message } from './customProvider';

interface Routes {
  profile: ProviderProfile;
  agent(messages: Message[], signal?: AbortSignal): Promise<string>;
  notice(text: string): void;
}

// Routes chat and voice through the shared hybrid Local <-> Cloud runtime
// (`engine/core/hybrid.ts`) while keeping account memory, PC routing, and
// cloud assets on HeySimp.
export class ProviderWorker extends WorkerClient {
  private readonly runtime: AiRuntime;

  constructor(options: WorkerClientOptions, private readonly routes: Routes) {
    super(options);
    const cloudChat = (req: ChatRequest, signal?: AbortSignal) => super.chat(req, signal);
    const cloudSpeech = (req: SpeechRequest, signal?: AbortSignal) => super.speech(req, signal);
    const cloudEmbed = (texts: string[], signal?: AbortSignal) => super.embed(texts, signal);
    this.runtime = createHybridRuntime({
      mode: { kind: 'cloud', userId: '', email: '', getToken: options.getToken },
      cloud: { chat: cloudChat, speech: cloudSpeech, embed: cloudEmbed },
      local: {
        handlesChat: (req) => {
          if (req.feature !== 'chat' && req.feature !== 'call') return false;
          this.routes.profile.assertActive();
          return this.routes.profile.chat !== 'heysimp';
        },
        chat: async (req, signal) => {
          const { profile, agent, notice } = this.routes;
          signal?.throwIfAborted();
          const usingAgent = profile.chat === 'agent';
          try {
            const answer = usingAgent
              ? await agent(req.messages, signal)
              : await profile.complete(req.messages, signal);
            signal?.throwIfAborted();
            return {
              usage: null,
              async *[Symbol.asyncIterator]() {
                signal?.throwIfAborted();
                yield answer;
              },
            };
          } catch (error) {
            signal?.throwIfAborted();
            notice(usingAgent ? 'Reconnect your character agent in AI & voice.' : 'Check the chat provider in AI & voice.');
            const detail = error instanceof Error && error.message ? error.message : 'custom chat unavailable';
            throw new WorkerError('upstream', detail);
          }
        },
        handlesSpeech: () => {
          this.routes.profile.assertActive();
          return this.routes.profile.voice !== 'heysimp';
        },
        speech: async (req, signal) => {
          const { profile, notice } = this.routes;
          try {
            const bytes = Buffer.from(await profile.speak(req.text, signal), 'base64');
            if (!bytes.length) throw Error();
            return { audio: bytes, mime: bytes.toString('ascii', 0, 4) === 'RIFF' ? 'audio/wav' : 'audio/mpeg' };
          } catch {
            signal?.throwIfAborted();
            notice('Check your voice provider in AI & voice.');
            throw new WorkerError('upstream', 'custom voice unavailable');
          }
        },
      },
    });
  }

  override chat(request: ChatRequest, signal?: AbortSignal): Promise<ChatStream> {
    return this.runtime.chat(request, signal);
  }

  override speech(request: SpeechRequest, signal?: AbortSignal): Promise<Clip> {
    return this.runtime.speech(request, signal);
  }
}
