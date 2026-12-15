/**
 * Client-side shapes and parsers for Pro2D avatar bundles, versions, and rigging/edit jobs,
 * served by the Worker (`/v1/pro2d/*`, the requests are in `lib/pro2dApi.ts`); what a
 * refusal of theirs is called; and which controls an avatar offers.
 *
 * Pure, so it is tested without a phone.
 */
import {
  type AvatarTuning,
  type BodyTuning,
  cleanBody,
  cleanTuning,
  type FaceTuning,
} from '../avatar/tuning.ts';
import { WorkerError } from '../core/worker/errors.ts';
import {
  failedBuildWords,
  failedCreateWords,
  type PickedPicture,
  photoNote,
  PICTURE_NOT_MADE,
  PICTURE_REDRAW_NOTE,
  refusedPictureWords,
} from './pictureCheck.ts';
import { wordsFor } from './problems.ts';
import { uploadWordsFor } from './pro2dTimeout.ts';

export interface Pro2dVersion {
  version: number;
  assetHash: string;
  parentHash: string | null;
  prompt: string;
  editType: 'initial' | 'edit';
  modelPath: string;
  textureCount: number;
  createdAt: string;
}

export interface Pro2dAvatarBundle {
  slug: string;
  name: string;
  assetHash: string;
  activeVersion: number;
  modelPath: string;
  textureCount: number;
  owned: boolean;
  updatedAt: string;
  versions: Pro2dVersion[];
}

export type Pro2dJobStatus = 'queued' | 'running' | 'needs_input' | 'ready' | 'failed';

export interface Pro2dQuestion {
  text: string;
  options: string[];
}

export type Pro2dJobType = 'create' | 'edit' | 'expression' | 'expression_remove' | 'copy';
const JOB_TYPES: readonly Pro2dJobType[] = ['create', 'edit', 'expression', 'expression_remove', 'copy'];

export interface Pro2dJob {
  jobId: string;
  jobType: Pro2dJobType;
  slug: string;
  name: string;
  status: Pro2dJobStatus;
  stage: string;
  progressPct: number;
  message: string;
  editPrompt: string | null;
  parentHash: string | null;
  question: Pro2dQuestion | null;
  assetHash: string | null;
  modelPath: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  /** A tweak or a new expression: a reference picture goes with it. */
  hasImage: boolean;
  /** A new expression's name and what it should look like. Null on other jobs. */
  expressionLabel: string | null;
  expressionDescription: string | null;
  /** An expression job: the one redone (null: a new one). A removal: the one removed. */
  expressionId: string | null;
  /** A copy ("make it mine"): the avatar copied, and its version when asked. */
  sourceSlug: string | null;
  sourceHash: string | null;
  /**
   * A new avatar whose picture is outside the builder's size or shape rules:
   * it is redrawn in a standard pose first (`will_redraw`, with the rules in
   * `redraw_reasons`). Missing on older answers: false and none.
   */
  willRedraw?: boolean;
  redrawReasons?: string[];
}

/** A reference picture sent with a tweak, a new expression or an answer, as the picker reads it. */
export interface Pro2dPicture {
  base64: string;
  mime: string;
}

/** A new expression's name: one line, at most this long. Its description: this long. */
export const EXPRESSION_LABEL_MAX = 40;
export const EXPRESSION_DESCRIPTION_MIN = 2;
export const EXPRESSION_DESCRIPTION_MAX = 600;

