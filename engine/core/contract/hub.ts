/**
 * What the apps and the hub say to each other (system 2: the person's own
 * computer sessions, through `agent-worker/`): the lists a field's value is
 * taken from, the shape of each answer, the frames that cross `/v1/ws` both
 * ways, and the numbers both sides count with, each written once. The apps'
 * client (lib/agentHub.ts, lib/agentHubLive.ts) reads these shapes and the
 * hub builds them (agent-worker/src), so a field renamed, added or dropped on
 * one side stops the other from type-checking until both agree.
 *
 * A field marked optional is one a screen does not count on: an older hub
 * leaves it out, a frame carries less than the lists do, or no screen reads it
 * (and the apps' own tests build the value without it). The hub in this
 * repository sends every one of them: what it builds is typed `Required<…>`
 * of the shape.
 *
 * What a session on a computer exchanges with the hub is not here. The bridge
 * is published on its own, so it keeps its own copy
 * (packages/heysimp-bridge/src/protocol.ts); the hub sees both, and
 * agent-worker/src/conformance.ts stops it type-checking when they differ.
 *
 * Types and plain values only, with no imports: the hub, the desktop and the
 * phone all bundle it.
 */

// --- The lists a value is taken from ------------------------------------------

/** What a session on their computer says it is doing. */
export const SESSION_STATES = ['working', 'waiting_for_you', 'stuck', 'done', 'idle'] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/** How much an update asks for their attention. */
export const URGENCIES = ['silent', 'normal', 'urgent'] as const;
export type Urgency = (typeof URGENCIES)[number];

/** What an agent token can be allowed to do. */
export const ALL_SCOPES = ['status', 'tell', 'ask', 'tasks'] as const;
export type Scope = (typeof ALL_SCOPES)[number];
/** What a token is allowed when nothing else is asked for. */
export const DEFAULT_SCOPES: readonly Scope[] = ['status', 'tell', 'ask', 'tasks'];

export const WEBHOOK_KINDS = ['discord', 'telegram', 'ntfy', 'generic'] as const;
export type WebhookKind = (typeof WEBHOOK_KINDS)[number];

export const PUSH_PLATFORMS = ['android', 'ios', 'web'] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

/** What a notification can be about: a webhook picks from these, and each has its own alert rule. */
export const WEBHOOK_EVENTS = ['stuck', 'waiting_for_you', 'done', 'ask', 'tell_urgent', 'tell_normal'] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number];

/** How an open phone or web screen presents news from their computer. */
export const IN_APP_MODES = ['speak', 'chime', 'silent', 'off'] as const;
export type InAppMode = (typeof IN_APP_MODES)[number];

/** How the desktop presents it. */
export const DESKTOP_MODES = ['speak', 'chime', 'card', 'os_toast', 'off'] as const;
export type DesktopMode = (typeof DESKTOP_MODES)[number];

/** Which of their screens is told. */
export const ROUTING_MODES = ['active_first', 'everywhere', 'phone_only', 'desktop_only'] as const;
export type RoutingMode = (typeof ROUTING_MODES)[number];

/** One kind of event's own style; `default` leaves it to the screen's mode. */
export const EVENT_STYLE_OVERRIDES = ['default', 'speak', 'chime', 'silent', 'os_toast', 'off'] as const;
export type EventStyleOverride = (typeof EVENT_STYLE_OVERRIDES)[number];

/** Where an answer to a question can come from (`via` of `POST /v1/asks/:id/reply`; `app` when none is named). */
export const ASK_REPLY_VIAS = ['app', 'push_action', 'desktop', 'telegram', 'voice'] as const;
export type AskReplyVia = (typeof ASK_REPLY_VIAS)[number];

/** What a screen can call itself when it opens `/v1/ws` (`?screen=`); one that says nothing is `app`. */
export const SCREENS = ['phone', 'web', 'desktop', 'app'] as const;
export type ScreenName = (typeof SCREENS)[number];

export type AskStatus = 'waiting' | 'answered' | 'expired' | 'cancelled';
export type TaskStatus = 'queued' | 'claimed' | 'done' | 'failed' | 'expired';

