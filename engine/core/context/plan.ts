/**
 * One budget for everything a model is shown (the context plan).
 *
 * Whatever goes into a prompt is a section: who she is, what she remembers,
 * the conversation, what is going on at their computer, a call she is
 * listening in on. Each says how much it wants, the least of it worth having,
 * and how to tell it in less (the conversation keeps its newest lines, the
 * memories the ones that matter most). `allot` shares one budget among them.
 * When everything fits, everything goes in. When it does not, the least
 * important give way first: one with a floor is told in less, down to it
 * (and kept whole when it is no more than its floor already), and one with
 * none is all or nothing, so it is left out. Only if that is not enough are
 * the rest left out whole, again the least important first.
 *
 * This bounds what one request carries, never what is kept. The store keeps
 * everything, and what no longer fits word for word is there in summary:
 * episodes for conversations, memories for what matters about them, notes for
 * a call. A new source of context is one more section here, with its place in
 * `RANK`, not a new cap of its own somewhere else.
 */

/**
 * How soon a section gives way: 0 never does, and the higher goes first.
 * Between two of the same rank, the one declared later goes first.
 */
export const RANK = {
  /** Who she is, the house rules, the message being answered, a note about that message. */
  always: 0,
  /** The recent conversation, word for word. */
  conversation: 1,
  /** What she is following right now because they asked: a call, their screen. */
  following: 2,
  /** What she remembers about them. */
  memories: 3,
  /** The picture of their computer: who is connected, what was asked of it. */
  computer: 4,
  /** Summaries of earlier conversations. */
  earlier: 5,
} as const;

/** What a section asks of the budget. */
export interface Wanted {
  name: string;
  rank: number;
  /** Characters at full length. */
  wants: number;
  /**
   * The least of it worth showing: it is told in no less than this while
   * there is any other way. Left out, the section is all or nothing, and
   * goes whole when its turn to give way comes.
   */
  floor?: number;
}

export interface Share {
  name: string;
  /** What it may use: all it wanted, less, or 0 when it is left out. */
  chars: number;
  wants: number;
}

export interface Allotment {
  shares: Share[];
  /** Characters still over once everything that may give way has: what never gives way is too much by itself. */
  over: number;
}

/** Shares `budget` characters among `sections`, in the order they were given. */
export function allot(sections: readonly Wanted[], budget: number): Allotment {
  const shares: Share[] = sections.map((s) => ({ name: s.name, chars: Math.max(0, s.wants), wants: Math.max(0, s.wants) }));
  let over = shares.reduce((sum, s) => sum + s.chars, 0) - Math.max(0, budget);
  if (over <= 0) return { shares, over: 0 };
  // The least important first; of equals, the later.
  const order = sections
    .map((s, index) => ({ rank: s.rank, index }))
    .filter((s) => s.rank > 0)
    .sort((a, b) => b.rank - a.rank || b.index - a.index)
    .map((s) => s.index);
  // First each is told in less, down to the least worth having. One that is
  // all or nothing goes when its turn comes, before anything more important
  // is cut; one already no more than its floor is kept for now.
  for (const index of order) {
    if (over <= 0) break;
    const share = shares[index]!;
    const least = sections[index]!.floor;
    const given = least === undefined ? share.chars : Math.min(over, share.chars - Math.min(Math.max(0, least), share.chars));
    share.chars -= given;
    over -= given;
  }
  // Then, if it still does not fit, the rest go whole.
  for (const index of order) {
    if (over <= 0) break;
    const share = shares[index]!;
    over -= share.chars;
    share.chars = 0;
  }
  return { shares, over: Math.max(0, over) };
}

/** What `name` was given, or 0 if it is not in the plan. */
export function shareOf(allotment: Allotment, name: string): number {
  return allotment.shares.find((s) => s.name === name)?.chars ?? 0;
}

/** The start of `text` within `chars`, ending on a whole line where there is one, else a whole word. */
export function keepStart(text: string, chars: number): string {
  if (text.length <= chars) return text;
  if (chars <= 0) return '';
  const cut = text.slice(0, chars);
  const line = cut.lastIndexOf('\n');
  if (line > 0) return cut.slice(0, line).trimEnd();
  const space = cut.lastIndexOf(' ');
  return (space > 0 ? cut.slice(0, space) : cut).trimEnd();
}

/** The end of `text` within `chars` (the newest of it), starting on a whole line where there is one, else a whole word. */
export function keepEnd(text: string, chars: number): string {
  if (text.length <= chars) return text;
  if (chars <= 0) return '';
  const cut = text.slice(text.length - chars);
  const line = cut.indexOf('\n');
  if (line >= 0 && line < cut.length - 1) return cut.slice(line + 1).trimStart();
  const space = cut.indexOf(' ');
  return (space >= 0 && space < cut.length - 1 ? cut.slice(space + 1) : cut).trimStart();
}

/**
 * A section of her prompt that comes from outside the conversation and her
 * memory: the app's picture of their computer, a call she is listening in
 * on, their screen. The app hands these to a reply; the plan decides how much
 * of each goes in.
 */
export interface ContextSection {
  name: string;
  /** One of `RANK`. */
  rank: number;
  text: string;
  /** The least of it worth showing. Left out, it goes in whole or not at all. */
  floor?: number;
  /** It told within `chars` characters. Left out, `keepStart`. */
  shorten?: (chars: number) => string;
}

/** What a section asks for. */
export function wantedBy(section: ContextSection): Wanted {
  const wants = section.text.trim().length;
  return { name: section.name, rank: section.rank, wants, ...(section.floor === undefined ? {} : { floor: section.floor }) };
}

/** A section as it goes in, given `chars`: whole, shortened, or '' when it was left out. */
export function fitted(section: ContextSection, chars: number): string {
  const text = section.text.trim();
  if (chars <= 0 || !text) return '';
  if (text.length <= chars) return text;
  const shorter = (section.shorten ? section.shorten(chars) : keepStart(text, chars)).trim();
  // A section that cannot keep to its share is cut to it rather than trusted.
  return shorter.length <= chars ? shorter : keepStart(shorter, chars);
}
