/**
 * The avatar builder's requests as plain data: where each one goes on the
 * Worker (`/v1/pro2d/*`), with what body, and how long it may take. Sent by
 * `lib/pro2dApi.ts`, which reads the answers.
 *
 * Every request ends (lib/pro2dTimeout.ts): one a picture may go with (a new
 * avatar, a tweak, an expression, an answer) within PRO2D_UPLOAD_TIMEOUT_MS,
 * anything else within PRO2D_TIMEOUT_MS.
 *
 * Pure, so it is tested without a phone: the Worker's client is handed in.
 */
import type { AvatarTuning } from '../avatar/tuning.ts';
import { copyBody, editBody, expressionBody, type Pro2dPicture, replyBody, tuningBody } from './pro2d.ts';
import { PRO2D_TIMEOUT_MS, PRO2D_UPLOAD_TIMEOUT_MS, type Timers, withTimeout } from './pro2dTimeout.ts';

export interface Pro2dRequest {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  body?: unknown;
  /** Stopped, as not sent, when it has taken this long. */
  ms: number;
}

/** A slug, job id or hash as one path segment. */
const segment = (value: string) => encodeURIComponent(value);

const get = (path: string): Pro2dRequest => ({ method: 'GET', path, ms: PRO2D_TIMEOUT_MS });
const post = (path: string, body: unknown): Pro2dRequest => ({ method: 'POST', path, body, ms: PRO2D_TIMEOUT_MS });
const upload = (path: string, body: unknown): Pro2dRequest => ({ method: 'POST', path, body, ms: PRO2D_UPLOAD_TIMEOUT_MS });

export const pro2dRequests = {
  /** The avatars on offer: their own first, then the shared starters. */
  listAvatars: (): Pro2dRequest => get('/v1/pro2d/avatars'),
  /** Resolve a saved face without fetching every character's version history. */
  getAvatar: (slug: string): Pro2dRequest => get(`/v1/pro2d/avatars/${segment(slug)}/versions`),
  /** Upload a photo (base64) to queue a new avatar. */
  createJob: (body: { image: string; mime: string; name?: string }): Pro2dRequest =>
    upload('/v1/pro2d/jobs', { image: body.image, mime: body.mime, name: body.name ?? '' }),
  /** Their newest builds, newest first. */
  listJobs: (): Pro2dRequest => get('/v1/pro2d/jobs'),
  /** One build's stage and progress. */
  getJob: (jobId: string): Pro2dRequest => get(`/v1/pro2d/jobs/${segment(jobId)}`),
  /** Switch one of their avatars to an earlier version. */
  checkout: (slug: string, assetHash: string): Pro2dRequest =>
    post(`/v1/pro2d/avatars/${segment(slug)}/checkout`, { asset_hash: assetHash }),
  /** Queue a tweak in plain words, with a reference picture if they chose one. */
  edit: (
    slug: string,
    body: { prompt: string; parentHash?: string | null; picture?: Pro2dPicture | null },
  ): Pro2dRequest =>
    upload(`/v1/pro2d/avatars/${segment(slug)}/edits`, editBody(body.prompt, body.parentHash ?? null, body.picture)),
  /** Queue a new expression, or one made again (`replaceId`), with a reference picture if they chose one. */
  expression: (
    slug: string,
    body: { label: string; description: string; picture?: Pro2dPicture | null; replaceId?: string | null },
  ): Pro2dRequest =>
    upload(
      `/v1/pro2d/avatars/${segment(slug)}/expressions`,
      expressionBody(body.label, body.description, body.picture, body.replaceId),
    ),
  /** Queue taking one of their avatar's extra expressions away. */
  removeExpression: (slug: string, id: string): Pro2dRequest =>
    post(`/v1/pro2d/avatars/${segment(slug)}/expressions/${segment(id)}/remove`, {}),
  /** "Make it mine": queue a copy as one of their own, under `name` or the avatar's. */
  copy: (slug: string, name: string | null = null): Pro2dRequest =>
    post(`/v1/pro2d/avatars/${segment(slug)}/copy`, copyBody(name)),
  /** Their own face for an avatar's feelings. */
  getTuning: (slug: string): Pro2dRequest => get(`/v1/pro2d/avatars/${segment(slug)}/tuning`),
  /** Keep the whole tuning for an avatar ({} clears it). */
  putTuning: (slug: string, tuning: AvatarTuning): Pro2dRequest => ({
    method: 'PUT',
    path: `/v1/pro2d/avatars/${segment(slug)}/tuning`,
    body: tuningBody(tuning),
    ms: PRO2D_TIMEOUT_MS,
  }),
  /** Answer a build that stopped to ask something; a picture may go with it. */
  reply: (jobId: string, answer: string, picture: Pro2dPicture | null = null): Pro2dRequest =>
    upload(`/v1/pro2d/jobs/${segment(jobId)}/reply`, replyBody(answer, picture)),
};

/** The Worker's client, as far as the builder's requests go. */
export interface Pro2dSender {
  pro2d: (method: Pro2dRequest['method'], path: string, body?: unknown, signal?: AbortSignal) => Promise<unknown>;
}

/**
 * One request, stopped if it takes too long. Every one goes through here, so
 * none can leave a form waiting for good.
 */
export function sendPro2d(
  client: Pro2dSender,
  request: Pro2dRequest,
  signal?: AbortSignal,
  timers?: Timers,
): Promise<unknown> {
  return withTimeout((stop) => client.pro2d(request.method, request.path, request.body, stop), request.ms, signal, timers);
}
