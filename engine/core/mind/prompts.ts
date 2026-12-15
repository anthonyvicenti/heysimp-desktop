/**
 * The words behind her mind (core_plan.md): what each kind of model call is
 * told, and how its answer is read. One copy, used by the server (worker
 * routes/listen.ts and look.ts) and by the apps when a task runs on the
 * person's own AI (desktop mind/providers.ts), so both ask the same thing.
 *
 * Plain TypeScript with no imports: the Worker, the desktop and the phone all
 * bundle it.
 */

/** Her faces a decision may set. */
export const MOODS = ['neutral', 'happy', 'excited', 'relaxed', 'curious', 'playful', 'surprised', 'concerned', 'sad', 'angry'] as const;
export type Mood = (typeof MOODS)[number];

/**
 * A line of what she perceives, oldest first:
 * - you: the user, from their microphone
 * - them: someone else on their call (`speaker` when the voices were told apart)
 * - her: her own words to the user
 * - screen: what one of her looks at their screen showed
 */
export interface MindLine {
  who: 'you' | 'them' | 'her' | 'screen';
  text: string;
  /** Seconds before now. */
  ago: number;
  speaker?: string;
}

// --- attention: should she say something now ------------------------------------------------

export const ATTENTION_SYSTEM = `You decide, for a companion character, whether she should say something to the user right now. She may be quietly listening in on their voice call (friends on Discord, or a meeting) and she may be watching their screen, both because they asked. The others on a call cannot hear her; only the user can.

The lines come from automatic speech recognition, so expect misheard words (her name too: it is often heard as something that only sounds like it). "You" is the user, from their microphone; the user talks both to the people on the call and to her, through the same microphone. Lines marked "(to the user)" are her own words to the user. "Them" is everyone else on the call; when the voices were told apart, lines say who instead: a name ("Jake") or "Voice 1", "Voice 2" (automatic, can be wrong). "Screen" lines are what her looks at their screen showed. Each line says how many seconds ago it was. Name who asked when you know it.

Answer with exactly one line:

ANSWER: <what the user said to her, under 20 words>
ONLY when the user's own last line was unmistakably directed to her and she has not answered it yet: they used her name (or a close mishearing of it), or they are directly replying to her own line from seconds ago with nobody else speaking in between. NEVER choose ANSWER when they are talking to people on the call, talking out loud to themselves, reacting to a game/video, or asking a general question without her name — even if nobody else on the call has spoken lately.

NUDGE: <who asked what, under 20 words>
when someone else on the call (never the user themselves) asked the user something, said their name, or asked them to do something, in the last minute or so, and the user has not answered or reacted since. Only when it is clearly aimed at the user. The user talking to her is never a NUDGE.

COMMENT: <what to say, under 25 words>
when something just said or seen is genuinely funny, absurd or a great moment, the kind a friend along for it would react to; or, when they asked her to watch something and tell them what she thinks (listed below), when something new is worth a word: a reaction, a tip, a heads-up. Never filler, never a repeat, never a running commentary. Unprompted, this should be rare: ordinary banter, polite laughs and in-jokes you do not get are NONE.

NONE
for everything else, and whenever you are unsure. Default strongly to NONE while listening in. Also NONE if she already said the same thing (listed below).

Then, on a second line, the mood of the last minute (of the call, or of what is on screen), for her face:
MOOD: <one of: ${MOODS.join(', ')}>`;

export interface AttentionAsk {
  lines: MindLine[];
  /** The person's own name, to recognise when they are spoken to. */
  name?: string;
  character?: string;
  /** What she already said about it lately. */
  recent?: string[];
  /** What they asked her to keep an eye on ("watch me play League and tell me what you think"). */
  asks?: string[];
}

export function linesText(lines: readonly MindLine[], withAgo: boolean, character = ''): string {
  const who = (l: MindLine) =>
    l.who === 'you' ? 'You' : l.who === 'her' ? `${character || 'Her'} (to the user)` : l.who === 'screen' ? 'Screen' : l.speaker || 'Them';
  return lines.map((l) => `${withAgo ? `[${l.ago}s ago] ` : ''}${who(l)}: ${l.text}`).join('\n');
}

export function attentionPrompt(ask: AttentionAsk): string {
  const parts: string[] = [];
  if (ask.name) parts.push(`The user's name: ${ask.name}`);
  if (ask.character) parts.push(`The character's name: ${ask.character}`);
  if (ask.asks?.length) parts.push(`They asked her to:\n${ask.asks.map((a) => `- ${a}`).join('\n')}`);
  if (ask.recent?.length) parts.push(`She already said, lately:\n${ask.recent.map((r) => `- ${r}`).join('\n')}`);
  parts.push(`What she perceived, oldest first:\n${linesText(ask.lines, true, ask.character)}`);
  return parts.join('\n\n');
}

