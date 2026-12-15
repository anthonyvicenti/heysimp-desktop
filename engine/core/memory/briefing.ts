/**
 * What she is told about the person before she replies. Port of
 * v3/app/memory/briefing.py. Put between her personality and the house rules
 * (characters/persona.ts). Everything in it came from the person: what they
 * entered in the app and what she noted from earlier conversations.
 */
import type { Episode, Memory, Profile } from '../types.ts';
import {
  clockOf,
  clockText,
  dayNumber,
  howFar,
  howLongAgo,
  localTime,
  longDay,
  parseDay,
  shortDay,
  weekdayShort,
  monthShort,
} from '../time.ts';

/** Bounds what remembering can add to one reply (about 600 tokens). */
export const MAX_MEMORY_CHARS_IN_BRIEFING = 2400;
/** How many of the latest conversations she is told about, and the most they may add. */
export const EPISODES_IN_BRIEFING = 3;
/** Older conversations found for what they just said, beyond the latest ones. */
export const RELATED_EPISODES = 2;
/**
 * The start of a summary of a call she listened in on (the desktop's
 * listen-in), rather than a conversation with her. Never carried on by a
 * conversation that follows (memory/read.ts).
 */
export const LISTENED_CALL_LABEL = 'Listened in on their call: ';
export const MAX_EPISODE_CHARS_IN_BRIEFING = 1200;

/** The day a memory was noted, on the person's calendar: "3 Dec", or "3 Dec 2025". */
function dayLearned(memory: Memory, now: Date, timezone: string): string {
  return shortDay(clockOf(memory.createdAt, timezone), clockOf(now, timezone).year);
}

/** The day a memory is about, with the weekday and the distance: "Sat 12 Dec, in 5 days". */
export function dayItIsAbout(day: string, today: { year: number; month: number; day: number }): string {
  const parsed = parseDay(day);
  if (!parsed) return day;
  const named = `${weekdayShort(parsed)} ${parsed.day} ${monthShort(parsed)}${parsed.year === today.year ? '' : ` ${parsed.year}`}`;
  return `${named}, ${howFar(dayNumber(parsed), dayNumber(today))}`;
}

/** One line for each memory, in order, for as many as fit in `budget` characters. */
export function memoryLines(memories: readonly Memory[], now: Date, timezone: string, budget: number): string[] {
  const lines: string[] = [];
  const today = clockOf(now, timezone);
  for (const memory of memories) {
    let line = `- ${dayLearned(memory, now, timezone)}: ${memory.content}`;
    if (memory.eventDate) line += ` [${dayItIsAbout(memory.eventDate, today)}]`;
    budget -= line.length;
    if (budget < 0) break;
    lines.push(line);
  }
  return lines;
}

/** One conversation as she is told of it: the day, how long ago, what it was. */
export function episodeLine(episode: Episode, now: Date, timezone: string): string {
  const ended = clockOf(episode.endedAt, timezone);
  const clock = clockOf(now, timezone);
  const day = `${weekdayShort(ended)} ${ended.day} ${monthShort(ended)}${ended.year === clock.year ? '' : ` ${ended.year}`}`;
  return `- ${day} (${howLongAgo(episode.endedAt, now, timezone)}): ${episode.summary}`;
}

export interface BriefingOptions {
  now: Date;
  /** When they last talked, if ever. */
  lastSpoke?: Date | null;
  /** The latest conversations, newest first. */
  episodes?: readonly Episode[];
  /** Older ones that share words with what they just said. */
  related?: readonly Episode[];
  /** The most the memory lines may add (the context plan may give less than the usual). */
  memoryChars?: number;
  /** The most the latest conversations may add; 0 leaves them out. */
  episodeChars?: number;
  /** False leaves out the older conversations found for what they just said. */
  relatedShown?: boolean;
}

/** The briefing, a paragraph at a time: '' for one with nothing to say. */
export interface BriefingParts {
  /** Who they are, what time it is for them, when they last talked. Always there. */
  about: string;
  memories: string;
  related: string;
  latest: string;
  /** What the lines themselves took of their budgets, for giving them less (the context plan). */
  sizes: {
    /** The memory lines, as counted against `memoryChars`. */
    memoryLines: number;
    /** The latest conversations' lines, as counted against `episodeChars`. */
    latestLines: number;
    /** The first of them, which is told whatever its length. */
    latestFirst: number;
  };
}

