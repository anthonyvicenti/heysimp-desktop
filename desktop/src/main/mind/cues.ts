/**
 * Free cues: what the words alone say, read on this computer before anything
 * is asked of a model (core_plan.md, "behind free filters").
 */
import type { Mood } from '../../../shared/prompts.ts';

/** Words that sound like someone asking them something. */
export function soundsAimedAt(text: string, name: string): boolean {
  if (text.includes('?')) return true;
  const first = name.trim().split(/\s+/)[0] ?? '';
  if (first.length >= 2 && new RegExp(`\\b${first.replace(/[^A-Za-z]/g, '')}\\b`, 'i').test(text)) return true;
  return /\b(you there|can you|could you|will you|are you|did you|do you|what do you think|your turn|hello\?|anyone)\b/i.test(text);
}

/**
 * A quick reaction to one line heard, from its words alone: laughing,
 * surprise, bad news, a win, a question to them.
 */
export function reactionTo(text: string, name: string): Mood | null {
  if (/\b(ha(ha)+|ha ha|he(he)+|lol|lmao|rofl)\b/i.test(text)) return 'happy';
  if (/\b(let'?s go+|we won|gg|hell yeah|awesome|amazing|insane|that'?s sick|yes+!)/i.test(text)) return 'excited';
  if (/\b(no way|oh my god|omg|what the|holy|wow|whoa|are you (kidding|serious)|seriously\?)/i.test(text)) return 'surprised';
  if (/\b(passed away|died|funeral|in the hospital|got fired|laid off|break ?up|broke up|so sorry|that sucks)\b/i.test(text)) return 'concerned';
  if (soundsAimedAt(text, name)) return 'curious';
  return null;
}
