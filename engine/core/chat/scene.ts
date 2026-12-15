/**
 * The conversation as she is shown it: the lines, and how each reached the
 * person. Port of v3/app/chat/scene.py.
 *
 * Everything said with a character is one thread: typed lines and lines
 * spoken on calls. Read back as bare text it tells her nothing about which was
 * which, how long ago any of it was, that a call dropped while she was
 * talking, or that the person never heard the end of something. This puts
 * that back, as short notes (system messages) between the lines.
 *
 * Her own lines also carry the feeling she tagged them with, the way she wrote
 * them: that tag is what her face showed.
 */
import type { Call, Channel, Message } from '../types.ts';
import { clockText, dayNumber, howLongAgo, localTime, pyRound, shortDay, weekdayName } from '../time.ts';
import { DEFAULT_EMOTION, isEmotion } from '../voice/emotion.ts';

/** A silence this long starts a new stretch, with its own note of when it was. */
export const GAP_MS = 3 * 3600_000;
/** Lines of a call with no record (it may still be going on): a pause this long is another call. */
export const UNRECORDED_CALL_GAP_MS = 5 * 60_000;
/** Allowance between when a line is stored and a call's own times. */
export const CALL_SLACK_MS = 45_000;
/** How many of the latest calls are looked up to say how each ended. */
export const CALLS_IN_MIND = 8;
/** How much of what she never got to say she is reminded of. */
export const MAX_UNSAID_IN_NOTE = 220;
/** How many words back from where her voice stopped a note quotes. */
export const HEARD_WORDS = 7;

export type Speaker = 'user' | 'assistant' | 'system';

/** One message a model is shown. A "system" turn is a note, not something said. */
export interface Turn {
  role: Speaker;
  text: string;
}

const HEADERS: Record<Channel, string> = { call: 'A voice call', chat: 'By text' };
const NOW: Record<Channel, string> = {
  call: 'Now: a voice call, just connected. From here on you are speaking aloud.',
  chat: 'Now, by text.',
};
// How a call ended, as she is told: quietly, and while she was speaking.
const ENDINGS: Record<Call['endedBy'], [string, string]> = {
  person: ['They ended the call.', 'They ended the call while you were still speaking.'],
  dropped: [
    'Their connection was lost, and the call ended.',
    'Their connection was lost while you were speaking, and the call ended.',
  ],
  idle: [
    'The line went quiet, so you said goodbye and ended the call.',
    'The line went quiet, so you said goodbye and ended the call.',
  ],
  time_limit: [
    'The call reached its time limit, so you said goodbye.',
    'The call reached its time limit, so you said goodbye.',
  ],
  fault: [
    'The call was cut off by a fault on your side, not by them.',
    'The call was cut off by a fault on your side while you were speaking, not by them.',
  ],
};

const words = (text: string): string[] => text.split(/\s+/u).filter(Boolean);

/**
 * The recent end of `lines` within `budget` characters, oldest first. Blank
 * lines are left out. It starts with the person: some models refuse a
 * conversation that opens with their own turn.
 */
export function recentLines(lines: readonly Message[], budget: number): Message[] {
  const kept: Message[] = [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const text = lines[i]!.content.trim();
    if (!text) continue;
    budget -= text.length;
    if (budget < 0) break;
    kept.push(lines[i]!);
  }
  kept.reverse();
  while (kept.length && kept[0]!.role === 'assistant') kept.shift();
  return kept;
}

/**
 * When something was, as she is told it: "yesterday at 9:14 pm". Without
 * the person's time zone it is only said roughly: "last night", "3 days ago".
 */
