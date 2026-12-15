/**
 * Activity Focus Mode controller for the desktop companion.
 *
 * When a game/activity module (such as Hearthstone Battlegrounds) is running:
 * - Auto-enters Focus Mode and pauses redundant Continuous Screen Watch.
 * - Routes chat, Live Talk, and name-addressed Listen-in questions directly to
 *   the module's connected adviser (Codex / Claude Code / BYOK) as her single
 *   brain, or falls back to a match-scoped LLM turn (no general chat history)
 *   when only the offline built-in coach is active.
 * - Keeps mid-match banter and callouts isolated from permanent general chat
 *   history so neither context rots.
 * - When a match finishes (`phase === 'end'`) or the module stops, folds a
 *   compact match summary into her long-term episodic memory and resets the
 *   match scratchpad for the next game.
 */
import {
  type ChatMessage,
  DEFAULT_EMOTION,
  type Emotion,
  isEmotion,
  type Replied,
  type Replying,
  type Sentence,
} from '../../shared/index.ts';
import type { ModuleOverlayView } from '../lib/ipc';
import type { ModuleAskResult } from './moduleContext';

export interface FocusPersona {
  readonly name: string;
  readonly personality?: string;
  readonly speakingStyle?: string;
  readonly userName?: string;
}

export interface FocusReply {
  readonly text: string;
  readonly emotion: Emotion;
}

export interface FocusSessionDeps {
  askModule: (message: string, timeoutMs?: number) => Promise<ModuleAskResult>;
  summarizeMatch: (timeoutMs?: number) => Promise<string>;
  setLastMatchSummary: (summary: string) => void;
  fallbackChat: (messages: readonly ChatMessage[], signal?: AbortSignal) => Promise<string | null>;
  persona: () => FocusPersona | null;
  saveEpisode: (summary: string, startedAt: Date, endedAt: Date) => Promise<void>;
  onEnterFocus?: () => void;
  onExitFocus?: () => void;
  log?: (text: string) => void;
  now?: () => number;
}

const EMOTION_ALIASES: Readonly<Record<string, Emotion>> = {
  thinking: 'curious',
  thoughtful: 'curious',
  focused: 'curious',
  amused: 'playful',
  teasing: 'playful',
  warm: 'happy',
  cheerful: 'happy',
  hyped: 'excited',
  pumped: 'excited',
  shocked: 'surprised',
  amazed: 'surprised',
  worried: 'concerned',
  nervous: 'concerned',
  cautious: 'concerned',
  annoyed: 'angry',
  frustrated: 'angry',
  calm: 'relaxed',
  chill: 'relaxed',
};

/** Parse an optional leading `[emotion]` tag from a Focus Mode reply. */
export function parseEmotionPrefix(raw: string): FocusReply {
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  const match = /^\[([a-zA-Z_-]{2,20})\]\s*([\s\S]*)$/.exec(trimmed);
  if (!match) return { text: trimmed, emotion: DEFAULT_EMOTION };
  const tag = match[1]!.toLowerCase();
  const rest = match[2]!.trim();
  const emotion = isEmotion(tag) ? tag : EMOTION_ALIASES[tag];
  if (!emotion || !rest) return { text: trimmed, emotion: DEFAULT_EMOTION };
  return { text: rest, emotion };
}

/** Deterministic fallback summary when an adviser is offline, slow, or the run stopped mid-session. */
export function buildDeterministicMatchSummary(
  state: ModuleOverlayView | null,
  callouts: readonly string[],
): string {
  const title = state?.title?.trim() || 'Activity';
  const facts = state?.facts ?? {};
  const bits: string[] = [];
  const used = new Set<string>(['phase']);
  if (facts.turn) { bits.push(`Turn ${facts.turn}`); used.add('turn'); }
  if (facts.tier) { bits.push(`Tavern Tier ${facts.tier}`); used.add('tier'); }
  if (facts.hp) { bits.push(`${facts.hp} HP`); used.add('hp'); }
  if (facts.players) { bits.push(`${facts.players} players left`); used.add('players'); }
  for (const [key, val] of Object.entries(facts)) {
    if (bits.length >= 6 || used.has(key) || !val?.trim()) continue;
    bits.push(`${key} ${val.trim()}`);
    used.add(key);
  }
  const parts = [`Session: ${title}${bits.length ? ` (${bits.join(', ')})` : ''}.`];
  const warband = state?.rows?.warband?.filter(Boolean).slice(0, 7) ?? [];
  if (warband.length) {
    parts.push(`Final warband: ${warband.join(', ')}.`);
  } else if (state?.rows) {
    const firstRow = Object.entries(state.rows).find(([, items]) => items.some(Boolean));
    if (firstRow) {
      const [rowName, items] = firstRow;
      const visible = items.filter(Boolean).slice(0, 7);
      if (visible.length) parts.push(`Final ${rowName}: ${visible.join(', ')}.`);
    }
  }
  const lastCallouts = callouts.slice(-2).map((line) => line.trim()).filter(Boolean);
  if (lastCallouts.length) parts.push(`Key moments: ${lastCallouts.join(' ')}`);
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 520);
}

