/**
 * Slim awareness + question routing between the desktop companion and the
 * active game/activity module.
 *
 * - `moduleContextSection` gives `core.reply` only a tiny 1–2 line awareness
 *   summary (no raw row/notes dump, no split-brain strategy
 *   contradictions, minimal tokens).
 * - `looksLikeModuleQuestion` + `formatModuleAskNote` route live strategy or
 *   module questions from chat / Live Talk directly to the active module's
 *   connected adviser (Codex, Claude Code, Antigravity, BYOK, or built-in
 *   coach), then let the companion relay that answer in her own voice.
 */
import { type ContextSection, RANK } from '../../shared/context.ts';
import type { ModuleOverlayView } from '../lib/ipc';

export interface ModuleAskResult {
  status: 'answered' | 'no-board' | 'unavailable';
  answer?: string;
  reason?: string;
  adviser?: string;
}

const MAX_SLIM_FACTS = 8;

/** Tiny awareness-only ContextSection for casual banter (no raw rows or reference notes). */
export function moduleContextSection(state: ModuleOverlayView | null): ContextSection | null {
  if (!state || (state.status !== 'running' && state.status !== 'review')) return null;

  const bits: string[] = [`[LIVE RIGHT NOW · Active module: ${state.title}]`];
  if (state.adviserLabel) bits.push(`Adviser: ${state.adviserLabel}`);
  const summaryFacts: string[] = [];
  const orderedKeys = [...new Set([...(state.factOrder ?? []), ...Object.keys(state.facts)])];
  for (const key of orderedKeys) {
    if (summaryFacts.length >= MAX_SLIM_FACTS) break;
    const val = state.facts[key]?.trim();
    if (val) summaryFacts.push(`${key}=${val}`);
  }
  if (summaryFacts.length > 0) bits.push(summaryFacts.join(', '));
  else if (state.notice?.trim()) bits.push(state.notice.trim());

  const rowCounts = Object.entries(state.rows)
    .filter(([, items]) => items.length > 0)
    .map(([name, items]) => `${name}: ${items.length}`);
  if (rowCounts.length > 0) bits.push(rowCounts.join(', '));

  const lines = [bits.join(' · ')];
  if (state.caption.trim()) {
    lines.push(`Latest adviser callout: "${state.caption.trim().slice(0, 220)}"`);
  }
  lines.push('They are currently in this live activity. When they ask about it, prioritize this live activity over older unrelated chat history, without contradicting the module adviser or inventing unseen details.');

  const text = lines.join('\n');
  return {
    name: 'module',
    rank: RANK.following,
    text,
    floor: Math.min(text.length, 260),
  };
}

const STRATEGY_PATTERNS = [
  /\b(should|do|shall|can)\s+(i|we)\s+(pick|take|choose|keep|hold|stay|skip|stop|continue|wait|start|finish|switch|change|add|remove|swap|try|upgrade|adjust|retry|focus)\b/i,
  /\b(what(?:'s| is)?\s+(?:the\s+)?(?:best\s+)?(?:next\s+step|move|play|option|choice|pick|call|approach|plan))\b/i,
  /\b(which\s+(?:one|option|item|choice|pick|step|path|approach|version))\b/i,
  /\b(who\s+(?:looks\s+ahead|is\s+ahead)|am\s+i\s+(?:ahead|behind|on\s+track)|are\s+we\s+(?:ahead|behind|on\s+track))\b/i,
  /\b(how(?:'s| is| do you feel about| are you feeling about| are we doing (?:in|on|with))|what do you think (?:of|about))\s+(?:this\s+|the\s+|my\s+|our\s+)?(?:session|run|round|activity|progress|setup|attempt|project|work|game|match)\b/i,
  /\b(how(?:'s| is)\s+(?:it|this|this session|my progress|my run|the activity|the session|the game|my game|the match)\s+(?:going|looking)|how\s+(?:am i|are we)\s+(?:doing|looking))\b/i,
  /\b(what\s+does\s+.{1,40}\s+do|how\s+does\s+.{1,40}\s+work)\b/i,
  /\b(what(?:'s| is)\s+on\s+(?:my|the)\s+screen|can\s+you\s+see\s+(?:my|the)\s+(?:screen|app|window|activity|progress))\b/i,
];

const COMMON_STOPWORDS = new Set([
  'active', 'activity', 'best', 'card', 'check', 'clock', 'cost', 'count', 'current',
  'data', 'done', 'enemy', 'finish', 'from', 'game', 'gold', 'good', 'hand', 'high',
  'info', 'item', 'last', 'left', 'line', 'list', 'live', 'match', 'minute', 'minutes',
  'mode', 'more', 'name', 'next', 'note', 'number', 'open', 'part', 'phase', 'play',
  'player', 'players', 'rate', 'reading', 'round', 'second', 'seconds', 'session',
  'shop', 'side', 'stage', 'start', 'state', 'status', 'step', 'target', 'text',
  'that', 'this', 'time', 'together', 'total', 'turn', 'type', 'user', 'value',
  'with', 'work', 'your',
]);

function extractTerms(raw: string): string[] {
  return raw
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4 && !COMMON_STOPWORDS.has(token));
}

/** Whether a chat or Live Talk turn is asking a question for the active module's adviser. */
export function looksLikeModuleQuestion(message: string, state: ModuleOverlayView | null): boolean {
  if (!state || (state.status !== 'running' && state.status !== 'review')) return false;
  const text = message.trim();
  if (!text || text.length > 400) return false;
  if (STRATEGY_PATTERNS.some((pattern) => pattern.test(text))) return true;
  // Also match whole-word mentions of domain-specific row/fact names, labels, or title words paired with a question.
  if (text.includes('?') || /^(what|which|who|should|how|can|do)\b/i.test(text)) {
    const messageWords = new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
    const vocab = new Set<string>();
    for (const source of [
      ...Object.keys(state.rows),
      ...Object.keys(state.facts),
      ...Object.values(state.factLabels ?? {}),
      state.title,
    ]) {
      for (const term of extractTerms(source)) vocab.add(term);
    }
    for (const term of vocab) {
      if (messageWords.has(term)) return true;
    }
  }
  return false;
}

/** Format the active module adviser's response as a per-turn messageNote for `core.reply`. */
export function formatModuleAskNote(question: string, result: ModuleAskResult): string {
  const who = result.adviser ? ` (${result.adviser})` : '';
  if (result.status === 'answered' && result.answer?.trim()) {
    return `[Active module coach${who}] They asked about their live activity: "${question.slice(0, 200)}". Your connected module adviser answered: "${result.answer.trim().slice(0, 500)}". Relay this advice naturally and concisely in your own voice. Do not contradict it or invent unseen details.`;
  }
  if (result.status === 'no-board') {
    const detail = result.reason?.trim() || 'No live reading is available yet.';
    return `[Active module coach${who}] They asked about their live activity ("${question.slice(0, 200)}"), but the module does not have a live reading right now (${detail}). Tell them briefly that you don't have a live reading yet instead of guessing.`;
  }
  const detail = result.reason?.trim() || 'The adviser did not reply in time.';
  return `[Active module coach${who}] They asked about their live activity ("${question.slice(0, 200)}"), and the question went to the connected module adviser, but it couldn't answer right now (${detail}). Let them know briefly without guessing.`;
}
