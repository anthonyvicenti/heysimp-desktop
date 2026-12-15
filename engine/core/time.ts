/**
 * Days and times as she is told them, on the person's own clock. Ports of the
 * date helpers in v3/app/memory/briefing.py and v3/app/chat/scene.py.
 *
 * Plain `Intl.DateTimeFormat`, so it runs on a phone, a web page and Node
 * alike. A time zone that cannot be read is treated as unknown: times are then
 * said only roughly, since a clock time would be the wrong clock's.
 */

export interface LocalTime {
  year: number;
  /** 1 to 12. */
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 0 is Sunday. */
  weekday: number;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December',
];
const DAY_MS = 86_400_000;
const MAX_FORMATTERS = 16;
const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatter(timezone: string): Intl.DateTimeFormat | null {
  if (formatters.has(timezone)) return formatters.get(timezone)!;
  let made: Intl.DateTimeFormat | null;
  try {
    made = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
  } catch {
    made = null;
  }
  if (formatters.size >= MAX_FORMATTERS) formatters.clear();
  formatters.set(timezone, made);
  return made;
}

/** `moment` on the clock of `timezone`, or null when the zone is blank or unknown. */
export function localTime(moment: Date, timezone: string): LocalTime | null {
  if (!timezone) return null;
  const format = formatter(timezone);
  if (!format) return null;
  const parts: Record<string, number> = {};
  for (const part of format.formatToParts(moment)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  const hour = parts.hour === 24 ? 0 : parts.hour!;
  const weekday = new Date(Date.UTC(parts.year!, parts.month! - 1, parts.day!)).getUTCDay();
  return { year: parts.year!, month: parts.month!, day: parts.day!, hour, minute: parts.minute!, weekday };
}

/** `moment` in UTC, for when their clock is not known. */
export function utcTime(moment: Date): LocalTime {
  return {
    year: moment.getUTCFullYear(),
    month: moment.getUTCMonth() + 1,
    day: moment.getUTCDate(),
    hour: moment.getUTCHours(),
    minute: moment.getUTCMinutes(),
    weekday: moment.getUTCDay(),
  };
}

/** On their clock if known, else UTC. */
export function clockOf(moment: Date, timezone: string): LocalTime {
  return localTime(moment, timezone) ?? utcTime(moment);
}

/** A day as a number, for counting days between two. */
export function dayNumber(time: Pick<LocalTime, 'year' | 'month' | 'day'>): number {
  return Math.floor(Date.UTC(time.year, time.month - 1, time.day) / DAY_MS);
}

/** "YYYY-MM-DD" of a local time. */
export function isoDay(time: Pick<LocalTime, 'year' | 'month' | 'day'>): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(time.year).padStart(4, '0')}-${pad(time.month)}-${pad(time.day)}`;
}

/** A "YYYY-MM-DD" day as its parts, or null when it is not one. */
export function parseDay(text: string): { year: number; month: number; day: number; weekday: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day, weekday: date.getUTCDay() };
}

/** Python's round(): halves go to the even number, as v3's sums did. */
export function pyRound(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** "3:05 PM". */
export function clockText(time: LocalTime): string {
  const hour12 = time.hour % 12 === 0 ? 12 : time.hour % 12;
  return `${hour12}:${String(time.minute).padStart(2, '0')} ${time.hour < 12 ? 'AM' : 'PM'}`;
}

export const weekdayName = (time: { weekday: number }): string => WEEKDAYS[time.weekday]!;
export const weekdayShort = (time: { weekday: number }): string => WEEKDAYS[time.weekday]!.slice(0, 3);
export const monthName = (time: { month: number }): string => MONTHS[time.month - 1]!;
export const monthShort = (time: { month: number }): string => MONTHS[time.month - 1]!.slice(0, 3);

/** "Monday 7 December 2026". */
export function longDay(time: LocalTime): string {
  return `${weekdayName(time)} ${time.day} ${monthName(time)} ${time.year}`;
}

/** "3 Dec", or "3 Dec 2025" when not this year. */
export function shortDay(time: { year: number; month: number; day: number }, thisYear: number): string {
  const day = `${time.day} ${monthShort(time)}`;
  return time.year === thisYear ? day : `${day} ${time.year}`;
}

/** How long ago `then` was, roughly: "earlier today", "last night", "3 days ago". */
export function howLongAgo(then: Date, now: Date, timezone = ''): string {
  const seconds = Math.max(0, (now.getTime() - then.getTime()) / 1000);
  if (seconds < 90 * 60) return 'a little while ago';
  if (seconds < 20 * 3600) {
    const sameDay = dayNumber(clockOf(then, timezone)) === dayNumber(clockOf(now, timezone));
    return sameDay ? 'earlier today' : 'last night';
  }
  const days = Math.max(1, pyRound(seconds / 86400));
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${pyRound(days / 7)} weeks ago`;
  return `${pyRound(days / 30)} months ago`;
}

/** How far off a day is from today: "in 5 days", "yesterday", "3 weeks ago". */
export function howFar(dayNum: number, todayNum: number): string {
  const days = dayNum - todayNum;
  if (days === 0) return 'today';
  if (Math.abs(days) === 1) return days > 0 ? 'tomorrow' : 'yesterday';
  const span = Math.abs(days);
  let amount: string;
  if (span < 14) amount = `${span} days`;
  else if (span < 60) amount = `${pyRound(span / 7)} weeks`;
  else if (span < 700) amount = `${pyRound(span / 30)} months`;
  else amount = `${pyRound(span / 365)} years`;
  return days > 0 ? `in ${amount}` : `${amount} ago`;
}
