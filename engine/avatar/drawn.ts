import type { AvatarFormat, AvatarMapping } from '../core/contract/avatars.ts';

/**
 * What the stage page says of a character it has drawn. Part of the stage's
 * protocol (protocol.ts, which hands these on), kept free of browser types
 * so that lib/stageFace.ts, which the desktop's overlay page runs
 * too, can name them without the rest of the avatar's code.
 */

/** `pro2d` is a layered 2D character; `placeholder` the stand-in shown when there is none. */
export type RendererKind = 'placeholder' | 'vrm' | 'pro2d' | 'live2d';

/** One of a character's extra expressions, as the app is told of it (from the model's `customExpressions`). */
export interface StageExpression {
  id: string;
  label: string;
  /** The voice the model says it in: "happy", "grumpy"... */
  talkStyle?: string;
}

/** Missing fields are accepted only for older public models. */
export interface LoadIdentity {
  loadId?: number;
  format?: AvatarFormat;
  revision?: string;
}
export interface StageLoad extends LoadIdentity {
  type: 'load';
  url: string | null;
  /** Private binary package. Only the mobile/web hosts pass a grant. */
  packaged?: boolean;
  grant?: string;
  mapping?: AvatarMapping | null;
}
