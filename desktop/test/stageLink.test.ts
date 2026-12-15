import assert from 'node:assert/strict';
import { test } from 'node:test';

import { StageFace } from '../../engine/lib/stageFace.ts';
import { type FakePage, fakePage } from '../../engine/lib/testing/stagePage.ts';
import { type FrameEnd, frameEnd, type OverlayEnd, overlayEnd } from '../src/renderer/stageLink';

/**
 * The overlay page and her frame, as two pages that can only post to each
 * other. A message is delivered a moment after it is posted, to whatever is
 * listening then: one for a page whose script has not run yet is lost, as it
 * is between real windows.
 *
 * The overlay's side does what overlay.ts does when her page says `ready`:
 * joins the page to the one owner of which character she is, and sends her pose.
 */
function desktop() {
  let frame: FrameEnd | null = null;
  let overlay: OverlayEnd | null = null;
  let page: FakePage | null = null;
  const inFlight: Array<() => void> = [];
  const heardByOverlay: string[] = [];
  const givenToPage: string[] = [];
  const face = new StageFace();
  face.set({ wanted: { kind: 'builtIn' }, list: null, inView: true });

  const self = {
    face,
    heardByOverlay,
    givenToPage,
    page: () => page,
    /** The overlay's end, for a test that sends through it by hand. */
    overlay: () => overlay,
    /** Her frame's first script runs: the bridge. Her page is not up yet. */
    bridgeUp(): void {
      page = null;
      frame = frameEnd({
        toOverlay: (message) => inFlight.push(() => overlay?.heard(message)),
        handle: (command) => {
          givenToPage.push(String(command.type));
          if (command.type === 'load') page?.handle({ type: 'load', url: (command.url as string | null) ?? null });
        },
      });
    },
    /** Her page's own script runs and says it is ready. */
    pageUp(): void {
      const speaking = frame;
      page = fakePage((event) => speaking?.said(JSON.stringify(event)));
      speaking?.said(JSON.stringify({ type: 'ready' }));
    },
    /** The overlay's script runs: it listens from here, and says hello. */
    overlayUp(): void {
      const mine: OverlayEnd = overlayEnd({
        toFrame: (message) => inFlight.push(() => frame?.heard(message)),
        event: (event) => {
          heardByOverlay.push(String(event.type));
          if (event.type === 'ready') {
            face.page((word) => mine.send({ ...word }));
            mine.send({ type: 'state', state: 'idle' });
            mine.send({ type: 'active', active: true });
          } else if (event.type === 'loaded') {
            face.said({ type: 'loaded', url: event.url as string | null, renderer: 'pro2d' });
          }
        },
      });
      overlay = mine;
      mine.start();
    },
    /** Everything posted so far arrives, and whatever that sets off. */
    deliver(): void {
      for (let rounds = 0; inFlight.length > 0 && rounds < 100; rounds += 1) inFlight.shift()!();
    },
  };
  return self;
}

type Step = 'bridgeUp' | 'pageUp' | 'overlayUp';
/** Her frame's two scripts run in that order; the overlay's script can come before, between or after them. */
const ORDERS: Step[][] = [
  ['overlayUp', 'bridgeUp', 'pageUp'],
  ['bridgeUp', 'overlayUp', 'pageUp'],
  ['bridgeUp', 'pageUp', 'overlayUp'],
];

for (const order of ORDERS) {
  for (const delivery of ['at once', 'late'] as const) {
    test(`she is told who to be and drawn once: ${order.join(', ')}, messages arriving ${delivery}`, () => {
      const desk = desktop();
      for (const step of order) {
        desk[step]();
        if (delivery === 'at once') desk.deliver();
      }
      desk.deliver();
      assert.ok(desk.heardByOverlay.includes('ready'), 'the overlay heard that her page is ready');
      assert.deepEqual(desk.page()!.started, [null], 'the built-in character, loaded once');
      assert.ok(desk.givenToPage.includes('state') && desk.givenToPage.includes('active'), 'her page was given her pose');

      desk.page()!.draw();
      desk.deliver();
      assert.equal(desk.face.getState().status.phase, 'ready');
      assert.deepEqual(desk.page()!.started, [null]);
    });
  }
}

