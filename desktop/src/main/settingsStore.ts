/**
 * Desktop settings persistence (with hot-mtime reload for hand-edited AI config)
 * and bounded main-process file logging.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';

import { type Appearance, readAppearance } from '../lib/appearance';
import type { Point } from '../lib/geometry';
import { type AiSettings, DEFAULT_AI, readAiSettings } from './mind/providers';

export interface Settings {
  position?: Point;
  appearance: Appearance;
  /** Her voice on (false: words only). */
  voice: boolean;
  /** Windows only. Reading replies is a separate opt-in from following the window. */
  skydive?: { enabled: boolean; speak: boolean };
  /** Meeting notes when listen-in stops. */
  notes: boolean;
  /** Where each of her model calls runs (mind/providers.ts). */
  ai: AiSettings;
  /** Unified app mode: 'heysimp' (cloud account) or 'local' (on-device stack). */
  mode?: 'heysimp' | 'local';
  /** Preferred local LLM backend and hardware tier. */
  localLlm?: {
    backend: 'ollama' | 'llama_server' | 'compatible' | 'agent';
    tier: 'no_gpu' | 'weak_gpu' | 'moderate_gpu' | 'strong_gpu';
    model: string;
    ollamaUrl: string;
    gameFriendlySleep: boolean;
  };
}

const MAX_LOG_BYTES = 1024 * 1024;

function readLocalLlmSettings(raw: Partial<NonNullable<Settings['localLlm']>>): NonNullable<Settings['localLlm']> {
  const backend = raw.backend === 'ollama' || raw.backend === 'llama_server' || raw.backend === 'compatible' || raw.backend === 'agent'
    ? raw.backend : 'llama_server';
  const tier = raw.tier === 'no_gpu' || raw.tier === 'weak_gpu' || raw.tier === 'moderate_gpu' || raw.tier === 'strong_gpu'
    ? raw.tier : 'moderate_gpu';
  return {
    backend,
    tier,
    model: typeof raw.model === 'string' ? raw.model.slice(0, 160) : '',
    ollamaUrl: typeof raw.ollamaUrl === 'string' && raw.ollamaUrl.trim() ? raw.ollamaUrl.trim().slice(0, 512) : 'http://127.0.0.1:11434',
    gameFriendlySleep: raw.gameFriendlySleep !== false,
  };
}

export function createMainLogger(userDataDir: () => string): (...parts: unknown[]) => void {
  let queue: Promise<void> = Promise.resolve();
  let folderReady = false;
  return (...parts: unknown[]) => {
    const text = parts.map((p) => (p instanceof Error ? `${p.message}\n${p.stack ?? ''}` : String(p))).join(' ');
    const line = `${new Date().toISOString()} ${text}\n`;
    queue = queue.then(async () => {
      try {
        const folder = path.join(userDataDir(), 'logs');
        if (!folderReady) {
          await mkdir(folder, { recursive: true });
          folderReady = true;
        }
        const file = path.join(folder, 'main.log');
        try {
          if ((await stat(file)).size > MAX_LOG_BYTES) await rename(file, `${file}.old`);
        } catch {
          // No log yet.
        }
        await appendFile(file, line);
      } catch {
        // Not logged this time.
      }
    });
  };
}

export class SettingsStore {
  data: Settings = { appearance: readAppearance(), voice: true, notes: true, ai: { ...DEFAULT_AI } };
  private seenAt = 0;

  constructor(private readonly userDataDir: () => string) {}

  file(): string {
    return path.join(this.userDataDir(), 'settings.json');
  }

  load(): Settings {
    this.data = this.readFile();
    return this.data;
  }

  private readFile(): Settings {
    try {
      const raw = JSON.parse(readFileSync(this.file(), 'utf8')) as Partial<Settings>;
      return {
        appearance: readAppearance(raw.appearance),
        voice: raw.voice !== false,
        ...(raw.skydive?.enabled === true ? { skydive: { enabled: true, speak: raw.skydive.speak === true } } : {}),
        notes: raw.notes !== false,
        // 0.3.2 kept the tool that watched last as "eyes".
        ai: readAiSettings(raw.ai ?? ((raw as { eyes?: unknown }).eyes ? { vision: (raw as { eyes?: unknown }).eyes } : undefined)),
        ...(raw.position && Number.isFinite(raw.position.x) && Number.isFinite(raw.position.y)
          ? { position: { x: raw.position.x, y: raw.position.y } }
          : {}),
        ...(raw.mode === 'heysimp' || raw.mode === 'local' ? { mode: raw.mode } : {}),
        ...(raw.localLlm && typeof raw.localLlm === 'object' ? { localLlm: readLocalLlmSettings(raw.localLlm) } : {}),
      };
    } catch {
      return { appearance: readAppearance(), voice: true, notes: true, ai: { ...DEFAULT_AI } };
    }
  }

  private lastStatAt = 0;

  save(): void {
    try {
      mkdirSync(this.userDataDir(), { recursive: true });
      writeFileSync(this.file(), JSON.stringify(this.data));
      this.seenAt = statSync(this.file()).mtimeMs;
      this.lastStatAt = Date.now();
    } catch {
      // Not kept this time.
    }
  }

  /**
   * The AI settings, read again when the settings file changed (their own
   * command is set there by hand: "ai": { "custom": "ollama run llava {image}" }).
   */
  ai(): AiSettings {
    const now = Date.now();
    if (now - this.lastStatAt < 5_000) return this.data.ai;
    this.lastStatAt = now;
    try {
      const changedAt = statSync(this.file()).mtimeMs;
      if (changedAt !== this.seenAt) {
        this.seenAt = changedAt;
        this.data.ai = this.readFile().ai;
      }
    } catch {
      // No file yet: what's in memory.
    }
    return this.data.ai;
  }
}