export interface Attention {
  say: 'answer' | 'nudge' | 'comment' | 'none';
  about: string;
  mood: Mood | '';
}

/** ANSWER / NUDGE / COMMENT with something said (FUNNY, the old word, counts as COMMENT), else none; and the mood. */
export function readAttention(content: string): Attention {
  const lines = content
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const moodLine = lines.find((l) => /^\W*mood\s*:/i.test(l)) ?? '';
  const word = /^\W*mood\s*:\s*([a-z]+)/i.exec(moodLine)?.[1]?.toLowerCase() ?? '';
  const mood = (MOODS as readonly string[]).includes(word) ? (word as Mood) : '';
  const found = /^\W*(answer|nudge|comment|funny)\s*:\s*(.+)$/i.exec(lines[0] ?? '');
  if (!found) return { say: 'none', about: '', mood };
  const about = found[2]!.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!about) return { say: 'none', about: '', mood };
  const label = found[1]!.toLowerCase();
  return { say: label === 'funny' ? 'comment' : (label as Attention['say']), about, mood };
}

// --- notes on a call, and her memory of it ------------------------------------------------------

export const NOTES_SYSTEM = `You write meeting notes from a voice call transcript made by automatic speech recognition (expect misheard words; fix obvious ones from context). "You" is the user, from their microphone. "Them" is everyone else on the call; several people share that label, so name people only when the transcript names them.

Other people may be labelled by voice instead: a name ("Jake") or "Voice 1", "Voice 2" for voices told apart automatically, with "Them" for lines too short to tell. Names come from voice recognition and can be wrong: when the words clearly show a mistake, trust the words. In the notes, use names where you have them and describe numbered voices by what they said rather than by number when that reads better.

Write concise Markdown with these sections, leaving out any that would be empty:
## Summary (two to four sentences)
## Decisions
## Action items (as "- [ ] who: what", with "You" for the user)
## Worth remembering (facts, numbers, dates, names, links)

Write only what the transcript supports; invent nothing. If notes on the call's earlier part are given, write notes for the whole call, folding them in. If the call was only chatting with nothing to note, write just a one-line Summary.`;

export function notesPrompt(ask: { lines: MindLine[]; name?: string; earlier?: string }): string {
  const parts: string[] = [];
  if (ask.name) parts.push(`The user's name: ${ask.name}`);
  if (ask.earlier) parts.push(`Notes on the call's earlier part:\n${ask.earlier}`);
  parts.push(`Transcript${ask.earlier ? ' of the rest of the call' : ''}:\n${linesText(ask.lines, false)}`);
  return parts.join('\n\n');
}

/** Longest brief: the episode it becomes holds 600 characters, with a short label in front. */
export const MAX_BRIEF_CHARS = 560;

export const BRIEF_SYSTEM = `From notes on a voice call the user was on (friends on Discord, or a meeting), write one short memory of it for their companion character, who listened in. Plain text, no Markdown, at most 450 characters. Say who they were with (names only if the notes have them), what it was about, anything decided, and anything coming up with its day or date. Refer to the user as "they". Invent nothing.`;

export function briefPrompt(ask: { notes: string; name?: string }): string {
  return `${ask.name ? `The user's name: ${ask.name}\n\n` : ''}Notes on the call:\n${ask.notes}`;
}

/** A brief as kept: one paragraph, no longer than MAX_BRIEF_CHARS. */
export function cutBrief(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_BRIEF_CHARS ? `${flat.slice(0, MAX_BRIEF_CHARS - 1).replace(/\s+\S*$/, '')}…` : flat;
}

// --- a look at their screen ---------------------------------------------------------------------

export const LOOK_SYSTEM = `You describe a screenshot of the user's computer screen for their companion character, who will answer them in her own words. She cannot see it; your description is all she gets.

Say plainly what is on the screen: which app or site, what they seem to be doing, and the details that matter for their question (quote error messages, key text, numbers and names exactly). If they asked a question, answer it from the screen as far as it can be answered. The animated character standing at the edge of the screen is her own overlay: leave her out. Keep it under 150 words. Do not repeat passwords, keys, card numbers or similar secrets that happen to be visible; say only that one is there.`;

/** What a look is asked: their question, or what they asked her to watch for, with what she saw last. */
export function lookQuestion(input: { question?: string; watching?: string; earlier?: string[] }): string {
  if (input.watching) {
    const earlier = input.earlier?.length ? `\nWhat her earlier looks showed, oldest first:\n${input.earlier.map((e) => `- ${e}`).join('\n')}` : '';
    return `They asked her to watch their screen: "${input.watching}". Describe what is on it now in under 60 words, concretely (names, numbers, what is happening)${input.earlier?.length ? ', and what changed since her earlier looks' : ''}.${earlier}`;
  }
  return input.question ? `They said: "${input.question}"` : 'They asked her to look at their screen, with no question.';
}
