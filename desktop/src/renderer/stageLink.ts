/**
 * The link between the overlay page and her frame: two pages of different
 * origins, which can only pass messages, and which start in no fixed order.
 *
 * Each end says it is there as it starts, and her frame says so again when
 * asked:
 *   - her frame says `ready` once its page is up, and again in answer to a hello;
 *   - the overlay says hello once, as it starts listening.
 * So the overlay hears `ready` whichever started first: as it is first said
 * (it was listening), or in answer to its hello (it was not yet). A message
 * to an end that is not listening is lost, and nothing here needs one that
 * could be: a hello to a frame not up yet is followed by that frame's own
 * `ready`, which the overlay is by then listening for.
 *
 * Pure: each end is handed how to send and is called with what arrives, so
 * every order is tested without a window. The pages check who a message is
 * from (stageBridge.ts, overlay.ts).
 */

import { AVATAR_FORMATS, type AvatarFormat } from '../../../engine/core/contract/avatars.ts';
import type { PageSaid } from '../../../engine/lib/stageFace.ts';

/** Overlay -> her frame. */
export type ToStage = { to: 'stage'; hello: true } | { to: 'stage'; command: Record<string, unknown> };
/** Her frame -> overlay. `event` is what the page reports, as the JSON text it would hand the phone app. */
export interface FromStage {
  from: 'stage';
  event: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parsed(event: unknown): Record<string, unknown> | null {
  if (typeof event !== 'string') return null;
  try {
    const value: unknown = JSON.parse(event);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export interface FrameEnd {
  /** Her page reported something. */
  said(event: string): void;
  /** A message from the overlay arrived. */
  heard(data: unknown): void;
}

/** Her frame's end: passes her page's reports out and the overlay's commands in. */
export function frameEnd(io: {
  toOverlay(message: FromStage): void;
  handle(command: Record<string, unknown>): void;
}): FrameEnd {
  /** Her page's `ready`, once said: what an overlay that starts listening later has missed. */
  let ready: string | null = null;
  return {
    said(event) {
      if (parsed(event)?.type === 'ready') ready = event;
      io.toOverlay({ from: 'stage', event });
    },
    heard(data) {
      if (!isRecord(data) || data.to !== 'stage') return;
      if (data.hello === true) {
        if (ready !== null) io.toOverlay({ from: 'stage', event: ready });
        return;
      }
      if (isRecord(data.command)) io.handle(data.command);
    },
  };
}

export interface OverlayEnd {
  /** The overlay is listening from now: say so, in case her frame spoke first. */
  start(): void;
  /** A message from her frame arrived. */
  heard(data: unknown): void;
  /** A command for her page. False (and not sent) until the page has said it is ready: it keeps nothing said before. */
  send(command: Record<string, unknown>): boolean;
}

/** The overlay's end: `event` is called with each thing her page reports, `ready` each time it says so. */
export function overlayEnd(io: {
  toFrame(message: ToStage): void;
  event(event: Record<string, unknown>): void;
}): OverlayEnd {
  let ready = false;
  return {
    start() {
      io.toFrame({ to: 'stage', hello: true });
    },
    heard(data) {
      if (!isRecord(data) || data.from !== 'stage') return;
      const event = parsed(data.event);
      if (!event) return;
      if (event.type === 'ready') ready = true;
      io.event(event);
    },
    send(command) {
      if (!ready) return false;
      io.toFrame({ to: 'stage', command });
      return true;
    },
  };
}


/** Legacy pages can draw a public Pro2D bundle. A new renderer must advertise itself. */
export function stageFormats(reported: unknown): AvatarFormat[] {
  return reported === undefined ? ['pro2d']
    : AVATAR_FORMATS.filter((f) => Array.isArray(reported) && reported.includes(f));
}

/** Only identified reports can affect the models window or the overlay. */
export function isModelReport(event: Record<string, unknown>): event is Record<string, unknown> & PageSaid {
  if (typeof event.loadId !== 'number' || !Number.isSafeInteger(event.loadId) ||
      !AVATAR_FORMATS.some((f) => f === event.format) || typeof event.revision !== 'string') return false;
  if (event.type === 'loading') return typeof event.fraction === 'number' && Number.isFinite(event.fraction);
  if (event.type === 'error') return typeof event.message === 'string';
  if (event.type !== 'loaded' || typeof event.renderer !== 'string') return false;
  return event.expressions === undefined || (Array.isArray(event.expressions) &&
    event.expressions.every((e: unknown) => isRecord(e) && typeof e.id === 'string' && typeof e.label === 'string'));
}
