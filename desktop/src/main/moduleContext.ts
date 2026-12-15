/**
 * Slim awareness + question routing between the desktop companion and the
 * active game/activity module.
 *
 * - `moduleContextSection` gives `core.reply` only a tiny 1–2 line awareness
 *   summary (no raw shop/warband/hand/notes dump, no split-brain strategy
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

const PRIORITY_FACT_KEYS = ['phase', 'turn', 'tier', 'gold', 'levelCost', 'hp', 'players'] as const;
const MAX_SLIM_FACTS = 8;

/** Tiny awareness-only ContextSection for casual banter (no raw rows or reference notes). */
export function moduleContextSection(state: ModuleOverlayView | null): ContextSection | null {
  if (!state || (state.status !== 'running' && state.status !== 'review')) return null;

  const bits: string[] = [`[LIVE RIGHT NOW · Active module: ${state.title}]`];
  if (state.adviserLabel) bits.push(`Adviser: ${state.adviserLabel}`);
  const summaryFacts: string[] = [];
  const seenKeys = new Set<string>();
  for (const key of PRIORITY_FACT_KEYS) {
    const val = state.facts[key]?.trim();
    if (val) {
      summaryFacts.push(`${key}=${val}`);
      seenKeys.add(key);
    }
  }
  for (const [key, raw] of Object.entries(state.facts)) {
    if (summaryFacts.length >= MAX_SLIM_FACTS) break;
    const val = raw?.trim();
    if (!seenKeys.has(key) && val) {
      summaryFacts.push(`${key}=${val}`);
      seenKeys.add(key);
    }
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
  lines.push('They are actively playing this game right now. When they ask about the game, prioritize this live game over older unrelated chat history, without contradicting the module adviser or inventing unseen board details.');

  const text = lines.join('\n');
  return {
    name: 'module',
    rank: RANK.following,
    text,
    floor: Math.min(text.length, 260),
  };
}

const STRATEGY_PATTERNS = [
  /\b(should|do|shall|can)\s+(i|we)\s+(level|upgrade|buy|sell|roll|refresh|freeze|pick|take|play|keep|hold|pivot|triple|stay|skip|push|recall|contest|gank|ban|draft|add|swap|substitute)\b/i,
  /\b(what(?:'s| is)?\s+(?:the\s+)?(?:play|move|pick|call|best\s+(?:play|move|pick|card|option)))\b/i,
  /\b(which\s+(?:one|card|minion|spell|hero|trinket|reward|quest|offer|option|item|champ(?:ion)?))\b/i,
  /\b(who\s+(?:wins|looks\s+ahead|is\s+ahead|is\s+stronger)|am\s+i\s+(?:ahead|behind|strong|weak|winning|losing)|are\s+we\s+(?:ahead|behind|winning|losing|strong|weak))\b/i,
  /\b(how(?:'s| is| do you feel about| are you feeling about| are we doing in)|what do you think (?:of|about))\s+(?:this\s+|the\s+|my\s+|our\s+)?(?:game|match|run|round|board|build|comp|shop|lobby|turn|spot|position)\b/i,
  /\b(how(?:'s| is)\s+(?:it|this|the game|my game|my run|the match|my board|my build)\s+(?:going|looking)|how\s+(?:am i|are we)\s+(?:doing|looking))\b/i,
  /\b(do we|do i)\s+(?:win|lose|have a shot|look good|look strong|survive)\b/i,
  /\b(what\s+does\s+.{1,40}\s+do|how\s+does\s+.{1,40}\s+work)\b/i,
  /\b(my\s+(?:board|warband|shop|hand|gold|tier|build|comp|health|hp)|the\s+(?:board|shop|lobby|tavern|opponent|rivals?)|rival\s+tiers?|level\s+cost|hero\s+power|tavern\s+tier|discover)\b/i,
  /\b(what(?:'s| is)\s+on\s+(?:my|the)\s+(?:board|shop)|can\s+you\s+see\s+(?:my|the)\s+(?:board|game|shop|cards))\b/i,
];

/** Whether a chat or Live Talk turn is asking a question for the active module's adviser. */
export function looksLikeModuleQuestion(message: string, state: ModuleOverlayView | null): boolean {
  if (!state || (state.status !== 'running' && state.status !== 'review')) return false;
  const text = message.trim();
  if (!text || text.length > 400) return false;
  if (STRATEGY_PATTERNS.some((pattern) => pattern.test(text))) return true;
  // Also match direct mentions of active row or fact keys (e.g. "choices", "warband", "technique", "score") paired with a question.
  if (text.includes('?') || /^(what|which|who|should|how|can|do)\b/i.test(text)) {
    const lower = text.toLowerCase();
    for (const key of [...Object.keys(state.rows), ...Object.keys(state.facts)]) {
      if (key.length >= 4 && lower.includes(key.toLowerCase())) return true;
    }
  }
  return false;
}

/** Format the active module adviser's response as a per-turn messageNote for `core.reply`. */
export function formatModuleAskNote(question: string, result: ModuleAskResult): string {
  const who = result.adviser ? ` (${result.adviser})` : '';
  if (result.status === 'answered' && result.answer?.trim()) {
    return `[Active module coach${who}] They asked about their live game: "${question.slice(0, 200)}". Your connected module adviser answered: "${result.answer.trim().slice(0, 500)}". Relay this advice naturally and concisely in your own voice. Do not contradict it or invent extra board details.`;
  }
  if (result.status === 'no-board') {
    const detail = result.reason?.trim() || 'No board is visible yet.';
    return `[Active module coach${who}] They asked about their live game ("${question.slice(0, 200)}"), but the module does not have a live board reading right now (${detail}). Tell them briefly that you can't see the board yet instead of guessing.`;
  }
  const detail = result.reason?.trim() || 'The adviser did not reply in time.';
  return `[Active module coach${who}] They asked about their live game ("${question.slice(0, 200)}"), and the question went to the connected module adviser, but it couldn't answer right now (${detail}). Let them know briefly without guessing the board play.`;
}