test('her frame starting again (its process was killed) says so itself, and the new page is told who to be', () => {
  const desk = desktop();
  desk.overlayUp();
  desk.bridgeUp();
  desk.pageUp();
  desk.deliver();
  const first = desk.page()!;
  first.draw();
  desk.deliver();

  desk.bridgeUp();
  desk.pageUp();
  desk.deliver();
  assert.notEqual(desk.page(), first);
  assert.deepEqual(desk.page()!.started, [null]);
  assert.deepEqual(first.started, [null]);
});

test('a hello to a frame whose page is not up yet is answered by nothing; its own `ready` follows', () => {
  const sent: unknown[] = [];
  const frame = frameEnd({ toOverlay: (message) => sent.push(message), handle: () => {} });
  frame.heard({ to: 'stage', hello: true });
  assert.deepEqual(sent, []);
  frame.said('{"type":"ready"}');
  assert.deepEqual(sent, [{ from: 'stage', event: '{"type":"ready"}' }]);
});

test('a hello after her page said `ready` has it said again, and only that: not a clip that has since ended', () => {
  const sent: Array<{ event: string }> = [];
  const frame = frameEnd({ toOverlay: (message) => sent.push(message), handle: () => {} });
  frame.said('{"type":"ready"}');
  frame.said('{"type":"playback","id":"c1","status":"ended"}');
  sent.length = 0;
  frame.heard({ to: 'stage', hello: true });
  assert.deepEqual(sent.map((message) => message.event), ['{"type":"ready"}']);
});

test('her frame passes on commands as they are, and nothing that is not one', () => {
  const handled: unknown[] = [];
  const frame = frameEnd({ toOverlay: () => {}, handle: (command) => handled.push(command) });
  frame.heard({ to: 'stage', command: { type: 'state', state: 'speaking' } });
  frame.heard({ to: 'someone-else', command: { type: 'state', state: 'idle' } });
  frame.heard({ to: 'stage', command: 'load' });
  frame.heard({ to: 'stage' });
  frame.heard('hello');
  frame.heard(null);
  assert.deepEqual(handled, [{ type: 'state', state: 'speaking' }]);
});

test('the overlay sends her page nothing until it has said it is ready, and says so', () => {
  const sent: unknown[] = [];
  const events: string[] = [];
  const overlay = overlayEnd({ toFrame: (message) => sent.push(message), event: (event) => events.push(String(event.type)) });
  assert.equal(overlay.send({ type: 'play', id: 'c1' }), false);
  assert.deepEqual(sent, []);
  overlay.start();
  assert.deepEqual(sent, [{ to: 'stage', hello: true }]);
  overlay.heard({ from: 'stage', event: '{"type":"ready"}' });
  assert.equal(overlay.send({ type: 'play', id: 'c1' }), true);
  assert.deepEqual(sent.at(-1), { to: 'stage', command: { type: 'play', id: 'c1' } });
  assert.deepEqual(events, ['ready']);
});

test('the overlay ignores what is not a report from her page', () => {
  const events: unknown[] = [];
  const overlay = overlayEnd({ toFrame: () => {}, event: (event) => events.push(event) });
  overlay.heard({ from: 'elsewhere', event: '{"type":"ready"}' });
  overlay.heard({ from: 'stage', event: 'not json' });
  overlay.heard({ from: 'stage', event: '"ready"' });
  overlay.heard({ from: 'stage', event: 7 });
  overlay.heard(undefined);
  assert.deepEqual(events, []);
  assert.equal(overlay.send({ type: 'state', state: 'idle' }), false);
});