/** Split a short reply into spoken sentences for Live Talk's CallRunner queue. */
export function splitFocusSentences(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const matches = clean.match(/[^.!?]+(?:[.!?]+|$)/g);
  return (matches ?? [clean]).map((part) => part.trim()).filter(Boolean);
}

/** Build a match-scoped chat prompt (zero general chat history) for offline/no-Codex fallback. */
export function buildFocusFallbackMessages(input: {
  persona: FocusPersona | null;
  state: ModuleOverlayView | null;
  callouts: readonly string[];
  turns: readonly { who: 'you' | 'her'; text: string }[];
  lastMatchSummary: string;
  message: string;
}): ChatMessage[] {
  const p = input.persona;
  const name = p?.name?.trim() || 'Companion';
  const lines: string[] = [
    `You are ${name}${p?.userName ? `, talking to ${p.userName}` : ''}, currently in Activity Focus Mode watching ${input.state?.title || 'a live activity'}.`,
  ];
  if (p?.personality?.trim()) lines.push(`Personality: ${p.personality.trim().slice(0, 400)}`);
  if (p?.speakingStyle?.trim()) lines.push(`Speaking style: ${p.speakingStyle.trim().slice(0, 300)}`);
  lines.push(
    'Focus only on this live activity and session context below. Stay in character, keep replies concise (1-3 short sentences for speech), and never invent unseen details or stats.',
    'Optionally start your reply with one emotion tag such as [happy], [excited], [curious], [playful], [surprised], or [concerned].',
  );
  if (input.state) {
    const factText = Object.entries(input.state.facts)
      .filter(([, v]) => v?.trim())
      .map(([k, v]) => `${k}=${v.trim()}`)
      .join(', ');
    if (factText) lines.push(`Current facts: ${factText}`);
    for (const [rowName, items] of Object.entries(input.state.rows)) {
      if (items.length) lines.push(`${rowName}: ${items.join(', ')}`);
    }
    if (input.state.notes.length) {
      lines.push(`Activity notes:\n- ${input.state.notes.slice(0, 10).join('\n- ')}`);
    }
    if (input.state.caption.trim()) {
      lines.push(`Latest callout: ${input.state.caption.trim().slice(0, 280)}`);
    }
  }
  if (input.callouts.length) {
    lines.push(`Recent callouts:\n- ${input.callouts.slice(-5).join('\n- ')}`);
  }
  if (input.lastMatchSummary) {
    lines.push(`Previous session summary: ${input.lastMatchSummary}`);
  }
  const messages: ChatMessage[] = [{ role: 'system', content: lines.join('\n') }];
  for (const turn of input.turns.slice(-10)) {
    messages.push({ role: turn.who === 'you' ? 'user' : 'assistant', content: turn.text });
  }
  messages.push({ role: 'user', content: input.message });
  return messages;
}

const MAX_CALLOUTS = 8;
const MAX_TURNS = 12;

export class FocusSession {
  private current: ModuleOverlayView | null = null;
  private matchActive = false;
  private matchStartedAt = 0;
  private latestMatchState: ModuleOverlayView | null = null;
  private recentCallouts: string[] = [];
  private matchTurns: { who: 'you' | 'her'; text: string }[] = [];
  private lastMatchSummary = '';
  private finalizing = false;

