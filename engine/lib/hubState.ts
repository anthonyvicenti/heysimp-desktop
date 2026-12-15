/**
 * What a screen holds of the hub, and the one rule for what it keeps when
 * something arrives: the newer wins, whatever order things came in.
 *
 * Three things bring news of the same sessions, asks, updates and tasks: the
 * hub's full answer (`GET /v1/state`), the frames on its socket, and the
 * answers to what is done here (a task sent, an ask answered). They cross on
 * the way: a full answer read before a task was picked up can arrive after
 * the frame that says it was. So nothing is decided by arrival. The hub
 * numbers every write (the contract's Revision), and `reconcile` keeps, of
 * two versions of one thing, the one with the higher number:
 *
 *  - a frame or an answer at or under the last full answer's revision says
 *    nothing that answer did not (it listed the thing as it was by then, or
 *    had already dropped it);
 *  - a full answer replaces what is held, except what is held at a revision
 *    above its own: that is news it was read too early to have;
 *  - what left by a frame or an answer (a session dismissed, an ask answered)
 *    is remembered with the revision it left at, until a full answer at or
 *    past that revision arrives, so an older version arriving late does not
 *    put it back.
 *
 * Quiet notes are numbered apart (the hub keeps them apart) and follow the
 * same rule against `notes_rev`.
 *
 * A hub from before revisions sends no numbers. It is followed as it always
 * was: the latest to arrive is kept.
 *
 * Pure: no clock, no platform. lib/hubSession.ts holds the state and feeds
 * it every arrival; nothing else decides what a screen shows of the hub.
 */
import {
  type AgentAsk,
  type AgentEvent,
  type AgentNote,
  type AgentSession,
  type AgentTask,
  DEFAULT_AGENT_PREFS,
  type HubFrame,
  type HubSnapshot,
  MAX_ASKS,
  MAX_EVENTS,
  MAX_NOTES,
  MAX_SESSIONS,
  MAX_TASKS,
} from '../core/contract/hub.ts';

export interface HubHeld {
  /** What the screens read. Its `rev` and `notes_rev` are those of the last full answer taken. */
  snapshot: HubSnapshot;
  /**
   * What left the lists by a frame or an answer newer than the last full
   * answer, as `list:id`, with the revision it left at.
   */
  gone: ReadonlyMap<string, number>;
}

export const EMPTY_HUB_SNAPSHOT: HubSnapshot = { sessions: [], asks: [], events: [], tasks: [], prefs: DEFAULT_AGENT_PREFS };

const NOTHING_GONE: ReadonlyMap<string, number> = new Map();

export function hubHeld(snapshot: HubSnapshot = EMPTY_HUB_SNAPSHOT): HubHeld {
  return { snapshot, gone: NOTHING_GONE };
}

/**
 * What another connection held, to show until this one has its own answer.
 * Revisions order what one connection to one hub brought and nothing else
 * (another address counts apart, and so does another person), so it is kept
 * without them: as from a hub without revisions, which the first full answer
 * replaces.
 */
export function carriedOver(snapshot: HubSnapshot): HubSnapshot {
  const bare = <T extends { rev?: number }>({ rev: _rev, ...rest }: T): Omit<T, 'rev'> => rest;
  return {
    sessions: snapshot.sessions.map(bare),
    asks: snapshot.asks.map(bare),
    events: snapshot.events.map(bare),
    tasks: snapshot.tasks.map(bare),
    prefs: bare(snapshot.prefs),
    ...(snapshot.notes ? { notes: snapshot.notes.map(bare) } : {}),
  };
}

/** Everything that brings news of the hub: its full answer, or a frame (the answer to something done here is told as the frame for it). */
export type HubChange = HubFrame | { type: 'snapshot'; snapshot: HubSnapshot };

type Listed = 'sessions' | 'asks' | 'events' | 'tasks';

interface Rule<T> {
  list: Listed;
  of: (snapshot: HubSnapshot) => readonly T[];
  into: (snapshot: HubSnapshot, list: T[]) => HubSnapshot;
  id: (item: T) => string;
  /** The order the hub lists them in. */
  order: (a: T, b: T) => number;
  max: number;
  /** Written once and never changed after: from a hub without revisions, a second copy of one held says nothing new. */
  once?: boolean;
}

