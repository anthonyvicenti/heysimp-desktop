/**
 * Sending the person's own requests to the AI assistants on their computer.
 *
 * Each message they send while they have a computer set up goes to the
 * Worker's router (`POST /v1/route`, a small fast model) at the same time as
 * it goes to the character for her reply. The router answers "PC work or
 * not"; the character never decides. She is given a short picture of what is
 * going on there (characterPcNote) so she can acknowledge a request or say
 * the computer is not connected. A yes shows a chip that waits a moment for
 * Undo, then sends their words as they wrote them to one connected session,
 * and follows that task's real status from the hub, so every send, wanted or
 * not, is plain to see. With nothing connected the chip says so and nothing
 * is sent.
 *
 * Pure parts only; the hook (hooks/usePcRouter.ts) holds the timers.
 */
import { type ContextSection, RANK } from '../core/context/plan.ts';
import type { RouteBody, RouteFeature, RouteTurn } from '../core/contract/chat.ts';
import {
  MAX_ROUTE_ASSISTANT_CHARS,
  MAX_ROUTE_ASSISTANTS,
  MAX_ROUTE_TEXT_CHARS,
  MAX_ROUTE_TURN_CHARS,
} from '../core/limits.ts';
import { type AgentNote, type AgentSession, type AgentTask, isSessionOnline } from './agentHub.ts';
import type { ConversationLine } from './conversation.ts';

/** How long a send waits for Undo. */
export const UNDO_MS = 3_000;
/** How long a finished send stays on screen. */
export const FINISHED_SHOWN_MS = 10_000;
/** At most this many sends shown at once; older ones go first. */
export const MAX_SENDS = 3;
/**
 * Turns before the message the router sees, for short replies like "do it".
 * How long each may be, and the rest of what one question carries, are the
 * Worker's bounds (core/limits.ts MAX_ROUTE_*).
 */
export const ROUTER_TURNS = 2;

/** A request older than this is not "the latest" any more in her note. */
export const LATEST_WINDOW_MS = 30 * 60_000;
/** A sent request not picked up within this says so on its chip. */
export const PICKUP_WAIT_MS = 60_000;
const NOTE_SESSIONS = 4;
const NOTE_NAME_CHARS = 40;
const NOTE_ASKED_CHARS = 120;
const NOTE_ANSWER_CHARS = 160;

const STATE_WORDS: Readonly<Record<AgentSession['state'], string>> = {
  idle: 'idle',
  working: 'working',
  waiting_for_you: 'waiting for them',
  stuck: 'stuck',
  done: 'done',
};

/** Their computer, as the hub and the phone see it. */
export interface PcPicture {
  connected: boolean;
  sessions: readonly AgentSession[];
  tasks: readonly AgentTask[];
  /** Quiet notes from their sessions about what they are doing. */
  notes?: readonly AgentNote[];
}

/** Quiet notes older than this are left out of her picture. */
export const NOTES_WINDOW_MS = 30 * 60_000;
/** At most this many, the newest. */
export const NOTES_SHOWN = 3;
const NOTE_TEXT_CHARS = 240;

/**
 * Text from the computer, made safe to quote to her: one line, no brackets
 * or quote marks that could pass for a prompt's own markers, and short.
 */
