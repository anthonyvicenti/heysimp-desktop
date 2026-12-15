/**
 * Where each of her model calls runs (core_plan.md, "Where each model call
 * runs"). A call names its task, not a model:
 *
 * - vision: a picture of their screen described (watching, 👀)
 * - attention: should she say something now (needs an answer in a second or so)
 * - notes: a call's notes and her short memory of it (long; nothing waits)
 *
 * Each task is set to auto, one of their own tools (localTools.ts), or the
 * server. Auto tries their own tools first (the one that worked last, then
 * Codex, Claude Code, their custom command), then the server; attention's
 * default is the server, because a local tool takes 5 to 7 s and about 14k
 * tokens a check, against about $0.0003 and a second there.
 *
 * Watching never falls back to the server for pictures unless they chose the
 * server for vision: a picture every half minute is theirs to pay for.
 *
 * A tool that fails (not signed in, out of its limit) rests for a while, and
 * the next in line is tried.
 */
import {
  ATTENTION_SYSTEM,
  attentionPrompt,
  type Attention,
  type AttentionAsk,
  BRIEF_SYSTEM,
  briefPrompt,
  cutBrief,
  LOOK_SYSTEM,
  lookQuestion,
  type MindLine,
  NOTES_SYSTEM,
  notesPrompt,
  readAttention,
} from '../../../shared/prompts.ts';
import { type Local, type LocalTool, localToolAsync, TOOL_NAMES } from './localTools';

export type Task = 'vision' | 'attention' | 'notes';
export type Choice = 'auto' | LocalTool | 'server';
/** Whether the server may be asked, as of the moment it is called. */
export type ServerOk = () => boolean;

/** Captured before reading the timeline. A new sign-in or watch ends this request. */
export interface AttentionOwner {
  account: ServerOk;
  signal: AbortSignal;
}

export const TASKS: readonly Task[] = ['vision', 'attention', 'notes'];
export const CHOICES: readonly Choice[] = ['auto', 'custom', 'server'];

export interface AiSettings {
  vision: Choice;
  attention: Choice;
  notes: Choice;
  /** Their own command, run for "custom": the prompt on stdin, `{image}` for a picture's file. */
  custom: string;
}

export const DEFAULT_AI: AiSettings = { vision: 'auto', attention: 'server', notes: 'auto', custom: '' };

/** Settings as stored, made whole and safe. */
export function readAiSettings(stored: unknown): AiSettings {
  const from = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const choice = (task: Task): Choice => (CHOICES as readonly unknown[]).includes(from[task]) ? (from[task] as Choice) : DEFAULT_AI[task];
  return {
    vision: choice('vision'),
    attention: choice('attention'),
    notes: choice('notes'),
    custom: typeof from.custom === 'string' ? from.custom.slice(0, 500) : '',
  };
}

/** What the server does for each task (the shared WorkerClient has these). */
export interface Server {
  listenJudge(request: AttentionAsk & { lines: MindLine[] }, signal?: AbortSignal): Promise<{ say: string; about: string; mood?: string }>;
  listenNotes(request: { lines: MindLine[]; earlier?: string; name?: string }): Promise<string>;
  listenBrief(request: { notes: string; name?: string }): Promise<string>;
  look(request: { image: string; question?: string }, signal?: AbortSignal): Promise<string>;
}

export interface ProvidersDeps {
  settings: () => AiSettings;
  server: () => Server | null;
  /** Synchronous finder override (used by tests). */
  find?: (tool: LocalTool, custom: string) => Local | null;
  /** Asynchronous finder override; defaults to non-blocking `localToolAsync`. */
  findAsync?: (tool: LocalTool, custom: string) => Promise<Local | null>;
  /** Called when background tool discovery finds a change (e.g. refresh tray). */
  onFound?: () => void;
  log?: (text: string) => void;
  now?: () => number;
}

/** A tool that failed is not tried again for this long. */
export const REST_MS = 10 * 60_000;
/** A tool not found is looked for again after this long. */
export const FIND_AGAIN_MS = 60_000;
const SERVER = 'HeySimp';

type Runner = { name: string; local: Local | null };

export class Providers {
  /** Their tools as found, with when (a missing one is looked for again after FIND_AGAIN_MS). */
  private found = new Map<string, { local: Local | null; at: number }>();
  /** In-flight non-blocking discovery probes, keyed by `tool:custom`. */
  private probing = new Map<string, Promise<Local | null>>();
  private resting = new Map<string, number>();
  /** The local tool that last worked, tried first on auto. */
  private lastWorked: LocalTool | null = null;

