/**
 * Pure TypeScript client, alert-style resolver, and setup snippet builder for
 * the HeySimp Universal Agent Hub (`agent-worker/`).
 *
 * Kept free of React Native / Expo imports so it runs in `node --test` and
 * works identically on Android, iOS, and Expo Web.
 */

import {
  type AgentAsk,
  type AgentEvent,
  type AgentPrefs,
  type AgentPrefsPatch,
  type AgentSession,
  type AgentTask,
  type AgentTokenInfo,
  type AnsweredAsk,
  type CreatedToken,
  type DesktopMode,
  type DeviceAuthApproved,
  type DeviceAuthDenied,
  type DeviceAuthLookup,
  EVENT_STYLE_OVERRIDES,
  type EventRule,
  type EventStyleOverride,
  type HubSnapshot,
  type InAppMode,
  MAX_EVENTS,
  type PushDevice,
  type PushPlatform,
  type QueuedTask,
  type RelayClaim,
  type SessionRemoved,
  SESSION_ONLINE_WINDOW_MS,
  type SetupCode,
  type WebhookEventType,
  type WebhookInfo,
  type WebhookTested,
} from '../core/contract/hub.ts';

// What crosses to the hub is declared once, in core/contract/hub.ts, which the
// hub builds its answers to. The screens import these names from here.
export { DEFAULT_AGENT_PREFS, DEFAULT_EVENT_RULES, SESSION_ONLINE_WINDOW_MS } from '../core/contract/hub.ts';
export type {
  AgentAsk,
  AgentEvent,
  AgentNote,
  AgentPrefs,
  AgentPrefsPatch,
  AgentSession,
  AgentTask,
  AgentTokenInfo,
  DesktopMode,
  EventRule,
  EventRulesMap,
  EventStyleOverride,
  InAppMode,
  RoutingMode,
  SessionState,
  Urgency,
  WebhookEventType,
  WebhookInfo,
  WebhookKind,
} from '../core/contract/hub.ts';

/** An older hub sends no `online`: a session it reported in the last 25 minutes (SESSION_ONLINE_WINDOW_MS) counts. */
export function isSessionOnline(s: Pick<AgentSession, 'online' | 'updated_at'>, nowMs = Date.now()): boolean {
  return s.online ?? nowMs - s.updated_at < SESSION_ONLINE_WINDOW_MS;
}

export const EVENT_LABELS: Record<WebhookEventType, { title: string; hint: string }> = {
  ask: { title: 'Agent asks a question', hint: 'Blocking prompt waiting for your answer' },
  stuck: { title: 'Agent is stuck', hint: 'Session hit an error or blocker' },
  waiting_for_you: { title: 'Waiting for you', hint: 'Paused on permission or next steps' },
  tell_urgent: { title: 'Urgent update', hint: 'High-priority message from a script or agent' },
  done: { title: 'Session finished', hint: 'Completed a turn or task' },
  tell_normal: { title: 'Routine update', hint: 'Normal informational tell' },
};

/** Resolves how an open surface (phone/web vs desktop) should present a given event. */
export function resolveAlertStyle(
  prefs: AgentPrefs,
  eventType: WebhookEventType,
  surface: 'in_app' | 'desktop',
): InAppMode | DesktopMode {
  const override = prefs.event_rules?.[eventType]?.style ?? 'default';
  if (override !== 'default') {
    if (surface === 'in_app' && override === 'os_toast') return 'chime';
    if (surface === 'desktop' && override === 'silent') return 'card';
    return override as InAppMode | DesktopMode;
  }
  return surface === 'desktop' ? prefs.desktop_mode : prefs.in_app_mode;
}

/**
 * A change to one event rule, as it is sent to the hub: the field being
 * changed and nothing else. The hub lays it over the rules it holds at that
 * moment, so a change made a moment ago to another field, or to another
 * rule, here or on another screen, is not put back by this one.
 */
export function eventRuleChange(event: WebhookEventType, change: Partial<EventRule>): AgentPrefsPatch {
  return { event_rules: { [event]: change } };
}

/** The style after the one a rule has, in the order a tap steps through them. */
export function nextEventStyle(style: EventStyleOverride): EventStyleOverride {
  return EVENT_STYLE_OVERRIDES[(EVENT_STYLE_OVERRIDES.indexOf(style) + 1) % EVENT_STYLE_OVERRIDES.length]!;
}

export interface SessionSummaryPill {
  liveCount: number;
  waitingCount: number;
  stuckCount: number;
  tone: 'none' | 'ok' | 'warn' | 'alert';
  label: string;
}