export function quoted(text: string, max: number): string {
  const one = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[\[\]{}<>"`]/g, '').replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

function ago(ms: number, nowMs: number): string {
  const mins = Math.max(0, Math.round((nowMs - ms) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hours = Math.round(mins / 60);
  return `${hours} hour${hours === 1 ? '' : 's'} ago`;
}

/** The sessions a request can go to now: on a computer that is connected. */
export function onlineSessions(sessions: readonly AgentSession[], nowMs = Date.now()): AgentSession[] {
  return sessions.filter((s) => isSessionOnline(s, nowMs));
}

/** Whether routing applies: their account has a computer set up, connected or not. */
export function routingActive(connected: boolean, sessions: readonly AgentSession[]): boolean {
  return connected && sessions.length > 0;
}

/**
 * Her side of it, added to her prompt while a computer is set up: a short
 * picture of what is going on there, so she can talk about it, and how to
 * answer a request (it is passed on by the app, or it cannot be, being
 * offline). Written by this code from the hub's fields: assistant names,
 * states and times, their own last request, and at most a short quoted line
 * of the answer. She never decides what is sent, and cannot send anything.
 */
export function characterPcNote(pc: PcPicture, nowMs = Date.now()): string {
  if (!routingActive(pc.connected, pc.sessions)) return '';
  const online = onlineSessions(pc.sessions, nowMs).sort((a, b) => b.updated_at - a.updated_at);
  const parts = [
    '[Their computer]',
    'You look after the work on their computer for them: through the app you hand their requests to their AI assistants there (such as Claude Code or Codex) and hear back from them. Talk about it as the one keeping an eye on it. You know only what is written here, not what is on their screen.',
  ];
  if (online.length) {
    const listed = online
      .slice(0, NOTE_SESSIONS)
      .map((s) => `${quoted(targetName(s), NOTE_NAME_CHARS)} (${STATE_WORDS[s.state] ?? 'idle'})`);
    const more = online.length > NOTE_SESSIONS ? ` and ${online.length - NOTE_SESSIONS} more` : '';
    parts.push(`Connected now: ${listed.join(', ')}${more}.`);
  } else {
    const last = Math.max(...pc.sessions.map((s) => s.updated_at));
    parts.push(`Their computer is not connected right now (last heard from ${ago(last, nowMs)}), so nothing can reach it.`);
  }
  const latest = [...pc.tasks].sort((a, b) => b.created_at - a.created_at)[0];
  if (latest && nowMs - latest.created_at < LATEST_WINDOW_MS) {
    const who = agentName(latest.target_agent);
    const asked = `${ago(latest.created_at, nowMs)} they asked ${who}: "${quoted(latest.instruction, NOTE_ASKED_CHARS)}"`;
    const answer = quoted(latest.summary || latest.result_text, NOTE_ANSWER_CHARS);
    const outcome =
      latest.status === 'queued'
        ? `${who} has not picked it up yet`
        : latest.status === 'claimed'
          ? `${who} is working on it`
          : latest.status === 'done'
            ? answer
              ? `${who} answered: "${answer}"`
              : `${who} finished it`
            : latest.status === 'failed'
              ? `${who} could not finish it`
              : `nobody picked it up`;
    parts.push(`Latest: ${asked}; ${outcome}.`);
  }
  const noticed = [...(pc.notes ?? [])]
    .filter((n) => nowMs - n.created_at < NOTES_WINDOW_MS && n.text.trim())
    .sort((a, b) => a.created_at - b.created_at)
    .slice(-NOTES_SHOWN)
    .map((n) => `${ago(n.created_at, nowMs)}: "${quoted(n.text, NOTE_TEXT_CHARS)}"`);
  if (noticed.length) {
    parts.push(
      `What their assistant has noticed them doing (quiet notes, for you to know; don't report them, and mention them only if it fits what they say): ${noticed.join('; ')}.`,
    );
  }
  parts.push(
    online.length
      ? 'Whether a message of theirs goes to their computer is decided by the app, and when one does you are told so with it ([This message]). Only then say you are checking with their assistant; otherwise never say you have passed anything on.'
      : "When they ask for something to be done or checked on their computer, tell them in a few words that their computer isn't connected right now, so you can't pass it on yet.",
    'Bring this up only when it matters to what they say. Never claim work is done, or describe results, beyond what is written here.',
  );
  return parts.join(' ');
}

/**
 * That note as a section of her prompt (core/context/plan.ts): nothing with
 * no computer set up. It is short and ends with how she must answer a
 * request, so it is told whole or not at all, and is kept for as long as
 * anything else can still be told in less.
 */
export function pcContext(pc: PcPicture, nowMs = Date.now()): ContextSection[] {
  const text = characterPcNote(pc, nowMs);
  return text ? [{ name: 'computer', rank: RANK.computer, text, floor: text.length }] : [];
}

/** How long her reply waits for the router's decision on the message before going on without it. */
export const ROUTE_WAIT_MS = 1500;

/**
 * For her prompt, with the message the router has just sent to their
 * computer: she says, as she answers, that she is checking with it, so the
 * report she gives later follows on from something she said.
 */
export function handedOverNote(name: string): string {
  const who = quoted(name, 40) || 'their assistant';
  return `[This message] The app has just handed this message to ${who} on their computer. Start your reply by telling them, in a few words of your own, that you are checking with ${who} (asking it now) and will tell them what it says. Do not guess what it will find. Then carry on as yourself.`;
}

/** For her prompt, with a message for their computer that could not go: nothing there is connected. */
export const NOT_CONNECTED_NOTE =
  "[This message] It is for their computer, but nothing there is connected right now, so it could not be passed on. Tell them so in a few words of your own.";

/** "Claude", "Codex", or the agent's own name with a capital. */
export function agentName(agent: string): string {
  const a = agent.toLowerCase();
  if (a.startsWith('claude')) return 'Claude';
  if (a.startsWith('codex')) return 'Codex';
  if (a.startsWith('openclaw')) return 'OpenClaw';
  return agent ? agent.charAt(0).toUpperCase() + agent.slice(1) : 'your PC';
}

/** "Claude · heysimp": who a send goes to, as the chip says it. */
export function targetName(session: Pick<AgentSession, 'agent' | 'project' | 'label'>): string {
  const who = agentName(session.agent);
  const where = session.project || session.label;
  return where && where.toLowerCase() !== who.toLowerCase() ? `${who} · ${where}` : who;
}

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3));
}

/**
 * The session a request goes to: one the message names (by assistant,
 * project or label), else the most recently active. Null with none.
 */
export function pickTarget(message: string, sessions: readonly AgentSession[]): AgentSession | null {
  if (!sessions.length) return null;
  const byRecent = [...sessions].sort((a, b) => b.updated_at - a.updated_at);
  const said = words(message);
  const score = (s: AgentSession): number => {
    let n = 0;
    const name = agentName(s.agent).toLowerCase();
    if (said.has(name)) n += 1;
    for (const w of words(`${s.project} ${s.label}`)) {
      if (w !== name && said.has(w)) n += 2;
    }
    return n;
  };
  let best = byRecent[0]!;
  let bestScore = score(best);
  for (const s of byRecent.slice(1)) {
    const sc = score(s);
    if (sc > bestScore) {
      best = s;
      bestScore = sc;
    }
  }
  return best;
}

/** The next session to offer when they tap the target, in order of recency. */
export function nextTarget(current: string, sessions: readonly AgentSession[]): AgentSession | null {
  if (!sessions.length) return null;
  const byRecent = [...sessions].sort((a, b) => b.updated_at - a.updated_at);
  const at = byRecent.findIndex((s) => s.session_id === current);
  return byRecent[(at + 1) % byRecent.length]!;
}

/** A turn as the router is sent it (core/contract/chat.ts). */
export type RouterTurn = RouteTurn;

/** The last turns before `message`: if the message is already the last line, it is left out. */
export function routerHistory(lines: readonly ConversationLine[], message: string): RouterTurn[] {
  const before = [...lines];
  const last = before[before.length - 1];
  if (last && last.speaker === 'user' && last.text.trim() === message.trim()) before.pop();
  return before
    .filter((l) => l.text.trim())
    .slice(-ROUTER_TURNS)
    .map((l) => ({ role: l.speaker === 'user' ? 'user' : 'character', text: l.text.trim().slice(0, MAX_ROUTE_TURN_CHARS) }));
}

/** One question for the router, with every part of the body filled in (core/contract/chat.ts). */
export type RouteAsk = Required<RouteBody>;

export function routeAsk(
  message: string,
  feature: RouteFeature,
  lines: readonly ConversationLine[],
  sessions: readonly AgentSession[],
): RouteAsk {
  const assistants = [...new Set(sessions.map((s) => (s.project ? `${s.agent} (project ${s.project})` : s.agent)))]
    .slice(0, MAX_ROUTE_ASSISTANTS)
    .map((a) => a.slice(0, MAX_ROUTE_ASSISTANT_CHARS));
  return { text: message.trim().slice(0, MAX_ROUTE_TEXT_CHARS), history: routerHistory(lines, message), assistants, feature };
}

/** `offline`: the router said PC, but no session of theirs is connected, so it was not sent. */
export type PcSendPhase = 'waiting' | 'sending' | 'sent' | 'not_sent' | 'offline';

export interface PcSend {
  id: string;
  text: string;
  target: { agent: string; sessionId: string; name: string };
  phase: PcSendPhase;
  /** When a waiting send goes (when it went, once sent), ms since epoch. */
  sendAt: number;
  taskId?: string;
}

export interface PcSendView {
  label: string;
  tone: 'pending' | 'working' | 'good' | 'bad';
  /** Undo while waiting; Retry when it could not be sent. */
  action: 'undo' | 'retry' | null;
  /** Finished: replied, failed or never picked up. */
  finished: boolean;
}

/** What a send's chip says, from its phase and, once sent, its task's real status. */
export function pcSendView(send: PcSend, tasks: readonly AgentTask[], nowMs = Date.now()): PcSendView {
  const who = send.target.name;
  if (send.phase === 'offline') return { label: "Your computer isn't connected", tone: 'bad', action: null, finished: true };
  if (send.phase === 'waiting') return { label: `Sending to ${who}…`, tone: 'pending', action: 'undo', finished: false };
  if (send.phase === 'sending') return { label: `Sending to ${who}…`, tone: 'pending', action: null, finished: false };
  if (send.phase === 'not_sent') return { label: `Couldn't reach ${who}`, tone: 'bad', action: 'retry', finished: false };
  const task = tasks.find((t) => t.task_id === send.taskId);
  const short = agentName(send.target.agent);
  switch (task?.status) {
    case 'claimed':
      return { label: `${short} is on it`, tone: 'working', action: null, finished: false };
    case 'done':
      return { label: `${short} replied`, tone: 'good', action: null, finished: true };
    case 'failed':
      return { label: `${short} couldn't finish it`, tone: 'bad', action: null, finished: true };
    case 'expired':
      return { label: `${short} didn't pick it up`, tone: 'bad', action: null, finished: true };
    default:
      // Queued, or not in the list yet. Said plainly once it has waited a while.
      if (nowMs - send.sendAt >= PICKUP_WAIT_MS) {
        return { label: `${short} hasn't picked it up yet`, tone: 'pending', action: null, finished: false };
      }
      return { label: `Sent to ${who}`, tone: 'working', action: null, finished: false };
  }
}