const SESSIONS: Rule<AgentSession> = {
  list: 'sessions',
  of: (snapshot) => snapshot.sessions,
  into: (snapshot, sessions) => ({ ...snapshot, sessions }),
  id: (s) => s.session_id,
  order: (a, b) => b.updated_at - a.updated_at,
  max: MAX_SESSIONS,
};
const ASKS: Rule<AgentAsk> = {
  list: 'asks',
  of: (snapshot) => snapshot.asks,
  into: (snapshot, asks) => ({ ...snapshot, asks }),
  id: (a) => a.ask_id,
  order: (a, b) => b.created_at - a.created_at,
  max: MAX_ASKS,
};
const EVENTS: Rule<AgentEvent> = {
  list: 'events',
  of: (snapshot) => snapshot.events,
  into: (snapshot, events) => ({ ...snapshot, events }),
  id: (e) => e.id,
  order: (a, b) => b.created_at - a.created_at,
  max: MAX_EVENTS,
  once: true,
};
const TASKS: Rule<AgentTask> = {
  list: 'tasks',
  of: (snapshot) => snapshot.tasks,
  into: (snapshot, tasks) => ({ ...snapshot, tasks }),
  id: (t) => t.task_id,
  order: (a, b) => b.created_at - a.created_at,
  max: MAX_TASKS,
};

/**
 * Takes one arrival into what is held. Gives back the same object when it
 * changes nothing (it was older than what is held, or already here).
 */
export function reconcile(held: HubHeld, change: HubChange): HubHeld {
  switch (change.type) {
    case 'snapshot':
      return answered(held, change.snapshot);
    case 'session_updated':
      return change.session?.session_id ? placed(held, SESSIONS, change.session) : held;
    case 'session_removed':
      return left(held, SESSIONS, change.session_id, change.rev);
    case 'tell':
      return change.event?.id ? placed(held, EVENTS, { kind: 'tell', ...change.event }) : held;
    case 'ask_created':
      // The app lists waiting asks only.
      return change.ask?.ask_id && change.ask.status === 'waiting' ? placed(held, ASKS, change.ask) : held;
    case 'ask_resolved':
      return left(held, ASKS, change.ask_id, change.rev);
    case 'task_updated':
      return change.task?.task_id ? placed(held, TASKS, change.task) : held;
    case 'prefs_updated': {
      const prefs = change.prefs;
      if (!prefs || isOld(held, prefs.rev, held.snapshot.prefs.rev)) return held;
      return { ...held, snapshot: { ...held.snapshot, prefs } };
    }
    case 'note':
      return noted(held, change.note);
    default:
      return held;
  }
}

/**
 * Whether a version at `rev` says nothing new: the last full answer is at or
 * past it, or what is held (at `heldRev`) is. Never, from a hub without revisions.
 */
function isOld(held: HubHeld, rev: number | undefined, heldRev: number | undefined): boolean {
  if (rev === undefined) return false;
  const full = held.snapshot.rev;
  return (full !== undefined && rev <= full) || (heldRev !== undefined && heldRev >= rev);
}

/** A frame, or the answer to something done here, with one thing as it now is. */
function placed<T extends { rev?: number }>(held: HubHeld, rule: Rule<T>, item: T): HubHeld {
  const list = rule.of(held.snapshot);
  const id = rule.id(item);
  const key = `${rule.list}:${id}`;
  const mine = list.find((x) => rule.id(x) === id);
  if (item.rev === undefined) {
    if (mine && rule.once) return held;
  } else {
    if (isOld(held, item.rev, mine?.rev)) return held;
    // It left after this version of it was written.
    if ((held.gone.get(key) ?? -1) > item.rev) return held;
  }
  const next = [item, ...list.filter((x) => rule.id(x) !== id)].sort(rule.order).slice(0, rule.max);
  return { snapshot: rule.into(held.snapshot, next), gone: without(held.gone, key) };
}

/** A frame, or the answer to something done here, saying one thing has left its list. */
function left<T extends { rev?: number }>(held: HubHeld, rule: Rule<T>, id: string, rev: number | undefined): HubHeld {
  const list = rule.of(held.snapshot);
  const mine = list.find((x) => rule.id(x) === id);
  const snapshot = mine ? rule.into(held.snapshot, list.filter((x) => rule.id(x) !== id)) : held.snapshot;
  if (rev === undefined) return mine ? { ...held, snapshot } : held;
  const full = held.snapshot.rev;
  // The last full answer was read after it left: if that lists it, it came back since.
  if (full !== undefined && rev <= full) return held;
  // What is held came back after this leaving.
  if (mine?.rev !== undefined && mine.rev > rev) return held;
  const key = `${rule.list}:${id}`;
  if (!mine && (held.gone.get(key) ?? -1) >= rev) return held;
  const gone = new Map(held.gone);
  gone.set(key, Math.max(rev, gone.get(key) ?? rev));
  return { snapshot, gone };
}