export function summarizeSessions(sessions: readonly AgentSession[], asks: readonly AgentAsk[]): SessionSummaryPill {
  const waitingAsks = asks.filter((a) => a.status === 'waiting');
  const stuckCount = sessions.filter((s) => s.state === 'stuck').length;
  const waitingSessions = sessions.filter((s) => s.state === 'waiting_for_you').length;
  const waitingCount = Math.max(waitingAsks.length, waitingSessions);
  const liveCount = sessions.filter((s) => s.state === 'working').length;

  if (stuckCount > 0) {
    return {
      liveCount,
      waitingCount,
      stuckCount,
      tone: 'alert',
      label: waitingCount > 0 ? `${stuckCount} stuck · ${waitingCount} waiting` : `${stuckCount} stuck`,
    };
  }
  if (waitingCount > 0) {
    return {
      liveCount,
      waitingCount,
      stuckCount: 0,
      tone: 'warn',
      label: liveCount > 0 ? `${waitingCount} waiting · ${liveCount} live` : `${waitingCount} waiting`,
    };
  }
  if (liveCount > 0) {
    return { liveCount, waitingCount: 0, stuckCount: 0, tone: 'ok', label: `${liveCount} live` };
  }
  if (sessions.length > 0) {
    return { liveCount: 0, waitingCount: 0, stuckCount: 0, tone: 'ok', label: `${sessions.length} recent` };
  }
  return { liveCount: 0, waitingCount: 0, stuckCount: 0, tone: 'none', label: '' };
}

/** Short status word for a message sent to a PC session. */
export function taskStatusLabel(status: AgentTask['status']): string {
  switch (status) {
    case 'queued':
      return 'Sent';
    case 'claimed':
      return 'Working…';
    case 'done':
      return 'Replied';
    case 'failed':
      return 'Failed';
    case 'expired':
      return 'Not picked up';
  }
}

export type SessionTimelineItem =
  | { kind: 'sent'; id: string; at: number; task: AgentTask }
  | { kind: 'update'; id: string; at: number; event: AgentEvent };

/**
 * Everything one PC session said and was sent, oldest first, for the
 * per-session view: messages the user sent to it (with live status) and the
 * updates/replies it posted. A task's own reply is shown on the task, so the
 * matching `task-done` update is not repeated.
 */
export function sessionTimeline(
  sessionId: string,
  events: readonly AgentEvent[],
  tasks: readonly AgentTask[],
  limit = 12,
): SessionTimelineItem[] {
  const sent = tasks.filter((t) => t.target_session_id === sessionId);
  const replies = new Set(sent.filter((t) => t.result_text).map((t) => t.result_text.trim()));
  const items: SessionTimelineItem[] = [
    ...sent.map((task) => ({ kind: 'sent' as const, id: task.task_id, at: task.created_at, task })),
    ...events
      .filter((ev) => ev.session_id === sessionId && !replies.has(ev.text.trim()))
      .map((event) => ({ kind: 'update' as const, id: event.id, at: event.created_at, event })),
  ];
  items.sort((a, b) => a.at - b.at);
  return items.slice(-limit);
}

/** Display name for a session row: label, else agent + project. */
export function sessionTitle(session: Pick<AgentSession, 'label' | 'agent' | 'project'>): string {
  const base = session.label || session.agent;
  return session.project && !base.includes(session.project) ? `${base} · ${session.project}` : base;
}

