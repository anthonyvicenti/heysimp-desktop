/**
 * A stage page for tests. It does with a `load` what avatar/stage.ts does (the
 * same avatar/loads.ts decides), without drawing anything: the test finishes
 * or fails each load by hand, and reads how many the page started.
 */
import { Loads } from '../../avatar/loads.ts';
import type { LoadWord, PageSaid } from '../stageFace.ts';

export interface FakePage {
  /** Each load the page started, in order: an address, or null for the built-in character. */
  readonly started: Array<string | null>;
  /** Every word about a character the page was given, acted on or not. */
  readonly told: Array<string | null>;
  /** What the page does with a `load`. */
  handle(word: LoadWord): void;
  /** Whether a load is running. */
  loading(): boolean;
  /** The load now running puts its character on stage. */
  draw(): void;
  /** The load now running cannot draw its character. */
  fail(message?: string): void;
}

export function fakePage(report: (event: PageSaid) => void): FakePage {
  const loads = new Loads();
  let running: { id: number; url: string | null } | null = null;
  /** The last word about the character on stage, said again when she is asked for again. */
  let standing: PageSaid | null = null;
  const finish = (): { id: number; url: string | null } => {
    if (!running) throw new Error('The page has no load running.');
    const load = running;
    running = null;
    return load;
  };
  const page: FakePage = {
    started: [],
    told: [],
    handle(word) {
      page.told.push(word.url);
      const asked = loads.ask(word.url);
      if (asked === 'shown') {
        if (standing) report(standing);
        return;
      }
      if (asked === 'coming') return;
      running = { id: asked, url: word.url };
      page.started.push(word.url);
      if (word.url !== null) report({ type: 'loading', fraction: 0 });
    },
    loading: () => running !== null,
    draw() {
      const { id, url } = finish();
      loads.drawn(id);
      standing = { type: 'loaded', url, renderer: 'pro2d', expressions: [] };
      report(standing);
    },
    fail(message = 'Could not load the character.') {
      const { id, url } = finish();
      loads.failed(id);
      report({ type: 'error', url, message });
    },
  };
  return page;
}
