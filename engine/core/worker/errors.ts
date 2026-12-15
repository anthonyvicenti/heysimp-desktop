/**
 * What the Worker refuses with, as typed errors the app can tell apart. The
 * Worker answers `{"detail": str}` with these statuses (the system 1
 * contract): 401 unauthorized, 403 not_invited, 429 daily_limit or
 * rate_limited (with Retry-After), 400 bad_request, 404 not_found, 502
 * upstream.
 *
 * Two more are the app's own: `network` (the Worker could not be reached) and
 * `cut` (a reply's stream stopped before its end).
 *
 * The avatar builder's routes (`/v1/pro2d/*`) add three, and a `reason` in
 * the body: 429 `avatar_limit` (reason `creates` or `edits`, Retry-After to
 * their midnight), 403 `shared_avatar` (a shared starter cannot be tweaked or
 * switched to another version), 409 `not_waiting` (an answer to a build that
 * asked nothing); and 400 `bad_request` with the field at fault as `reason`.
 * A picture the builder would not take is 400 `image_size` (kind
 * `bad_request`, `reason` `image_size`, its size and rules in `picture`).
 */

/**
 * A picture the builder would refuse, as the Worker said it: 400
 * `{"detail": "image_size", "reason": "too_small"|"aspect", "width", "height",
 * "failed": [every rule failed], "min_side"}`, and for a new avatar's photo
 * also `raw_width`, `raw_height` (as sent; `width`/`height` are the size
 * judged, padded when it was).
 */
export interface PictureRefusal {
  /** The picture as the person sent it (as judged, when the Worker did not say). */
  width: number;
  height: number;
  /** The first rule broken (`too_small`, `aspect`, ...): `reason`, else `failed[0]`. */
  rule: string | null;
  /** Every rule broken, in the Worker's order. */
  failed: string[];
  /** The shorter side wanted (512 for a photo; less for a reference picture). */
  minSide: number | null;
}

const RULE = /^[a-z_.]{1,40}$/i;

function pixels(value: unknown): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= 100_000 ? n : null;
}

/** The size and rules from an `image_size` refusal, when it has a sensible width and height. */
export function pictureRefusalFrom(body: unknown): PictureRefusal | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const rawWidth = pixels(b.raw_width);
  const rawHeight = pixels(b.raw_height);
  const width = rawWidth && rawHeight ? rawWidth : pixels(b.width);
  const height = rawWidth && rawHeight ? rawHeight : pixels(b.height);
  if (!width || !height) return null;
  const failed = Array.isArray(b.failed)
    ? b.failed.filter((rule): rule is string => typeof rule === 'string' && RULE.test(rule)).slice(0, 8)
    : [];
  const reason = typeof b.reason === 'string' && RULE.test(b.reason) ? b.reason : null;
  return { width, height, rule: reason ?? failed[0] ?? null, failed, minSide: pixels(b.min_side) };
}

export type WorkerErrorKind =
  | 'unauthorized'
  | 'not_invited'
  | 'daily_limit'
  | 'rate_limited'
  | 'bad_request'
  | 'not_found'
  | 'upstream'
  | 'avatar_limit'
  | 'shared_avatar'
  | 'not_waiting'
  | 'network'
  | 'cut';

export class WorkerError extends Error {
  readonly kind: WorkerErrorKind;
  /** The HTTP status, or 0 when none came back. */
  readonly status: number;
  /** Seconds to wait before trying again, when the Worker said (429s). */
  readonly retryAfterSeconds: number | null;
  /** When the day's cap lifts (the person's midnight), for `daily_limit`. */
  readonly retryAt: Date | null;
  /** The body's `reason`, when the Worker gave one: the field at fault, or which limit. */
  readonly reason: string | null;
  /** A picture the builder would not take (`image_size`): its size, and the rule it broke. */
  readonly picture: PictureRefusal | null;

  constructor(
    kind: WorkerErrorKind,
    message: string,
    options: {
      status?: number;
      retryAfterSeconds?: number | null;
      now?: Date;
      reason?: string | null;
      picture?: PictureRefusal | null;
    } = {},
  ) {
    super(message);
    this.name = 'WorkerError';
    this.kind = kind;
    this.status = options.status ?? 0;
    this.reason = options.reason ?? null;
    this.picture = options.picture ?? null;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
    this.retryAt =
      this.retryAfterSeconds !== null
        ? new Date((options.now ?? new Date()).getTime() + this.retryAfterSeconds * 1000)
        : null;
  }
}

/** True for an error from an AbortSignal: the caller stopped it, nothing failed. */
export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** The error an aborted request ends with, the same shape fetch uses. */
export function abortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

const KNOWN_DETAILS = new Set<WorkerErrorKind>([
  'unauthorized',
  'not_invited',
  'daily_limit',
  'rate_limited',
  'bad_request',
  'not_found',
  'upstream',
  'avatar_limit',
  'shared_avatar',
  'not_waiting',
]);

const BY_STATUS: Record<number, WorkerErrorKind> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'not_invited',
  404: 'not_found',
  429: 'rate_limited',
};

/** Seconds from a Retry-After header: a number, or an HTTP date. Null when absent or unreadable. */
export function retryAfterSeconds(header: string | null, now: Date = new Date()): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.ceil((at - now.getTime()) / 1000));
}

/**
 * The typed error for a refused response. `detail` is the body's `detail`
 * when it is one the contract names; otherwise the status decides (a 5xx is
 * `upstream`).
 */
export function errorFor(
  status: number,
  detail: unknown,
  retryAfter: string | null,
  now: Date = new Date(),
  reason: unknown = null,
  body: unknown = null,
): WorkerError {
  let kind: WorkerErrorKind;
  if (typeof detail === 'string' && KNOWN_DETAILS.has(detail as WorkerErrorKind)) {
    kind = detail as WorkerErrorKind;
  } else {
    kind = BY_STATUS[status] ?? 'upstream';
  }
  // Sizes and kinds only: never what was asked. A reason is a short field name or limit.
  let said = typeof reason === 'string' && /^[a-z_.]{1,40}$/.test(reason) ? reason : null;
  // A picture the builder would not take: 400 `image_size`, its rule as the
  // body's `reason` (kept in `picture.rule`; `reason` here says `image_size`).
  const picture = detail === 'image_size' || said === 'image_size' ? pictureRefusalFrom(body) : null;
  if (detail === 'image_size') said = 'image_size';
  return new WorkerError(kind, `the Worker refused (${status} ${kind}${said ? ` ${said}` : ''})`, {
    status,
    retryAfterSeconds: retryAfterSeconds(retryAfter, now),
    now,
    reason: said,
    picture,
  });
}