/** Formats relative time ("just now", "2m ago", "1h ago"). */
export function ageLabel(timestampMs: number, nowMs = Date.now()): string {
  const secs = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (secs < 45) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ago`;
}

export const DEFAULT_DESKTOP_DOWNLOAD_URL =
  (typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_DESKTOP_DOWNLOAD_URL?.trim()) ||
  'https://heysimp.ai/download';

export interface SetupSnippets {
  prompt: string;
  mcp: string;
  claudeHooks: string;
  cli: string;
  skill: string;
}

export function buildSnippets(hubUrl: string, desktopDownloadUrl = DEFAULT_DESKTOP_DOWNLOAD_URL): SetupSnippets {
  const cleanUrl = (hubUrl || 'https://agent.heysimp.ai').replace(/\/+$/, '');
  return {
    prompt: `Connect to HeySimp at ${cleanUrl}`,
    mcp: JSON.stringify(
      {
        mcpServers: {
          heysimp: {
            command: 'node',
            args: ['<your home folder>/.config/heysimp/heysimp.mjs', 'mcp'],
            env: {
              HEYSIMP_AGENT_URL: cleanUrl,
              HEYSIMP_AGENT_TOKEN: '${HEYSIMP_AGENT_TOKEN}',
              HEYSIMP_AGENT_NAME: 'antigravity',
            },
          },
        },
      },
      null,
      2,
    ),
    claudeHooks: JSON.stringify(
      {
        hooks: {
          PermissionRequest: [
            {
              hooks: [
                {
                  type: 'command',
                  command: 'node ~/.config/heysimp/heysimp.mjs hook claude-code permission',
                },
              ],
            },
          ],
          Notification: [
            {
              hooks: [
                {
                  type: 'command',
                  command: 'node ~/.config/heysimp/heysimp.mjs hook claude-code notification',
                },
              ],
            },
          ],
          Stop: [
            {
              hooks: [
                {
                  type: 'command',
                  command: 'node ~/.config/heysimp/heysimp.mjs hook claude-code stop',
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    ),
    cli: [
      `export HEYSIMP_AGENT_URL="${cleanUrl}"`,
      `export HEYSIMP_AGENT_TOKEN="<paste your hsa_ token>"`,
      '',
      `# Send a quick test notification (works anywhere with curl, zero install):`,
      `curl -sS -X POST "${cleanUrl}/v1/agent/tell" \\`,
      `  -H "Authorization: Bearer $HEYSIMP_AGENT_TOKEN" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -d '{"text":"Connected from my terminal!","urgency":"normal","key":"hello-1"}'`,
    ].join('\n'),
    skill: [
      `Connect to my HeySimp Universal Agent Hub at ${cleanUrl} (full skill: ${cleanUrl}/SKILL.md) with Bearer $HEYSIMP_AGENT_TOKEN.`,
      `- Call POST /v1/agent/status when starting, stuck, waiting_for_you, or done.`,
      `- Call POST /v1/agent/tell with a dedup key for noteworthy updates.`,
      `- Call POST /v1/agent/ask with 2-3 short choices when you need my decision.`,
      `- Optional: ask me once if I also want the HeySimp Desktop Overlay on my computer for live screen alerts and click-to-reply cards (${desktopDownloadUrl}); I sign in there with the same account.`,
      `- Never write $HEYSIMP_AGENT_TOKEN into files or logs.`,
    ].join('\n'),
  };
}

/**
 * The hub answered a request with a refusal. `message` is what the screens
 * show, as it always was: the hub's word for it (`not_invited`), with the
 * reason after a colon when it gave one (`limit_reached: too_many_tokens`).
 * Code decides on `status`, `detail` and `reason` instead of reading the text.
 */
export class HubError extends Error {
  /** The HTTP status the hub answered with. */
  readonly status: number;
  /** The hub's word for the refusal (`unauthorized`, `not_invited`, `rate_limited`, …); '' if it sent none. */
  readonly detail: string;
  /** What exactly was refused (`desktop_reply_disabled`, `too_many_tokens`, …), when the hub said. */
  readonly reason: string | null;

  constructor(message: string, status: number, detail: string, reason: string | null) {
    super(message);
    this.status = status;
    this.detail = detail;
    this.reason = reason;
  }
}

/**
 * Whether the hub turned this account away: not signed in for it (401) or
 * not on the invite list (403). Asking again gets the same answer, so the app
 * pauses its background reloads and its socket (lib/hubSession.ts says for
 * how long). Anything else (the hub out of reach, a busy minute, a server
 * error) is worth another try.
 *
 * A 403 `forbidden_scope` is not this: the account is fine, and one thing it
 * asked for is switched off (a reply from the desktop, say).
 */
export function isTurnedAway(err: unknown): boolean {
  if (!(err instanceof HubError)) return false;
  return err.status === 401 || (err.status === 403 && err.detail !== 'forbidden_scope');
}

/**
 * Whether the hub refused an answer because it came from the desktop while
 * "Desktop can reply" is switched off in the app's alert settings (403
 * `forbidden_scope`, reason `desktop_reply_disabled`). The ask is still
 * waiting, for the phone to answer.
 */
export function isDesktopReplyOff(err: unknown): boolean {
  return err instanceof HubError && err.reason === 'desktop_reply_disabled';
}