/** A name as the Worker will take it: one line, control characters to spaces, runs of space to one. */
export function oneLine(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** What is wrong with a new expression as written, in a few words; null when it can go. */
export function expressionProblem(label: string, description: string): string | null {
  const name = oneLine(label);
  if (!name) return 'Give it a name.';
  if (name.length > EXPRESSION_LABEL_MAX) return `Keep the name to ${EXPRESSION_LABEL_MAX} characters.`;
  const said = description.trim();
  if (said.length < EXPRESSION_DESCRIPTION_MIN) return 'Say what the face should do.';
  if (said.length > EXPRESSION_DESCRIPTION_MAX) {
    return `Keep the description to ${EXPRESSION_DESCRIPTION_MAX} characters.`;
  }
  return null;
}

/** A picture's fields in a request body, or none. */
function withPicture(picture: Pro2dPicture | null | undefined): { image?: string; mime?: string } {
  return picture ? { image: picture.base64, mime: picture.mime.slice(0, 64) } : {};
}

/** `POST /v1/pro2d/avatars/{slug}/edits`. */
export function editBody(prompt: string, parentHash: string | null, picture?: Pro2dPicture | null) {
  return { prompt, parent_hash: parentHash, ...withPicture(picture) };
}

/** `POST /v1/pro2d/avatars/{slug}/expressions`. */
export function expressionBody(
  label: string,
  description: string,
  picture?: Pro2dPicture | null,
  replaceId?: string | null,
) {
  return {
    label: oneLine(label),
    description: description.trim(),
    ...(replaceId ? { replace_id: replaceId } : {}),
    ...withPicture(picture),
  };
}

/** A copy's name: one line, at most this long (none: the avatar's own). */
export const COPY_NAME_MAX = 60;

/** `POST /v1/pro2d/avatars/{slug}/copy`: a name if they gave one, else the Worker uses the avatar's. */
export function copyBody(name?: string | null): { name?: string } {
  const given = oneLine(name ?? '').slice(0, COPY_NAME_MAX);
  return given ? { name: given } : {};
}

/** What a copy of a starter says before it is pressed: it is one of the day's new avatars. */
export const MAKE_IT_MINE_COST = "Uses one of today's new avatars.";

/**
 * A copy of a shared starter, as one of their own to change: its own row,
 * apart from which avatar a character wears (that is "Use this one").
 */
/** The card at the top of the Avatar page: change the avatar shown (or, on a starter, make it theirs first). */
export function changeTitle(avatarName: string): string {
  return `Change ${avatarName}`;
}
export const TWEAK_PLACEHOLDER = 'Describe a change, e.g. shorter hair, red eyes, brows over the bangs';
export const CUSTOMIZE_TITLE = 'Customize this avatar';
export const CUSTOMIZE_DETAIL = 'Starters are shared. Make your own copy to change its look and expressions.';

/** A new avatar's name: one line, at most this long (the Worker's MAX_NAME_CHARS). */
export const NEW_AVATAR_NAME_MAX = 60;

/** What making one from a picture says before a picture is picked: what works, its limits, its cost. */
export const NEW_AVATAR_LIMITS =
  "PNG, JPEG or WebP, up to 15 MB. Uses one of today's new avatars, and takes a few hours.";

/** `POST /v1/pro2d/jobs/{id}/reply`. */
export function replyBody(answer: string, picture?: Pro2dPicture | null) {
  return { answer, ...withPicture(picture) };
}

// --- what each form on the Avatar page sends ---------------------------------------------------
//
// Each is null when nothing may be sent (whatever the page shows), and names
// the line its failure is said with when the Worker gives no better one.

/** The avatar a form is filled in for, as far as sending needs it. */
type FormAvatar = Pick<Pro2dAvatarBundle, 'slug' | 'owned' | 'assetHash'>;

/** A tweak: only to an avatar of their own, and only with something said. A new version is made from the one shown. */
export function tweakSubmit<P extends Pro2dPicture>(
  avatar: FormAvatar | null,
  text: string,
  picture: P | null,
): { slug: string; body: { prompt: string; parentHash: string; picture: P | null }; fallback: string } | null {
  const prompt = text.trim();
  if (!avatar || !avatar.owned || !prompt) return null;
  return {
    slug: avatar.slug,
    body: { prompt, parentHash: avatar.assetHash, picture },
    fallback: 'Could not submit tweak request.',
  };
}

/**
 * A new expression, or one redone (sent with the id it replaces): only for an
 * avatar of their own. `problem`: what is wrong with it as written, said and not sent.
 */
export function expressionSubmit<P extends Pro2dPicture>(
  avatar: FormAvatar | null,
  written: { label: string; description: string; picture: P | null; redo: { id: string } | null },
):
  | { problem: string }
  | {
      problem: null;
      slug: string;
      body: { label: string; description: string; picture: P | null; replaceId: string | null };
      fallback: string;
    }
  | null {
  if (!avatar || !avatar.owned) return null;
  const problem = expressionProblem(written.label, written.description);
  if (problem) return { problem };
  return {
    problem: null,
    slug: avatar.slug,
    body: {
      label: written.label,
      description: written.description,
      picture: written.picture,
      replaceId: written.redo?.id ?? null,
    },
    fallback: written.redo
      ? 'Could not redo that expression. Try again.'
      : 'Could not add that expression. Try again.',
  };
}

/** Taking an expression away: only from an avatar of their own, and only the one asked about. */
export function removalSubmit(
  avatar: FormAvatar | null,
  removing: { id: string } | null,
): { slug: string; id: string; fallback: string } | null {
  if (!avatar || !avatar.owned || !removing) return null;
  return { slug: avatar.slug, id: removing.id, fallback: 'Could not remove that expression. Try again.' };
}

/** "Make my own copy": only of an avatar that is not theirs, under the name typed (none: the avatar's). */
export function copySubmit(
  avatar: FormAvatar | null,
  name: string,
): { slug: string; name: string | null; fallback: string } | null {
  if (!avatar || avatar.owned) return null;
  return { slug: avatar.slug, name: name.trim() || null, fallback: 'Could not copy that avatar. Try again.' };
}

/** An answer to the build shown: only with something said (an option tapped, or what was typed). */
export function replySubmit<P extends Pro2dPicture>(
  job: Pick<Pro2dJob, 'jobId'> | null,
  answer: string,
  picture: P | null,
): { jobId: string; answer: string; picture: P | null; fallback: string } | null {
  const text = answer.trim();
  if (!job || !text) return null;
  return { jobId: job.jobId, answer: text, picture, fallback: 'Could not send answer.' };
}

/** How a build is named in the list: its avatar, and what kind of build it is. */
export function jobLabel(
  job: Pick<Pro2dJob, 'jobType' | 'name' | 'slug' | 'expressionLabel'> &
    Partial<Pick<Pro2dJob, 'expressionId' | 'editPrompt' | 'sourceSlug'>>,
): string {
  const who = job.name || job.slug;
  const what = job.expressionLabel ?? job.expressionId ?? 'new';
  switch (job.jobType) {
    case 'expression':
      return job.expressionId ? `${who} · Expression redone: ${what}` : `${who} · Expression: ${what}`;
    case 'expression_remove':
      return `${who} · Expression removed: ${what}`;
    case 'edit':
      return `${who} · Tweak`;
    case 'copy': {
      // "Copied from Tohru" is the Worker's own prompt for it.
      const copied = /^Copied from (.+)$/.exec(job.editPrompt ?? '')?.[1]?.trim() || job.sourceSlug || who;
      return copied === who ? `Copy of ${copied}` : `Copy of ${copied} · ${who}`;
    }
    default:
      return who;
  }
}

/** A job still going: waiting, being made, or stopped on a question. */
function inFlight(job: Pick<Pro2dJob, 'status'>): boolean {
  return job.status === 'queued' || job.status === 'running' || job.status === 'needs_input';
}

/**
 * One new avatar at a time: the new avatar (from a picture, or a copy of a
 * starter) still being made, or null. `jobs` freshest first (the one followed
 * on the page, then the list): the first word on each job is the one kept.
 * Tweaks and expressions on other avatars are not held up by it.
 */
export function newAvatarInProgress(jobs: readonly (Pro2dJob | null | undefined)[]): Pro2dJob | null {
  const seen = new Set<string>();
  for (const job of jobs) {
    if (!job || seen.has(job.jobId)) continue;
    seen.add(job.jobId);
    if ((job.jobType === 'create' || job.jobType === 'copy') && inFlight(job)) return job;
  }
  return null;
}

/**
 * On the Avatar page: the build followed at its top first (its word is the
 * freshest), then the list.
 */
export function newAvatarBusy(followed: Pro2dJob | null, jobs: readonly Pro2dJob[]): Pro2dJob | null {
  return newAvatarInProgress([followed, ...jobs]);
}

/**
 * A build still being worked on: looked at again until it is ready, has
 * failed, or stops on a question (which waits for them, not for the builder).
 */
export function isBuilding(job: Pick<Pro2dJob, 'status'>): boolean {
  return job.status === 'queued' || job.status === 'running';
}

/** How long a finished new avatar (made or failed) is still shown at the top of the Avatar page. */
export const RECENT_BUILD_MS = 3 * 60 * 60 * 1000;

/**
 * The build to show at the top of the Avatar page: one in progress or with a question first,
 * else the newest new avatar that failed or was made in the last RECENT_BUILD_MS and was not
 * dismissed. 9 Dec 2026: a new character's build failed in 26 s and the page showed nothing,
 * because only builds still going were shown, and the note under her is only on the phone that
 * started it.
 */
export function buildToShow(
  jobs: readonly Pro2dJob[],
  now: number,
  dismissed: ReadonlySet<string>,
): Pro2dJob | null {
  const going = jobs.find((j) => j.status === 'needs_input' || j.status === 'queued' || j.status === 'running');
  if (going) return going;
  let best: Pro2dJob | null = null;
  let bestAt = -Infinity;
  for (const job of jobs) {
    if (job.jobType !== 'create' && job.jobType !== 'copy') continue;
    if (job.status !== 'failed' && job.status !== 'ready') continue;
    if (dismissed.has(job.jobId)) continue;
    const at = Date.parse(job.updatedAt);
    if (!Number.isFinite(at) || now - at > RECENT_BUILD_MS || at <= bestAt) continue;
    best = job;
    bestAt = at;
  }
  return best;
}

/** Why a new avatar cannot be started now: the one being made, and how far it has got. */
export function newAvatarBusyWords(job: Pick<Pro2dJob, 'name' | 'slug' | 'status' | 'progressPct'>): string {
  const name = job.name || job.slug || 'Your avatar';
  const pct = Math.max(0, Math.min(99, Math.round(job.progressPct)));
  const state =
    job.status === 'needs_input'
      ? `Your avatar ${name} has a question for you.`
      : job.status === 'running' && pct > 0
        ? `Your avatar ${name} is being made: ${pct}%.`
        : `Your avatar ${name} is waiting its turn.`;
  return `${state} One new avatar at a time: you can make another once it is ready.`;
}

/**
 * What a job says under its name, in plain words (never the builder's own
 * stage or message, which may name its parts): waiting, being made, ready, or
 * why it failed. Null while it waits on a question (the question says it).
 */
export function jobLine(job: Pick<Pro2dJob, 'status' | 'jobType' | 'error' | 'message'> & { willRedraw?: boolean }): string | null {
  switch (job.status) {
    case 'needs_input':
      return null;
    case 'ready':
      return 'Ready.';
    case 'failed':
      return job.jobType === 'create'
        ? failedCreateWords(job.error)
        : `${failedBuildWords(job.error) ?? 'It could not be finished.'} Try again.`;
    case 'queued':
      return job.willRedraw || /redrawn/i.test(job.message)
        ? `Waiting its turn. ${PICTURE_REDRAW_NOTE}`
        : job.jobType === 'create'
          ? 'Waiting its turn. A new model can take a few hours.'
          : 'Waiting its turn. It takes a few minutes.';
    default:
      return job.willRedraw || /redraw/i.test(job.message)
        ? 'Being redrawn in a standard pose first, then made.'
        : job.jobType === 'create'
          ? 'Being made. A new model can take a few hours.'
          : 'Being made. It takes a few minutes.';
  }
}

/** A build's state in the list, in a word or two: how far a running one has got. */
export function jobStatusWord(job: Pick<Pro2dJob, 'status' | 'progressPct'>): string {
  switch (job.status) {
    case 'queued':
      return 'waiting its turn';
    case 'running':
      return `${Math.max(0, Math.min(99, Math.round(job.progressPct)))}%`;
    case 'needs_input':
      return 'has a question';
    default:
      return job.status;
  }
}

/**
 * How often a build in progress is looked at. Every request counts against the
 * Worker's requests a minute (60, all routes together), and a build takes
 * minutes: every 5 s is plenty (it was 3 s against v3).
 */
export const PRO2D_POLL_MS = 5000;

/** The Worker, which serves the bundles (public, no sign-in needed to fetch one). */
const WORKER_URL = (process.env.EXPO_PUBLIC_WORKER_URL ?? '').trim().replace(/\/+$/, '');

/** Turn a server-relative `/v1/pro2d/bundles/.../model.json` path into a full URL on the Worker. */
export function resolvePro2dUrl(
  modelPath: string | null | undefined,
  base: string = WORKER_URL,
): string | null {
  if (!modelPath) return null;
  if (/^https?:\/\//i.test(modelPath)) return modelPath;
  const root = base.trim().replace(/\/+$/, '');
  if (!root) return null;
  const rel = modelPath.startsWith('/') ? modelPath : `/${modelPath}`;
  return `${root}${rel}`;
}

/**
 * What an avatar offers besides being picked for the stage. The shared
 * starters (`owned: false`) are everyone's: they cannot be tweaked, given a new
 * expression or switched to another version (the Worker refuses with
 * `shared_avatar`), so none of that is offered for them.
 */
export function pro2dControls(bundle: Pick<Pro2dAvatarBundle, 'owned' | 'versions'> | null): {
  tweak: boolean;
  addExpression: boolean;
  /** Redo or remove one of its extra expressions. */
  editExpressions: boolean;
  versions: boolean;
  /** Copy it into one of their own ("make it mine"): any avatar they can see but do not own. */
  makeMine: boolean;
  /** Their own face for its feelings: any avatar, starters too (kept per person). */
  tune: boolean;
} {
  if (!bundle) {
    return { tweak: false, addExpression: false, editExpressions: false, versions: false, makeMine: false, tune: false };
  }
  if (!bundle.owned) {
    return { tweak: false, addExpression: false, editExpressions: false, versions: false, makeMine: true, tune: true };
  }
  return {
    tweak: true,
    addExpression: true,
    editExpressions: true,
    versions: bundle.versions.length > 1,
    makeMine: false,
    tune: true,
  };
}

/** The builder's own failure, when nothing more is known. */
export const PRO2D_FAILED = 'Could not reach the 2D avatar service. Try again.';
export const PRO2D_BAD_IMAGE = 'That image could not be used. Try a PNG, JPEG, or WebP portrait.';
export const PRO2D_NO_MORE_AVATARS = "You've made today's avatars. More tomorrow.";
/** Tweaks and new expressions share one daily limit (`avatar_limit`, reason `edits`). */
export const PRO2D_NO_MORE_TWEAKS = "That's all the tweaks and expressions for today. More tomorrow.";
export const PRO2D_SHARED = "The starter avatars can't be changed. Make your own to tweak one.";
export const PRO2D_NOT_WAITING = "That build isn't waiting for an answer any more.";

/** One calm line for a failure of the avatar builder. */
export function pro2dWordsFor(failure: unknown, fallback: string = PRO2D_FAILED): string {
  if (failure instanceof WorkerError) {
    switch (failure.kind) {
      case 'bad_request':
        // A picture the builder would not take (too small, the wrong shape, blank): its
        // size and rule said as the phone's own check says them (lib/pictureCheck.ts).
        if (failure.reason === 'image_size') {
          return (failure.picture && refusedPictureWords(failure.picture)) || PICTURE_NOT_MADE;
        }
        // The photo, or a picture sent with a tweak, an expression or an answer (not a
        // string, not base64, empty or over 15 MB, not PNG, JPEG or WebP, or its type
        // too long): `image`, `image.size`, `image.kind`, `mime` in the contract.
        if (failure.reason && /image|mime/.test(failure.reason)) return PRO2D_BAD_IMAGE;
        return fallback;
      case 'avatar_limit':
        return failure.reason === 'edits' ? PRO2D_NO_MORE_TWEAKS : PRO2D_NO_MORE_AVATARS;
      case 'shared_avatar':
        return PRO2D_SHARED;
      case 'not_waiting':
        return PRO2D_NOT_WAITING;
      case 'upstream':
      case 'not_found':
        return fallback;
      default:
        // Signed out, not invited, too many requests a minute, no connection: as everywhere else.
        return wordsFor(failure, fallback);
    }
  }
  return fallback;
}

/**
 * The same for a request a picture may go with (a new avatar, a tweak, an
 * expression, an answer): one that was not sent says so (lib/pro2dTimeout.ts).
 */
export function pro2dUploadWordsFor(failure: unknown, fallback: string): string {
  return uploadWordsFor(failure, (refusal) => pro2dWordsFor(refusal, fallback));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseVersion(raw: unknown): Pro2dVersion | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const assetHash = asString(rec.asset_hash);
  const modelPath = asString(rec.model_path);
  if (!assetHash || !modelPath) return null;
  return {
    version: typeof rec.version === 'number' ? rec.version : 1,
    assetHash,
    parentHash: asOptionalString(rec.parent_hash),
    prompt: asString(rec.prompt, 'Initial rig'),
    editType: rec.edit_type === 'edit' ? 'edit' : 'initial',
    modelPath,
    textureCount: typeof rec.texture_count === 'number' ? rec.texture_count : 0,
    createdAt: asString(rec.created_at),
  };
}

export function parsePro2dAvatar(raw: unknown): Pro2dAvatarBundle | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const slug = asString(rec.slug);
  const modelPath = asString(rec.model_path);
  const assetHash = asString(rec.asset_hash);
  if (!slug || !modelPath || !assetHash) return null;
  const versions: Pro2dVersion[] = [];
  if (Array.isArray(rec.versions)) {
    for (const item of rec.versions) {
      const parsed = parseVersion(item);
      if (parsed) versions.push(parsed);
    }
  }
  return {
    slug,
    name: asString(rec.name, slug),
    assetHash,
    activeVersion: typeof rec.active_version === 'number' ? rec.active_version : 1,
    modelPath,
    textureCount: typeof rec.texture_count === 'number' ? rec.texture_count : 0,
    owned: Boolean(rec.owned),
    updatedAt: asString(rec.updated_at),
    versions,
  };
}

export function parsePro2dAvatarList(raw: unknown): Pro2dAvatarBundle[] | null {
  const obj = asRecord(raw);
  if (!obj || !Array.isArray(obj.avatars)) return null;
  const out: Pro2dAvatarBundle[] = [];
  for (const item of obj.avatars) {
    const parsed = parsePro2dAvatar(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

function parseQuestion(raw: unknown): Pro2dQuestion | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const text = asString(rec.text).trim();
  if (!text) return null;
  const options = Array.isArray(rec.options)
    ? rec.options.filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
    : [];
  return { text, options };
}

/**
 * The note for a new avatar just queued: the Worker's `will_redraw` when it
 * says so, else the phone's own reading of the picture (an older Worker, or
 * one that left it out). Null: made as it is.
 */
export function queuedRedrawNote(job: Pick<Pro2dJob, 'willRedraw'>, picture: PickedPicture): string | null {
  return job.willRedraw ? PICTURE_REDRAW_NOTE : photoNote(picture);
}

export function parsePro2dJob(raw: unknown): Pro2dJob | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const jobId = asString(rec.job_id);
  const status = asString(rec.status);
  if (!jobId) return null;
  if (
    status !== 'queued' &&
    status !== 'running' &&
    status !== 'needs_input' &&
    status !== 'ready' &&
    status !== 'failed'
  ) {
    return null;
  }
  return {
    jobId,
    jobType: JOB_TYPES.includes(rec.job_type as Pro2dJobType) ? (rec.job_type as Pro2dJobType) : 'create',
    slug: asString(rec.slug),
    name: asString(rec.name),
    status,
    stage: asString(rec.stage, status),
    progressPct: typeof rec.progress_pct === 'number' ? rec.progress_pct : 0,
    message: asString(rec.message),
    editPrompt: asOptionalString(rec.edit_prompt),
    parentHash: asOptionalString(rec.parent_hash),
    question: parseQuestion(rec.question),
    assetHash: asOptionalString(rec.asset_hash),
    modelPath: asOptionalString(rec.model_path),
    error: asOptionalString(rec.error),
    createdAt: asString(rec.created_at),
    updatedAt: asString(rec.updated_at),
    hasImage: rec.has_image === true,
    expressionLabel: asOptionalString(rec.expression_label),
    expressionDescription: asOptionalString(rec.expression_description),
    expressionId: asOptionalString(rec.expression_id),
    sourceSlug: asOptionalString(rec.source_slug),
    sourceHash: asOptionalString(rec.source_hash),
    willRedraw: rec.will_redraw === true,
    redrawReasons: Array.isArray(rec.redraw_reasons)
      ? rec.redraw_reasons.filter((r): r is string => typeof r === 'string').slice(0, 8)
      : [],
  };
}

/**
 * `GET`/`PUT /v1/pro2d/avatars/{slug}/tuning`: `{"emotions": {...}, "body":
 * {"breastBounce": n}}` (body optional), cleaned and clamped as the stage uses it.
 */
export function parsePro2dTuning(raw: unknown): AvatarTuning | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  return { emotions: cleanTuning(rec.emotions), body: cleanBody(rec.body) };
}

/**
 * The body of `PUT .../tuning`: the whole tuning, cleaned. `body` always goes,
 * `{}` when they have set none, so Reset clears a kept value (back to the model's).
 */
export function tuningBody(tuning: AvatarTuning): { emotions: FaceTuning; body: BodyTuning } {
  return { emotions: cleanTuning(tuning.emotions), body: cleanBody(tuning.body) };
}

export function parsePro2dJobList(raw: unknown): Pro2dJob[] | null {
  const obj = asRecord(raw);
  if (!obj || !Array.isArray(obj.jobs)) return null;
  const out: Pro2dJob[] = [];
  for (const item of obj.jobs) {
    const parsed = parsePro2dJob(item);
    if (parsed) out.push(parsed);
  }
  return out;
}