// --- What the hub answers with --------------------------------------------------

export interface EventRule {
  push: boolean;
  style: EventStyleOverride;
}

export type EventRulesMap = Record<WebhookEventType, EventRule>;

// --- Which of two is the newer ---------------------------------------------------

/**
 * The hub's count of a person's writes, as it stood at a write: `rev`. Every
 * write a screen can see moves the person's count on by one and what it wrote
 * keeps the number, so of two versions of one thing the higher `rev` is the
 * later. `GET /v1/state` carries the count as its lists were read
 * (`HubSnapshot.rev`): nothing in them is above it, and every write after
 * them is. A frame and the answer to a request carry the `rev` of what they
 * changed. A screen decides what to keep by these numbers alone, never by
 * what reached it last (lib/hubState.ts).
 *
 * Quiet notes are kept apart from the rest (the hub holds them in memory, not
 * in its database) and are counted apart: a note's `rev` is compared with
 * `HubSnapshot.notes_rev` and with nothing else.
 *
 * Optional everywhere: a hub from before revisions sends none, and is then
 * followed as it always was (the latest to arrive is kept).
 */
export type Revision = number;

/** `GET /v1/prefs`, and what `PATCH /v1/prefs` answers with. `pushes_today` is the hub's own count. */
export interface AgentPrefs {
  timezone: string;
  quiet_from: number;
  quiet_to: number;
  daily_push_cap: number;
  pushes_today: number;
  hide_preview: boolean;
  in_app_mode: InAppMode;
  desktop_mode: DesktopMode;
  routing: RoutingMode;
  event_rules: EventRulesMap;
  quiet_allow_asks: boolean;
  quiet_allow_urgent: boolean;
  desktop_can_reply: boolean;
  /** 0 until they change a setting; the day's push count moves without it. */
  rev?: Revision;
}

/** The fields of the event rules a change names, and no others. */
export type EventRulesPatch = Partial<Record<WebhookEventType, Partial<EventRule>>>;

/**
 * The body of `PATCH /v1/prefs`: only what is being changed. The hub changes
 * those settings and leaves the rest as they are at that moment, so two
 * screens (or two taps) changing different things both hold.
 *
 * That goes for the event rules a field at a time: a screen that flips one
 * rule's push sends `{ event_rules: { done: { push: false } } }`, never the
 * six rules as it last saw them, which would put back whatever another
 * screen had changed since.
 */
export type AgentPrefsPatch = Partial<Omit<AgentPrefs, 'event_rules' | 'pushes_today' | 'rev'>> & {
  event_rules?: EventRulesPatch;
};

export interface AgentSession {
  session_id: string;
  agent: string;
  project: string;
  label: string;
  state: SessionState;
  summary: string;
  updated_at: number;
  expires_at: number;
  /**
   * Whether the computer behind it is connected now (the hub works it out
   * from its open sockets). Missing from an older hub: see isSessionOnline.
   */
  online?: boolean;
  rev?: Revision;
}

export interface AgentAsk {
  ask_id: string;
  session_id: string;
  agent: string;
  question: string;
  choices: string[];
  status: AskStatus;
  answer_text: string;
  answered_via: string;
  created_at: number;
  expires_at: number;
  answered_at: number | null;
  rev?: Revision;
}

/**
 * A quiet note from a session on their computer: what it noticed about what
 * they are doing (say, from a screenshot each minute). Part of her picture of
 * their computer; never said as news. The hub keeps the last 20, for two hours.
 */
export interface AgentNote {
  id: string;
  session_id: string;
  source: string;
  text: string;
  created_at: number;
  /** Counted among the notes alone: see Revision. */
  rev?: Revision;
}

/**
 * An update a session sent, or the reply to something it was asked. The lists
 * (`/v1/events`, `/v1/state`) give every field; a `tell` frame, sent as the
 * update is written, leaves out `kind`, `delivered_via` and `read_at`, and
 * has `task_id` only on a task's reply.
 */
