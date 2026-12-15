/**
 * Unified Hybrid Local <-> Cloud boundary for HeySimp's shared core.
 *
 * Platform-free (no Node, Electron, or React Native imports). Lets Mobile and
 * Desktop run on ONE contract across local-only, cloud-synced, and mixed
 * per-capability routing (e.g. local Ollama/Codex chat or local TTS alongside
 * cloud account memory and avatars, or 100% local-only with zero cloud calls).
 */
import type { ChatRequest, ChatStream, Clip, SpeechRequest, WorkerClient } from './worker/client.ts';
import { WorkerError } from './worker/errors.ts';

/** Explicit session mode: local-only profile OR signed-in cloud account. */
export type AuthMode =
  | { kind: 'local'; profileId: string }
  | { kind: 'cloud'; userId: string; email: string; getToken: () => Promise<string | null> };

/** Local provider overrides that can replace cloud chat or speech cleanly. */
export interface LocalAiTransport {
  /** Whether chat turns should run locally instead of hitting the cloud Worker. */
  handlesChat?: (request: ChatRequest) => boolean;
  chat?: (request: ChatRequest, signal?: AbortSignal) => Promise<ChatStream>;
  /** Whether speech synthesis should run locally instead of hitting the cloud Worker. */
  handlesSpeech?: (request: SpeechRequest) => boolean;
  speech?: (request: SpeechRequest, signal?: AbortSignal) => Promise<Clip>;
}

/**
 * Capability-oriented AI runtime shared by local-only and cloud-connected modes.
 * Cloud-only capabilities (`embed`, `look`, `listen`, `route`) degrade cleanly
 * instead of failing with opaque 401 errors when running local-only.
 */
export interface AiRuntime {
  readonly mode: AuthMode['kind'];
  chat(request: ChatRequest, signal?: AbortSignal): Promise<ChatStream>;
  speech(request: SpeechRequest, signal?: AbortSignal): Promise<Clip>;
  embed(texts: string[], signal?: AbortSignal): Promise<number[][] | null>;
}

export interface HybridRuntimeOptions {
  mode: AuthMode;
  local?: LocalAiTransport;
  cloud?: Pick<WorkerClient, 'chat' | 'speech' | 'embed'>;
}

/**
 * Composes local and cloud AI transports behind one clean runtime interface.
 * When `mode.kind === 'local'`, cloud transports are strictly unreachable.
 */
export function createHybridRuntime(options: HybridRuntimeOptions): AiRuntime {
  const isLocalOnly = options.mode.kind === 'local';
  const cloud = isLocalOnly ? undefined : options.cloud;

  return {
    mode: options.mode.kind,
    async chat(request, signal) {
      if (options.local?.chat && (isLocalOnly || options.local.handlesChat?.(request))) {
        return options.local.chat(request, signal);
      }
      if (!cloud) throw new WorkerError('upstream', 'local chat provider not configured');
      return cloud.chat(request, signal);
    },
    async speech(request, signal) {
      if (options.local?.speech && (isLocalOnly || options.local.handlesSpeech?.(request))) {
        return options.local.speech(request, signal);
      }
      if (!cloud) throw new WorkerError('upstream', 'local voice provider not configured');
      return cloud.speech(request, signal);
    },
    async embed(texts, signal) {
      if (!cloud) return null;
      return cloud.embed(texts, signal);
    },
  };
}