function formatMemories(lines: readonly string[], memories: readonly Memory[]): string {
  if (!lines.length) return '';
  const dated = memories.slice(0, lines.length).some((memory) => memory.eventDate);
  return (
    'What you remember about them from earlier conversations, each with the day you ' +
    `learned it:\n${lines.join('\n')}\n` +
    'Use this the way a friend would: bring something up when it fits, and never ' +
    'recite it or mention that you keep notes. The days are for working out what is ' +
    'recent, what is over and how long ago something was.' +
    (dated
      ? ' A day in brackets is the day that memory is about. When one is close, it is ' +
        'natural to ask how it went or how they feel about it.'
      : '')
  );
}

/** What she remembers about them, as she is told it: for as many memories as fit in `budget` characters. */
export function memoriesPart(memories: readonly Memory[], now: Date, timezone: string, budget: number): string {
  return formatMemories(memoryLines(memories, now, timezone, budget), memories);
}

/** The paragraphs about the person, each by itself (the context plan gives each its share). */
export function briefingParts(
  profile: Pick<Profile, 'displayName' | 'about' | 'timezone'>,
  memories: readonly Memory[],
  options: BriefingOptions,
): BriefingParts {
  const { now } = options;
  const local = localTime(now, profile.timezone);
  // A zone that cannot be read is no zone: the day is then UTC's.
  const timezone = local ? profile.timezone : '';

  const about: string[] = [];
  if (profile.displayName) about.push(`The person you are talking to is called ${profile.displayName}.`);
  if (profile.about) about.push(`What they told you about themselves: ${profile.about}`);
  if (local) about.push(`For them it is ${longDay(local)}, ${clockText(local)}.`);
  else about.push(`Today is ${longDay(clockOf(now, ''))}.`);
  if (options.lastSpoke) about.push(`You last talked ${howLongAgo(options.lastSpoke, now, timezone)}.`);

  const talks: string[] = [];
  let budget = options.episodeChars ?? MAX_EPISODE_CHARS_IN_BRIEFING;
  const latest = budget > 0 ? (options.episodes ?? []).slice(0, EPISODES_IN_BRIEFING) : [];
  for (const episode of latest) {
    const line = episodeLine(episode, now, timezone);
    budget -= line.length;
    // The latest one is always told, whatever its length.
    if (budget < 0 && talks.length) break;
    talks.push(line);
  }
  const latestIds = new Set(talks.length ? latest.slice(0, talks.length).map((e) => e.id) : []);
  const related =
    options.relatedShown === false ? [] : (options.related ?? []).filter((e) => !latestIds.has(e.id)).slice(0, RELATED_EPISODES);

  const memoryBudget = options.memoryChars ?? MAX_MEMORY_CHARS_IN_BRIEFING;
  const keptMemories = memoryLines(memories, now, timezone, memoryBudget);
  return {
    sizes: {
      memoryLines: keptMemories.reduce((sum, line) => sum + line.length, 0),
      latestLines: talks.reduce((sum, line) => sum + line.length, 0),
      latestFirst: talks[0]?.length ?? 0,
    },
    about: about.join(' '),
    memories: formatMemories(keptMemories, memories),
    related: related.length
      ? `Earlier conversations that may bear on what they just said:\n${related.map((e) => episodeLine(e, now, timezone)).join('\n')}\n` +
        'Use them only if they help; do not recite them.'
      : '',
    latest: talks.length
      ? `Your latest conversations with them, newest first:\n${talks.join('\n')}\n` +
        'When they come back after a while, pick up where things were left: ask about ' +
        'what was open or about to happen, the way a friend would. Once is enough. Then ' +
        'follow their lead.'
      : '',
  };
}

/** The parts as she is told them, in their order. */
export function joinBriefing(parts: BriefingParts): string {
  return [parts.about, parts.memories, parts.related, parts.latest].filter(Boolean).join('\n\n');
}

/** The paragraphs about the person, or '' when there is nothing to say. */
export function briefing(
  profile: Pick<Profile, 'displayName' | 'about' | 'timezone'>,
  memories: readonly Memory[],
  options: BriefingOptions,
): string {
  return joinBriefing(briefingParts(profile, memories, options));
}