export interface AgentEvent {
  id: string;
  session_id: string;
  kind?: string;
  source: string;
  text: string;
  urgency: Urgency;
  created_at: number;
  /** Set when the hub wrote this event for a finished task (its reply); '' or missing for a plain update. */
  task_id?: string;
  /** How the hub passed it on as it was written: `ws` (a screen was open), `push`, `pending` or `stored`. */
  delivered_via?: string;
  /** When a screen marked it read (`POST /v1/events/read`); null until then. */
  read_at?: number | null;
  rev?: Revision;
}

/** Private agent request fields, never included in task snapshots or frames.
 * An attempted claim always supplies both. Older agents omit the attempt. */
export interface TaskClaimOwner {
  session_id?: string;
  claim_attempt_id?: string;
}

export interface AgentTask {
  task_id: string;
  target_agent: string;
  target_session_id: string;
  instruction: string;
  status: TaskStatus;
  claimed_by: string;
  result_text: string;
  created_at: number;
  expires_at: number;
  /** When it was done or failed; null until then. */
  finished_at?: number | null;
  /** When it was claimed, or its claim last renewed; null until then. Missing from an older hub. */
  claimed_at?: number | null;
  /** The assistant's own one or two plain sentences on what it did, for her to pass on ('' when none). */
  summary?: string;
  rev?: Revision;
}

/** One of `GET /v1/tokens`. `scopes` are of ALL_SCOPES. */
export interface AgentTokenInfo {
  id: string;
  label: string;
  scopes: string[];
  created_at: number;
  last_used_at: number | null;
}

/** `POST /v1/tokens`: the token just made. `token` is the secret itself, given this once. */
export interface CreatedToken {
  id: string;
  label: string;
  scopes: string[];
  created_at: number;
  token: string;
}

/** `POST /v1/tokens/setup-code`: a one-time code, and the line that redeems it on their computer. */
export interface SetupCode {
  code: string;
  label: string;
  expires_at: number;
  command_sh: string;
  command_ps1: string;
}

/** `GET /v1/device-auth/lookup`: the sign-in a session on a computer is waiting on. */
export interface DeviceAuthLookup {
  user_code: string;
  agent_name: string;
  label: string;
  status: 'pending' | 'approved' | 'denied' | 'claimed' | 'expired';
  expires_at: number;
}

/** `POST /v1/device-auth/approve`. */
export interface DeviceAuthApproved {
  status: 'approved';
  token_id: string;
  label: string;
  scopes: string[];
}

/** `POST /v1/device-auth/deny`. */
export interface DeviceAuthDenied {
  status: 'denied';
}

/** One of `GET /v1/webhooks`, and what `POST /v1/webhooks` answers. `events_filter` are of WEBHOOK_EVENTS. */
export interface WebhookInfo {
  id: string;
  kind: WebhookKind;
  label: string;
  events_filter: string[];
  enabled: boolean;
  created_at: number;
  last_error: string;
}

/** `POST /v1/webhooks/:id/test`: whether the test message went out. */
export interface WebhookTested {
  ok: boolean;
}

/** One of `GET /v1/push/devices`, and what `POST /v1/push/devices` answers. */
export interface PushDevice {
  id: string;
  platform: PushPlatform;
  label: string;
  created_at: number;
  last_seen_at: number;
}

/** `DELETE /v1/sessions/:id`: which session left their list, and the revision of its leaving. A hub from before revisions answers with nothing. */
export interface SessionRemoved {
  session_id: string;
  rev: Revision;
}

/** `POST /v1/asks/:id/reply`: the ask as answered, and how many of the computer's sockets were told. */
export interface AnsweredAsk extends AgentAsk {
  delivered_to_agents: number;
}

/** `POST /v1/tasks`: the task as queued, and how many of the computer's sockets were told. */
export interface QueuedTask extends AgentTask {
  delivered_to_agents: number;
}

/** `POST /v1/relays/claim`: whether this device is the one to say it. */
export interface RelayClaim {
  mine: boolean;
}

/** `POST /v1/events/read`: how many were marked. */
export interface EventsRead {
  ok: true;
  updated: number;
}

/**
 * `GET /v1/state`: everything a screen shows, in one answer. A screen keeps
 * it, and keeps it current from the frames below. Each list alone is also its
 * own route's answer (`GET /v1/sessions` is `{ sessions }`, and so on).
 */