  constructor(private readonly deps: FocusSessionDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  get active(): boolean {
    return Boolean(this.current && (this.current.status === 'running' || this.current.status === 'review'));
  }

  get state(): ModuleOverlayView | null {
    return this.active ? this.current : null;
  }

  get externalAdviser(): boolean {
    return Boolean(this.state?.hasExternalAdviser);
  }

  get offline(): boolean {
    return this.state?.offline === true;
  }

  get summary(): string {
    return this.lastMatchSummary;
  }

  /** Update Focus Mode state whenever the embedded module host emits a new view. */
  onModuleState(next: ModuleOverlayView | null): void {
    const wasActive = this.active;
    const nowActive = Boolean(next && (next.status === 'running' || next.status === 'review'));
    const previousState = this.latestMatchState ?? this.current;
    this.current = nowActive ? next : null;

    if (!wasActive && nowActive) {
      this.deps.log?.(`focus: entered (${next!.title})`);
      this.deps.onEnterFocus?.();
    }

    if (wasActive && !nowActive) {
      this.deps.log?.('focus: exited');
      if (this.matchActive) {
        void this.finalizeMatch(false, previousState);
      }
      this.resetMatchScratchpad();
      this.lastMatchSummary = '';
      this.deps.setLastMatchSummary('');
      this.deps.onExitFocus?.();
      return;
    }

    if (!nowActive || !next) return;

    const phase = next.facts.phase?.trim().toLowerCase() ?? '';
    const hasBoardFacts = Object.keys(next.facts).length > 0;
    if (phase === 'end') {
      if (this.matchActive) {
        void this.finalizeMatch(true, this.latestMatchState ?? next);
      }
      return;
    }
    if (hasBoardFacts) {
      if (!this.matchActive) {
        this.matchActive = true;
        this.matchStartedAt = this.now();
      }
      this.latestMatchState = next;
    }
  }

  /** Record a proactive spoken module callout into the match scratchpad. */
  recordCallout(rawCaption: string): FocusReply {
    const parsed = parseEmotionPrefix(rawCaption);
    if (parsed.text) {
      if (this.recentCallouts.at(-1) !== parsed.text) {
        this.recentCallouts = [...this.recentCallouts, parsed.text].slice(-MAX_CALLOUTS);
      }
      this.matchTurns = [...this.matchTurns, { who: 'her' as const, text: parsed.text }].slice(-MAX_TURNS);
    }
    return parsed;
  }

  /** Answer a user chat or voice turn inside Focus Mode (zero general chat DB writes). */
  async reply(message: string, signal?: AbortSignal): Promise<FocusReply | null> {
    const clean = message.trim();
    if (!this.active || !clean) return null;
    const priorTurns = [...this.matchTurns];
    this.matchTurns = [...this.matchTurns, { who: 'you' as const, text: clean }].slice(-MAX_TURNS);

    if (this.externalAdviser) {
      const res = await this.deps.askModule(clean);
      if (signal?.aborted) return null;
      if (res.status === 'answered' && res.answer?.trim()) {
        const parsed = parseEmotionPrefix(res.answer);
        this.matchTurns = [...this.matchTurns, { who: 'her' as const, text: parsed.text }].slice(-MAX_TURNS);
        return parsed;
      }
      const fallback = res.reason?.trim() || "The game adviser didn't reply in time — try asking again.";
      return { text: fallback, emotion: 'concerned' };
    }

    if (this.offline) {
      // Offline / Stay-on-this-PC activity run: never contact remote cloud chat providers.
      const offline = await this.deps.askModule(clean, 8_000);
      if (signal?.aborted) return null;
      if (offline.status === 'answered' && offline.answer?.trim()) {
        const parsed = parseEmotionPrefix(offline.answer);
        this.matchTurns = [...this.matchTurns, { who: 'her' as const, text: parsed.text }].slice(-MAX_TURNS);
        return parsed;
      }
      return {
        text: offline.reason?.trim() || "Offline mode is active — no local answer is available right now.",
        emotion: 'concerned',
      };
    }

    // No external adviser connected: match-scoped Focus Mode LLM turn (zero general chat history).
    const messages = buildFocusFallbackMessages({
      persona: this.deps.persona(),
      state: this.state,
      callouts: this.recentCallouts,
      turns: priorTurns,
      lastMatchSummary: this.lastMatchSummary,
      message: clean,
    });
    try {
      const answer = await this.deps.fallbackChat(messages, signal);
      if (signal?.aborted) return null;
      if (answer?.trim()) {
        const parsed = parseEmotionPrefix(answer);
        this.matchTurns = [...this.matchTurns, { who: 'her' as const, text: parsed.text }].slice(-MAX_TURNS);
        return parsed;
      }
    } catch {
      // Fall through to offline built-in coach answer if available.
    }
    if (signal?.aborted) return null;
    const offline = await this.deps.askModule(clean, 8_000);
    if (offline.status === 'answered' && offline.answer?.trim()) {
      const parsed = parseEmotionPrefix(offline.answer);
      this.matchTurns = [...this.matchTurns, { who: 'her' as const, text: parsed.text }].slice(-MAX_TURNS);
      return parsed;
    }
    return { text: offline.reason?.trim() || "I couldn't answer that just now.", emotion: 'concerned' };
  }

  /** Wrap a Focus Mode reply as a `Replying` stream for Live Talk's `CallRunner`. */
  asLiveTalkReply(message: string, signal?: AbortSignal): (Replying & { readonly offline?: boolean }) | null {
    if (!this.active) return null;
    const offlineTurn = this.offline;
    let interrupted = false;
    let settled = false;
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const sentences: Sentence[] = [];
    let fullText = '';
    let emotion: Emotion = DEFAULT_EMOTION;

    const work = this.reply(message, combined).then((result) => {
      settled = true;
      if (!result || combined.aborted) {
        interrupted = true;
        return;
      }
      fullText = result.text;
      emotion = result.emotion;
      const parts = splitFocusSentences(result.text);
      parts.forEach((part, index) => {
        sentences.push({
          index,
          text: part,
          emotion,
          expression: null,
          tone: emotion,
          direction: '',
        });
      });
    });

    const done: Promise<Replied> = work.then(() => ({
      text: fullText,
      emotion,
      usage: null,
      message: null,
      answer: null,
      interrupted,
      sentences,
    }));

    return {
      offline: offlineTurn,
      async *[Symbol.asyncIterator]() {
        await work;
        for (const sentence of sentences) {
          if (combined.aborted) {
            interrupted = true;
            return;
          }
          yield sentence;
        }
      },
      done,
      async keep() {
        if (!settled) {
          controller.abort();
          interrupted = true;
        }
        return null;
      },
    };
  }

  private resetMatchScratchpad(): void {
    this.matchActive = false;
    this.matchStartedAt = 0;
    this.latestMatchState = null;
    this.recentCallouts = [];
    this.matchTurns = [];
  }

  private async finalizeMatch(askAdviser: boolean, snapshotState: ModuleOverlayView | null): Promise<void> {
    if (this.finalizing) return;
    this.finalizing = true;
    const startedAt = new Date(this.matchStartedAt || this.now());
    const endedAt = new Date(this.now());
    const callouts = [...this.recentCallouts];
    const title = snapshotState?.title?.trim() || 'Activity';
    // Reset match scratchpad right away so Game 2 starts fresh even while summarizing.
    this.resetMatchScratchpad();
    try {
      let summary = '';
      if (askAdviser && snapshotState?.hasExternalAdviser) {
        summary = await this.deps.summarizeMatch(12_000).catch(() => '');
      }
      if (!summary) {
        summary = buildDeterministicMatchSummary(snapshotState, callouts);
      }
      if (!summary) return;
      if (snapshotState?.offline) {
        this.lastMatchSummary = summary;
        this.deps.log?.('focus: offline session summary kept locally');
        return;
      }
      if (askAdviser) {
        this.lastMatchSummary = summary;
        this.deps.setLastMatchSummary(summary);
      }
      const label = `[${title} session] `;
      await this.deps.saveEpisode(`${label}${summary}`.slice(0, 600), startedAt, endedAt);
      this.deps.log?.('focus: match summary saved to memory');
    } catch (failure) {
      this.deps.log?.(`focus: failed to save match summary (${failure instanceof Error ? failure.message : String(failure)})`);
    } finally {
      this.finalizing = false;
    }
  }
}
