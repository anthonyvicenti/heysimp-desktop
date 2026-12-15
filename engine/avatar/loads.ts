/**
 * Which character the stage page is fetching and which is on stage, and so
 * what a `load` asks of it. Pure, so it is tested without a page: stage.ts
 * does what this says.
 *
 * The page never chooses a character. Whatever it runs in tells it which (a
 * `load`: an address, or null for the one built into the page); that choice
 * has one owner, lib/stageFace.ts. Until it is told, the page reads and draws
 * nothing. What the page adds is that being told the same thing twice costs
 * nothing: a `load` for the character already on her way or on stage starts
 * no second one, however the app, the website or the desktop's overlay came
 * to say it again.
 */

import type { StageLoad } from './drawn.ts';
import type { AvatarFormat } from '../core/contract/avatars.ts';

/** Legacy URL-only entries are public Pro2D. Development VRMs carry a .vrm suffix.
 * A Cubism manifest never goes to Pro2D, even with an unsupported host. */
export function formatFor(load: StageLoad): AvatarFormat {
  if (load.format) return load.format;
  if (load.packaged || load.grant) throw new Error('Select this model again to identify the package format.');
  const path = load.url?.split(/[?#]/)[0]?.toLowerCase();
  if (path?.endsWith('.model3.json')) return 'live2d';
  return path?.endsWith('.vrm') ? 'vrm' : 'pro2d';
}

function sameModel(a: Model | undefined, b: Model): boolean {
  if (typeof a !== 'object' || !a || typeof b !== 'object' || !b) return a === b;
  return a.url === b.url && a.revision === b.revision && a.format === b.format &&
    a.packaged === b.packaged && a.loadId === b.loadId;
}

/** A character to show: an address, or null for the one built into the page. */
export type Model = string | null | Omit<StageLoad, 'grant'>;

/** What a `load` comes to: a load to start (its number), or nothing to do because she is `coming` or `shown`. */
export type Asked = number | 'coming' | 'shown';

export class Loads {
  private count = 0;
  /** The load now running. */
  private running: { id: number; model: Model } | null = null;
  /** What is on stage. Undefined: nothing yet. */
  private shown: Model | undefined = undefined;

  /** A `load` for `model`. */
  ask(model: Model): Asked {
    if (this.running) return sameModel(this.running.model, model) ? 'coming' : this.start(model);
    return sameModel(this.shown, model) ? 'shown' : this.start(model);
  }

  /**
   * What is on stage has to be drawn afresh (the device gave its picture
   * memory back empty). Null while another is on her way: she takes its place.
   */
  again(): { id: number; model: Model } | null {
    if (this.running || this.shown === undefined) return null;
    return { id: this.start(this.shown), model: this.shown };
  }

  /** Whether load `id` is still the one wanted. One that was overtaken draws nothing and says nothing. */
  isCurrent(id: number): boolean {
    return this.running?.id === id;
  }

  /** Load `id` put its character on stage. */
  drawn(id: number): void {
    if (this.running?.id !== id) return;
    this.shown = this.running.model;
    this.running = null;
  }

  /** Load `id` could not draw. What was on stage still is; the same character asked for again is tried again. */
  failed(id: number): void {
    if (this.running?.id === id) this.running = null;
  }

  private start(model: Model): number {
    this.count += 1;
    this.running = { id: this.count, model };
    return this.count;
  }
}