export interface HubSnapshot {
  sessions: AgentSession[];
  asks: AgentAsk[];
  events: AgentEvent[];
  tasks: AgentTask[];
  prefs: AgentPrefs;
  /** Quiet notes, oldest first (missing from an older hub). */
  notes?: AgentNote[];
  /** The person's revision as the lists were read: see Revision. */
  rev?: Revision;
  /** The same for the notes, which are counted apart. */
  notes_rev?: Revision;
}

// --- The frames on `/v1/ws` -------------------------------------------------------

/** What the hub sends a screen. */
export type HubFrame =
  | { type: 'connected'; role: 'user' }
  | { type: 'session_updated'; session: AgentSession }
  | { type: 'session_removed'; session_id: string; rev?: Revision }
  | { type: 'tell'; event: AgentEvent }
  /** A quiet note: what a session noticed, for the character to know but not say. */
  | { type: 'note'; note: AgentNote }
  | { type: 'ask_created'; ask: AgentAsk }
  /** An ask is over. The answer comes with it, though no screen reads it yet. */
  | { type: 'ask_resolved'; ask_id: string; status: AskStatus; answer_text?: string; answered_via?: string; rev?: Revision }
  | { type: 'task_updated'; task: AgentTask }
  | { type: 'prefs_updated'; prefs: AgentPrefs }
  /** A computer connected: reload to see which sessions are online. */
  | { type: 'agents_changed' };

/**
 * A screen telling the hub whether the person is at it, so `active_first`
 * knows which screen to tell. `idle_seconds` is how long since they touched
 * it (the desktop knows); `active` says it outright, and is read only when no
 * `idle_seconds` is given. A screen that has said nothing counts as active.
 */
export interface ActivityFrame {
  type: 'activity';
  idle_seconds?: number;
  active?: boolean;
}

/** What a screen sends the hub, besides the text `ping` (answered `pong`). */
export type ScreenFrame = ActivityFrame;

/** A screen idle for this many seconds or more no longer counts as active. */
export const IDLE_THRESHOLD_SECONDS = 180;

/** The subprotocol a browser offers (with `bearer.<jwt>`) to open `/v1/ws`; the hub echoes it back. */
export const USER_WS_PROTOCOL = 'heysimp';

// --- The numbers both sides count with ------------------------------------------

/** The hub lists at most this many of each; so does a screen. */
export const MAX_SESSIONS = 50;
export const MAX_ASKS = 50;
export const MAX_TASKS = 50;
/** The recent events `/v1/state` gives unless asked for another number, and how many a screen keeps. */
export const MAX_EVENTS = 25;
/** The hub keeps this many quiet notes. */
export const MAX_NOTES = 20;

/**
 * A session counts as online while its computer is connected, or while any
 * session that computer reports was updated in this window: a bridge on an
 * older Node, with no WebSocket, reports its own status every 10 minutes. A
 * screen uses the same window for a hub too old to say `online`.
 */
export const SESSION_ONLINE_WINDOW_MS = 25 * 60_000;

// --- What holds until they choose otherwise -------------------------------------

export const DEFAULT_EVENT_RULES: EventRulesMap = {
  ask: { push: true, style: 'default' },
  stuck: { push: true, style: 'default' },
  waiting_for_you: { push: true, style: 'default' },
  tell_urgent: { push: true, style: 'default' },
  done: { push: false, style: 'silent' },
  tell_normal: { push: false, style: 'default' },
};

/** The prefs of someone who has saved none: what the hub answers for them, and what a screen shows before it has loaded. */
export const DEFAULT_AGENT_PREFS: AgentPrefs = {
  timezone: 'UTC',
  quiet_from: 22,
  quiet_to: 8,
  daily_push_cap: 60,
  pushes_today: 0,
  hide_preview: false,
  in_app_mode: 'chime',
  desktop_mode: 'chime',
  routing: 'active_first',
  event_rules: { ...DEFAULT_EVENT_RULES },
  quiet_allow_asks: true,
  quiet_allow_urgent: true,
  desktop_can_reply: true,
};