function without(gone: ReadonlyMap<string, number>, key: string): ReadonlyMap<string, number> {
  if (!gone.has(key)) return gone;
  const next = new Map(gone);
  next.delete(key);
  return next;
}

/** A quiet note, newest last. */
function noted(held: HubHeld, note: AgentNote | undefined): HubHeld {
  const notes = held.snapshot.notes ?? [];
  if (!note?.id || typeof note.text !== 'string' || notes.some((x) => x.id === note.id)) return held;
  const full = held.snapshot.notes_rev;
  // The last full answer had it, or had already let it go.
  if (note.rev !== undefined && full !== undefined && note.rev <= full) return held;
  return { ...held, snapshot: { ...held.snapshot, notes: orderedNotes([...notes, note]) } };
}

function orderedNotes(notes: AgentNote[]): AgentNote[] {
  return notes.sort((a, b) => a.created_at - b.created_at).slice(-MAX_NOTES);
}

/** The hub's full answer. */
function answered(held: HubHeld, read: HubSnapshot): HubHeld {
  const { lists, gone } = listsAfter(held, read);
  const { notes, notesRev } = notesAfter(held.snapshot, read);
  return {
    snapshot: {
      ...lists,
      ...(notes !== undefined ? { notes } : {}),
      ...(notesRev !== undefined ? { notes_rev: notesRev } : {}),
    },
    gone,
  };
}

/** The lists and the settings of a snapshot, with the revision they were read at: all but its notes. */
type Lists = Pick<HubSnapshot, Listed | 'prefs' | 'rev'>;

function listsOf({ sessions, asks, events, tasks, prefs, rev }: HubSnapshot): Lists {
  return { sessions, asks, events, tasks, prefs, ...(rev !== undefined ? { rev } : {}) };
}

function listsAfter(held: HubHeld, read: HubSnapshot): { lists: Lists; gone: ReadonlyMap<string, number> } {
  const mine = held.snapshot;
  const at = read.rev;
  // A hub without revisions: its answer is what there is.
  if (at === undefined) return { lists: listsOf(read), gone: NOTHING_GONE };
  // Read before the full answer already taken: nothing in it is news.
  if (mine.rev !== undefined && at < mine.rev) return { lists: listsOf(mine), gone: held.gone };
  /** Held above the answer's revision: written after the answer was read, so the answer does not have it. */
  const isNews = <T extends { rev?: number }>(mine: T | undefined): mine is T => mine?.rev !== undefined && mine.rev > at;
  const merged = <T extends { rev?: number }>(rule: Rule<T>, theirs: readonly T[], ours: readonly T[]): T[] => {
    const kept = new Map(ours.map((x) => [rule.id(x), x]));
    const taken: T[] = [];
    for (const one of theirs) {
      const id = rule.id(one);
      const had = kept.get(id);
      kept.delete(id);
      // It left after this answer was read.
      if ((held.gone.get(`${rule.list}:${id}`) ?? -1) > at) continue;
      taken.push(isNews(had) ? had : one);
    }
    // Held and not in the answer: it was read too early to list it, or has let it go.
    const newer = [...kept.values()].filter(isNews);
    return newer.length ? [...taken, ...newer].sort(rule.order).slice(0, rule.max) : taken;
  };
  const gone = new Map([...held.gone].filter(([, leftAt]) => leftAt > at));
  return {
    lists: {
      sessions: merged(SESSIONS, read.sessions, mine.sessions),
      asks: merged(ASKS, read.asks, mine.asks),
      events: merged(EVENTS, read.events, mine.events),
      tasks: merged(TASKS, read.tasks, mine.tasks),
      prefs: isNews(mine.prefs) ? mine.prefs : read.prefs,
      rev: at,
    },
    gone: gone.size ? gone : NOTHING_GONE,
  };
}

function notesAfter(mine: HubSnapshot, read: HubSnapshot): { notes: AgentNote[] | undefined; notesRev: number | undefined } {
  const at = read.notes_rev;
  if (at === undefined) return { notes: read.notes, notesRev: undefined };
  if (mine.notes_rev !== undefined && at < mine.notes_rev) return { notes: mine.notes, notesRev: mine.notes_rev };
  const theirs = read.notes ?? [];
  const listed = new Set(theirs.map((n) => n.id));
  const newer = (mine.notes ?? []).filter((n) => n.rev !== undefined && n.rev > at && !listed.has(n.id));
  return { notes: newer.length ? orderedNotes([...theirs, ...newer]) : theirs, notesRev: at };
}
