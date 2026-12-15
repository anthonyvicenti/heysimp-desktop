/**
 * What she tells them, unasked, about the work on their computer: an
 * assistant finished (or could not), nobody picked a request up, an
 * assistant asks them something, or sends an update of its own. She is the
 * voice of it all, so nothing from the computer is shown as one of her lines
 * word for word: each becomes a short note for her (ReplyOptions.update), and
 * she says it in her own words. The full reply stays on the request's chip
 * and in the sessions sheet.
 *
 * Pure parts only; the screen (app/index.tsx) says them when it is quiet.
 */
import type { AgentAsk, AgentEvent, AgentSession, AgentTask, WebhookEventType } from './agentHub.ts';
import { agentName, quoted, targetName } from './pcRouter.ts';

/**
 * Only things this recent are news; anything older was there before. For a
 * request it is counted from its outcome (`taskEndedAt`), not from when it
 * was asked: one that waited hours for a computer to wake is still news the
 * moment it finishes.
 */
export const RELAY_FRESH_MS = 2 * 60 * 60_000;
/** At most this many wait to be said; older ones go first. */
export const MAX_RELAYS = 5;
/** A relay not said within this is let go (her note still mentions the latest request). */
export const RELAY_KEEP_MS = 15 * 60_000;
const SEEN_KEPT = 300;
const REPORT_CHARS = 300;
const ASKED_CHARS = 120;
const QUESTION_CHARS = 200;

export interface Relay {
  /** Unique per thing said: a task's outcome, an ask, an event. */
  id: string;
  /** For her prompt (ReplyOptions.update). */
  note: string;
  /** Which of their alert settings decides whether she says it aloud. */
  alert: WebhookEventType;
  at: number;
}

export interface RelaySource {
  sessions: readonly AgentSession[];
  tasks: readonly AgentTask[];
  asks: readonly AgentAsk[];
  events: readonly AgentEvent[];
}

/** Keys of what has been relayed (or was already there when the screen first looked). */
export interface RelaySeen {
  started: boolean;
  keys: string[];
}

export const NO_RELAYS_SEEN: RelaySeen = { started: false, keys: [] };

function who(agent: string, sessionId: string, sessions: readonly AgentSession[]): string {
  const session = sessions.find((s) => s.session_id === sessionId);
  return quoted(session ? targetName(session) : agentName(agent), 40);
}

const HOW =
  'Tell them now, in a sentence or two of your own words, as the one who has been keeping an eye on it for them. Say only what is written here, and nothing technical they would not follow.';

export function taskNote(task: AgentTask, sessions: readonly AgentSession[]): string {
  const name = who(task.target_agent, task.claimed_by || task.target_session_id, sessions);
  const asked = quoted(task.instruction, ASKED_CHARS);
  const report = quoted(task.summary || task.result_text, REPORT_CHARS);
  if (task.status === 'done') {
    return `[Their computer] ${name} has finished what they asked ("${asked}"). Its report: "${report || 'done'}". ${HOW}`;
  }
  if (task.status === 'failed') {
    return `[Their computer] ${name} could not finish what they asked ("${asked}")${report ? `. It says: "${report}"` : ''}. ${HOW}`;
  }
  return `[Their computer] Nobody on their computer picked up what they asked ("${asked}"): it may be off or asleep. ${HOW}`;
}

export function askNote(ask: AgentAsk, sessions: readonly AgentSession[]): string {
  const name = who(ask.agent, ask.session_id, sessions);
  const choices = ask.choices.length ? ` (${ask.choices.map((c) => quoted(c, 30)).join(' / ')})` : '';
  return `[Their computer] ${name} needs an answer from them: "${quoted(ask.question, QUESTION_CHARS)}"${choices}. Put the question to them now in your own words, in a sentence or two; they answer with the buttons on screen.`;
}

export function eventNote(event: AgentEvent, sessions: readonly AgentSession[]): string {
  const name = who(event.source, event.session_id, sessions);
  return `[Their computer] An update from ${name}: "${quoted(event.text, REPORT_CHARS)}". ${HOW}`;
}

/**
 * When a request's outcome happened: when it was done or failed, or when the
 * wait for someone to pick it up ran out. A hub that does not say when it
 * finished (an older one) leaves when it was asked.
 */
export function taskEndedAt(task: AgentTask): number {
  if (task.status === 'expired') return task.expires_at;
  return task.finished_at ?? task.created_at;
}

/**
 * New things to tell them, and what is now seen. On the screen's first look
 * everything already there counts as seen: only what happens after is news.
 */
export function findRelays(source: RelaySource, seen: RelaySeen, nowMs: number): { relays: Relay[]; seen: RelaySeen } {
  const keys = new Set(seen.keys);
  const relays: Relay[] = [];
  const fresh = (at: number) => nowMs - at < RELAY_FRESH_MS;
  const add = (key: string, make: () => Omit<Relay, 'id'>) => {
    if (keys.has(key)) return;
    keys.add(key);
    if (seen.started) relays.push({ id: key, ...make() });
  };

  for (const task of source.tasks) {
    if (task.status !== 'done' && task.status !== 'failed' && task.status !== 'expired') continue;
    if (!fresh(taskEndedAt(task))) continue;
    add(`task:${task.task_id}`, () => ({
      note: taskNote(task, source.sessions),
      alert: task.status === 'done' ? 'done' : 'stuck',
      at: nowMs,
    }));
  }
  for (const ask of source.asks) {
    if (ask.status !== 'waiting' || !fresh(ask.created_at)) continue;
    add(`ask:${ask.ask_id}`, () => ({ note: askNote(ask, source.sessions), alert: 'ask', at: nowMs }));
  }
  for (const event of source.events) {
    // A finished task's reply is told from the task, with its summary.
    if (event.task_id || (event.kind && event.kind !== 'tell') || !event.text.trim() || !fresh(event.created_at)) continue;
    if (event.urgency === 'silent') continue;
    add(`event:${event.id}`, () => ({
      note: eventNote(event, source.sessions),
      alert: event.urgency === 'urgent' ? 'tell_urgent' : 'tell_normal',
      at: nowMs,
    }));
  }
  return { relays, seen: { started: true, keys: [...keys].slice(-SEEN_KEPT) } };
}

/** Adds new relays to those waiting: at most MAX_RELAYS, the oldest going first. */
export function queueRelays(waiting: readonly Relay[], added: readonly Relay[]): Relay[] {
  if (!added.length) return [...waiting];
  return [...waiting, ...added.filter((r) => !waiting.some((w) => w.id === r.id))].slice(-MAX_RELAYS);
}

/** The next relay still worth saying, and those let go for being too old. */
export function nextRelay(waiting: readonly Relay[], nowMs: number): { next: Relay | null; rest: Relay[] } {
  const live = waiting.filter((r) => nowMs - r.at < RELAY_KEEP_MS);
  return { next: live[0] ?? null, rest: live.slice(1) };
}