export class AgentHubApi {
  readonly baseUrl: string;
  private readonly getToken: () => Promise<string | null>;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: { baseUrl: string; getToken: () => Promise<string | null>; fetchImpl?: typeof fetch }) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.getToken = opts.getToken;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async req<T>(path: string, init: RequestInit = {}): Promise<T> {
    const jwt = await this.getToken();
    if (!jwt) throw new Error('Not signed in');
    const headers: Record<string, string> = {
      authorization: `Bearer ${jwt}`,
      accept: 'application/json',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    };
    const runFetch = this.fetchImpl;
    const res = await runFetch(`${this.baseUrl}${path}`, { ...init, headers });
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let data: Record<string, unknown> = {};
    if (text) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        if (!res.ok) throw new HubError(`Hub error (${res.status})`, res.status, 'upstream', null);
        throw new HubError('Invalid response from hub', res.status, 'invalid_json', null);
      }
    }
    if (!res.ok) {
      const reason = typeof data.reason === 'string' ? data.reason : null;
      throw new HubError(
        reason !== null ? `${data.detail}: ${reason}` : String(data.detail ?? res.status),
        res.status,
        typeof data.detail === 'string' ? data.detail : '',
        reason,
      );
    }
    return data as T;
  }

  /** Fetch the lists and their shared revision in one snapshot. */
  getState = (events: number = MAX_EVENTS) => this.req<HubSnapshot>(`/v1/state?events=${events}`);
  /** Answers with the revision of its leaving; a hub from before revisions answers with nothing. */
  dismissSession = (sessionId: string) =>
    this.req<SessionRemoved | undefined>(`/v1/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  replyAsk = (askId: string, answer: string, via: 'app' | 'voice' | 'desktop' = 'app') =>
    this.req<AnsweredAsk>(`/v1/asks/${encodeURIComponent(askId)}/reply`, {
      method: 'POST',
      body: JSON.stringify({ answer, via }),
    });
  /**
   * May this device say this news from their computer (lib/pcRelay.ts)? Only
   * the first device to ask is told yes, so the phone and the desktop never
   * both say it. A hub too old to know answers not_found: then yes.
   */
  claimRelay = async (key: string, device: string): Promise<boolean> => {
    try {
      return (await this.req<RelayClaim>('/v1/relays/claim', { method: 'POST', body: JSON.stringify({ key, device }) })).mine !== false;
    } catch (err) {
      if (err instanceof Error && err.message === 'not_found') return true;
      throw err;
    }
  };
  /** `client_id`: the sender's own id for the request; the hub makes one task for it however often it is sent. */
  createTask = (input: { instruction: string; target_agent?: string; target_session_id?: string; client_id?: string }) =>
    this.req<QueuedTask>('/v1/tasks', { method: 'POST', body: JSON.stringify(input) });
  getTokens = () => this.req<{ tokens: AgentTokenInfo[] }>('/v1/tokens').then((r) => r.tokens);
  createToken = (label: string, scopes?: string[]) =>
    this.req<CreatedToken>('/v1/tokens', {
      method: 'POST',
      body: JSON.stringify({ label, ...(scopes ? { scopes } : {}) }),
    });
  createAgentSetupCode = (label?: string) =>
    this.req<SetupCode>('/v1/tokens/setup-code', {
      method: 'POST',
      body: JSON.stringify(label ? { label } : {}),
    });
  lookupDeviceAuth = (code: string) =>
    this.req<DeviceAuthLookup>(`/v1/device-auth/lookup?code=${encodeURIComponent(code)}`);
  approveDeviceAuth = (code: string, label?: string) =>
    this.req<DeviceAuthApproved>('/v1/device-auth/approve', {
      method: 'POST',
      body: JSON.stringify({ code, ...(label ? { label } : {}) }),
    });
  denyDeviceAuth = (code: string) =>
    this.req<DeviceAuthDenied>('/v1/device-auth/deny', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  revokeToken = (id: string) => this.req<void>(`/v1/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
  getWebhooks = () => this.req<{ webhooks: WebhookInfo[] }>('/v1/webhooks').then((r) => r.webhooks);
  createWebhook = (input: Record<string, unknown>) =>
    this.req<WebhookInfo>('/v1/webhooks', { method: 'POST', body: JSON.stringify(input) });
  deleteWebhook = (id: string) => this.req<void>(`/v1/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' });
  testWebhook = (id: string) =>
    this.req<WebhookTested>(`/v1/webhooks/${encodeURIComponent(id)}/test`, { method: 'POST', body: '{}' });
  registerPushDevice = (platform: PushPlatform, push_token: string, label = '') =>
    this.req<PushDevice>('/v1/push/devices', {
      method: 'POST',
      body: JSON.stringify({ platform, push_token, label }),
    });
  patchPrefs = (patch: AgentPrefsPatch) =>
    this.req<AgentPrefs>('/v1/prefs', { method: 'PATCH', body: JSON.stringify(patch) });
}