export function when(moment: Date, now: Date, timezone = ''): string {
  const then = localTime(moment, timezone);
  const clock = localTime(now, timezone);
  if (!then || !clock) return howLongAgo(moment, now);
  const time = clockText(then).toLowerCase();
  const days = dayNumber(clock) - dayNumber(then);
  if (days <= 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  if (days < 7) return `on ${weekdayName(then)} at ${time}`;
  return `on ${shortDay(then, clock.year)} at ${time}`;
}

function howLong(call: Call): string {
  const minutes = (call.endedAt.getTime() - call.startedAt.getTime()) / 60_000;
  if (minutes < 1) return 'under a minute';
  if (minutes < 1.5) return 'a minute';
  return `${pyRound(minutes)} minutes`;
}

function callOf(line: Message, calls: readonly Call[]): Call | null {
  if (line.channel !== 'call') return null;
  const at = line.createdAt.getTime();
  for (const call of calls) {
    if (call.startedAt.getTime() - CALL_SLACK_MS <= at && at <= call.endedAt.getTime() + CALL_SLACK_MS) {
      return call;
    }
  }
  return null;
}

/** Lines that reached the person the same way, in one sitting. */
interface Stretch {
  kind: Channel;
  call: Call | null;
  lines: Message[];
}

function stretchesOf(lines: readonly Message[], calls: readonly Call[]): Stretch[] {
  const stretches: Stretch[] = [];
  for (const line of lines) {
    const call = callOf(line, calls);
    const last = stretches[stretches.length - 1];
    if (last && last.kind === line.channel && last.call === call) {
      const pause = line.createdAt.getTime() - last.lines[last.lines.length - 1]!.createdAt.getTime();
      const unrecorded = line.channel === 'call' && call === null;
      if (pause < (unrecorded ? UNRECORDED_CALL_GAP_MS : GAP_MS)) {
        last.lines.push(line);
        continue;
      }
    }
    stretches.push({ kind: line.channel, call, lines: [line] });
  }
  return stretches;
}

function header(stretch: Stretch, now: Date, timezone: string): string {
  const started = stretch.call ? stretch.call.startedAt : stretch.lines[0]!.createdAt;
  let note = `${HEADERS[stretch.kind] ?? 'By text'}, ${when(started, now, timezone)}`;
  if (stretch.call) note += ` (${howLong(stretch.call)})`;
  return `${note}.`;
}

/** The last few words of `text`, for pointing at where something stopped. */
function tail(text: string, count = HEARD_WORDS): string {
  const said = words(text);
  return said.slice(-count).join(' ');
}

const isSpace = (char: string | undefined): boolean => char !== undefined && /\s/u.test(char);

/** What they heard of a typed reply whose voice was stopped, to the last whole word. */
function heardPart(line: Message): string {
  const cut = Math.min(Math.max(line.heardChars ?? 0, 0), line.content.length);
  let heard = line.content.slice(0, cut);
  if (0 < cut && cut < line.content.length && !isSpace(heard[heard.length - 1]) && !isSpace(line.content[cut])) {
    // Stopped inside a word: that word was not heard.
    const match = /^([\s\S]*\S)\s+\S+$/u.exec(heard);
    heard = match ? match[1]! : '';
  }
  return heard.trim();
}

function neverSaid(unsaid: string): string {
  let text = words(unsaid).join(' ');
  if (!text) return '';
  if (text.length > MAX_UNSAID_IN_NOTE) {
    const cut = text.slice(0, MAX_UNSAID_IN_NOTE);
    const space = cut.lastIndexOf(' ');
    text = `${space === -1 ? cut : cut.slice(0, space)}…`;
  }
  return ` You had been going to say: “${text}”`;
}

/** The note after a line of a call she did not get to finish. */
export function cutOffNote(unsaid = ''): string {
  return `You were cut off there. They heard no more of it than that.${neverSaid(unsaid)}`;
}

/** The note after a typed reply whose voice was stopped before its end. */
function stoppedNote(line: Message): string {
  const heard = heardPart(line);
  if (!heard) {
    return (
      'Your voice was stopped before it had begun that message. Unless they read it ' +
      'in the chat, none of it reached them.'
    );
  }
  return (
    `Your voice was stopped partway through that message, just after “${tail(heard)}”. ` +
    'Unless they read it in the chat, the rest did not reach them.'
  );
}

/** Her lines in a row, as she would have written them: one tag naming the feeling, then the words. */
function tagged(lines: readonly Message[]): string {
  const felt = lines.map((line) => line.emotion).filter(isEmotion);
  const text = lines.map((line) => line.content.trim()).join('\n');
  if (!felt.length) return text;
  // A few words said first carry the feeling, and what follows often comes untagged.
  const tag = felt.find((emotion) => emotion !== DEFAULT_EMOTION) ?? felt[0];
  return `[${tag}] ${text}`;
}

function said(lines: readonly Message[]): Turn {
  if (lines[0]!.role === 'assistant') return { role: 'assistant', text: tagged(lines) };
  return { role: 'user', text: lines.map((line) => line.content.trim()).join('\n') };
}

/** The lines of one stretch, with a note after each one that was cut short. */
function stretchTurns(stretch: Stretch): Turn[] {
  const turns: Turn[] = [];
  let run: Message[] = [];
  const ending = stretch.call ? ENDINGS[stretch.call.endedBy] : undefined;
  const endedMidSentence = stretch.call !== null && stretch.call.midSentence;
  let toldEnding = false;

  const flush = () => {
    if (run.length) {
      turns.push(said(run));
      run = [];
    }
  };

  stretch.lines.forEach((line, index) => {
    if (run.length && run[0]!.role !== line.role) flush();
    run.push(line);
    if (!(line.role === 'assistant' && line.cutShort)) return;
    flush();
    const last = index === stretch.lines.length - 1;
    if (stretch.kind !== 'call') {
      turns.push({ role: 'system', text: stoppedNote(line) });
    } else if (last && ending && endedMidSentence) {
      // What cut it off was the call ending: say so once.
      turns.push({
        role: 'system',
        text: `${ending[1]} They heard no more of that line than is here.${neverSaid(line.unsaid)}`,
      });
      toldEnding = true;
    } else {
      turns.push({ role: 'system', text: cutOffNote(line.unsaid) });
    }
  });
  flush();
  if (ending && !toldEnding) {
    let note = ending[endedMidSentence ? 1 : 0];
    if (endedMidSentence && stretch.call?.endedBy === 'dropped') {
      // A lost connection is noticed late: the line was said to the end, into
      // a call that may already have gone.
      note += ' They may not have heard the last thing you said.';
    }
    turns.push({ role: 'system', text: note });
  }
  return turns;
}

/** Notes that follow one another become one message. */
function merged(turns: readonly Turn[]): Turn[] {
  const out: Turn[] = [];
  for (const turn of turns) {
    const last = out[out.length - 1];
    if (last && last.role === 'system' && turn.role === 'system') {
      out[out.length - 1] = { role: 'system', text: `${last.text}\n${turn.text}` };
    } else {
      out.push(turn);
    }
  }
  return out;
}

export interface ToldOptions {
  now: Date;
  timezone?: string;
  /** How what comes next is reaching the person: the message being answered, or a call. */
  then?: Channel;
  /** When the call under way connected: once it has lines of its own, no note. */
  joined?: Date;
}

/**
 * `lines` as a model is shown them: what was said, and the notes between.
 * `lines` are oldest first (see `recentLines`), and `calls` the latest calls
 * with this character.
 */
export function told(lines: readonly Message[], calls: readonly Call[], options: ToldOptions): Turn[] {
  const { now, timezone = '', then, joined } = options;
  const stretches = stretchesOf(lines, calls);
  const turns: Turn[] = [];
  for (const stretch of stretches) {
    turns.push({ role: 'system', text: header(stretch, now, timezone) });
    turns.push(...stretchTurns(stretch));
  }
  const lastLine = lines[lines.length - 1];
  const onThisCall =
    then === 'call' &&
    joined !== undefined &&
    lastLine !== undefined &&
    lastLine.channel === 'call' &&
    lastLine.createdAt.getTime() >= joined.getTime();
  if (then !== undefined && stretches.length && !onThisCall) {
    const last = stretches[stretches.length - 1]!;
    const changed = last.kind !== then || then === 'call' || last.kind === 'call';
    const lastAt = last.lines[last.lines.length - 1]!.createdAt.getTime();
    if (changed || now.getTime() - lastAt >= GAP_MS) turns.push({ role: 'system', text: NOW[then] });
  }
  return merged(turns);
}

/** `turns`, then the message being answered, which is always kept whole. */
export function withMessage(turns: readonly Turn[], message: string): Turn[] {
  const last = turns[turns.length - 1];
  if (last && last.role === 'user') {
    // Two messages sent close together: one turn, as a model expects.
    return [...turns.slice(0, -1), { role: 'user', text: `${last.text}\n${message}` }];
  }
  return [...turns, { role: 'user', text: message }];
}