  constructor(private readonly deps: ProvidersDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private probeAsync(tool: LocalTool, custom: string): Promise<Local | null> {
    const key = `${tool}:${custom}`;
    const existing = this.probing.get(key);
    if (existing) return existing;
    const prev = this.found.get(key)?.local ?? null;
    const findAsync = this.deps.findAsync ?? localToolAsync;
    const job = findAsync(tool, custom)
      .catch(() => null)
      .then((local) => {
        this.probing.delete(key);
        this.found.set(key, { local, at: this.now() });
        if (Boolean(local) !== Boolean(prev)) this.deps.onFound?.();
        return local;
      });
    this.probing.set(key, job);
    return job;
  }

  private local(tool: LocalTool): Local | null {
    const custom = this.deps.settings().custom;
    if (tool === 'custom' && !custom.trim()) return null;
    const key = `${tool}:${custom}`;
    const known = this.found.get(key);
    const now = this.now();
    if (known && (known.local || now - known.at < FIND_AGAIN_MS)) return known.local;
    if (this.deps.find) {
      const local = this.deps.find(tool, custom);
      this.found.set(key, { local, at: now });
      return local;
    }
    // Production path: never block the main thread with spawnSync; probe asynchronously.
    void this.probeAsync(tool, custom);
    return known?.local ?? null;
  }

  /** Pre-populates local tool discovery in the background without blocking startup or tray refreshes. */
  warm(): Promise<void> {
    if (this.deps.find) return Promise.resolve();
    const custom = this.deps.settings().custom;
    if (!custom.trim()) return Promise.resolve();
    return this.probeAsync('custom', custom).then(() => undefined);
  }

  /** Awaits discovery for the tools a task (or an explicit choice override) may use. */
  async resolve(task: Task, override?: Choice | null): Promise<void> {
    if (this.deps.find) return;
    const choice = override && override !== 'auto' ? override : this.deps.settings()[task];
    if (choice === 'server') return;
    const custom = this.deps.settings().custom;
    if (!custom.trim()) return;
    const now = this.now();
    if ((this.resting.get('custom') ?? 0) > now) return;
    const key = `custom:${custom}`;
    const known = this.found.get(key);
    if (!known || (!known.local && now - known.at >= FIND_AGAIN_MS)) {
      await this.probeAsync('custom', custom);
    }
  }

  /** The runners to try for a task, in order. */
  private line(task: Task, serverOk: boolean, serverAvailable = true): Runner[] {
    const choice = this.deps.settings()[task];
    // For a real request, resolve the Worker only when its turn comes, after checking ownership.
    const server: Runner[] = serverAvailable ? [{ name: SERVER, local: null }] : [];
    if (choice === 'server') return server;
    const tools: LocalTool[] = ['custom'];
    const now = this.now();
    const locals = tools
      .filter((t) => (this.resting.get(t) ?? 0) <= now)
      .map((t) => this.local(t))
      .filter((l): l is Local => l !== null)
      .map((local) => ({ name: local.name, local }));
    return [...locals, ...(serverOk ? server : [])];
  }

  /** Where a task would run now ("ollama", "HeySimp"), or '' when nowhere. */
  where(task: Task, serverOk = true): string {
    return this.line(task, serverOk, this.deps.server() !== null)[0]?.name ?? '';
  }

  /** Which of their own tools are on this computer. */
  available(): LocalTool[] {
    return this.local('custom') !== null ? ['custom'] : [];
  }

  /** Runs a task down its line until one answers; throws the last reason when none does. */
  private async run<T>(
    task: Task,
    serverOk: boolean,
    onLocal: (l: Local) => Promise<T>,
    onServer: (s: Server) => Promise<T>,
    /**
     * Asked just before the server would be: false, and it is not. The server
     * answers as whoever is signed in at that moment, and their own tools
     * ahead of it in the line can take minutes, so the answer of a moment
     * ago is not good enough.
     */
    account: ServerOk,
    signal?: AbortSignal,
  ): Promise<{ value: T; by: string }> {
    const checkCancelled = () => {
      if (signal?.aborted) throw new Error('cancelled');
      // A finished call may still be summarised locally, even after signing out.
      if (task !== 'notes' && !account()) throw new Error("this can't run anywhere just now");
    };
    checkCancelled();
    await this.resolve(task);
    checkCancelled();
    const line = this.line(task, serverOk);
    if (!line.length) throw new Error(task === 'vision' ? 'no local vision command is set up on this computer' : "this can't run anywhere just now");
    let last: unknown = null;
    for (const runner of line) {
      checkCancelled();
      try {
        if (runner.local) {
          const value = await onLocal(runner.local);
          checkCancelled();
          this.lastWorked = runner.local.tool;
          this.deps.log?.(`ai: ${task} on ${runner.name}`);
          return { value, by: runner.name };
        }
        // Checked and taken in one breath: the server handed over is the account's the check was for.
        const server = account() ? this.deps.server() : null;
        if (!server) continue;
        const value = await onServer(server);
        checkCancelled();
        this.deps.log?.(`ai: ${task} on ${SERVER}`);
        return { value, by: SERVER };
      } catch (failure) {
        checkCancelled();
        last = failure;
        if (runner.local) {
          this.resting.set(runner.local.tool, this.now() + REST_MS);
          this.deps.log?.(`ai: ${task} on ${runner.name} failed (${failure instanceof Error ? failure.message : String(failure)}); resting it`);
        }
      }
    }
    if (last === null) throw new Error("this can't run anywhere just now");
    throw last instanceof Error ? last : new Error(String(last));
  }

  /** Should she say something now. */
  async attention(ask: AttentionAsk, owner: AttentionOwner): Promise<Attention & { by: string }> {
    const { value, by } = await this.run(
      'attention',
      true,
      async (l) => readAttention(await l.run(`${ATTENTION_SYSTEM}\n\n${attentionPrompt(ask)}\n\nAnswer in exactly the format above.`, { signal: owner.signal })),
      async (s) => {
        const judged = await s.listenJudge({ ...ask, asks: ask.asks ?? [] }, owner.signal);
        // "funny" is what the server called a comment before.
        const said = judged.say === 'funny' ? 'comment' : judged.say;
        const say: Attention['say'] = said === 'answer' || said === 'nudge' || said === 'comment' ? said : 'none';
        return { say, about: say === 'none' ? '' : judged.about, mood: (judged.mood ?? '') as Attention['mood'] };
      },
      owner.account,
      owner.signal,
    );
    return { ...value, by };
  }

  /**
   * Notes on (part of) a call, folding in the notes so far. `account` says,
   * at the moment the server would be asked, whether it may be: a call is
   * sent there only as the account it was a call of. Otherwise it is written
   * by their own tools on this computer, or not at all.
   */
  async notes(ask: { lines: MindLine[]; name?: string; earlier?: string }, account: ServerOk = () => true): Promise<string> {
    const { value } = await this.run(
      'notes',
      true,
      (l) => l.run(`${NOTES_SYSTEM}\n\n${notesPrompt(ask)}`, { long: true }),
      (s) => s.listenNotes(ask),
      account,
    );
    return value;
  }

  /** Her short memory of a call, from its notes. `account` as for `notes`. */
  async brief(ask: { notes: string; name?: string }, account: ServerOk = () => true): Promise<string> {
    const { value } = await this.run(
      'notes',
      true,
      async (l) => cutBrief(await l.run(`${BRIEF_SYSTEM}\n\n${briefPrompt(ask)}`)),
      (s) => s.listenBrief(ask),
      account,
    );
    return value;
  }

  /**
   * A picture of their screen described, with their question or what they
   * asked her to watch for. `serverOk`: may it go to the server when none of
   * their tools can (a one-off look: yes; watching: only when chosen).
   */
  async look(
    jpeg: Buffer,
    ask: { question?: string; watching?: string; earlier?: string[] },
    serverOk: boolean,
    signal?: AbortSignal,
    account: ServerOk = () => true,
  ): Promise<{ text: string; by: string }> {
    const question = lookQuestion(ask);
    const { value, by } = await this.run(
      'vision',
      serverOk || this.deps.settings().vision === 'server',
      (l) => l.run(`${LOOK_SYSTEM}\n\n${question}`, { jpeg, ...(signal ? { signal } : {}) }),
      (s) => s.look({ image: jpeg.toString('base64'), question: question.slice(0, 1000) }, signal),
      account,
      signal,
    );
    return { text: value, by };
  }

  /** The words for a choice, for the tray. */
  static label(choice: Choice, custom = ''): string {
    if (choice === 'auto') return 'Automatic (your own AI first)';
    if (choice === 'server') return 'HeySimp (counts toward your daily limit)';
    if (choice === 'custom') return custom ? `Your command: ${custom.slice(0, 40)}` : 'Your own command (not set)';
    return TOOL_NAMES[choice];
  }
}
