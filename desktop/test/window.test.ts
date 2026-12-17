import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isOwnPage, pageFor } from '../src/lib/appPages';
import { centerWindowBounds, cleanRects, draggedTo, MAX_HOT_RECTS, placeWindow, pointInRects } from '../src/lib/geometry';

// --- which parts of the window catch the mouse -----------------------------------

const HER = { x: 80, y: 240, width: 220, height: 400 };

test('the pointer over the character is caught', () => {
  assert.equal(pointInRects({ x: 190, y: 400 }, [HER]), true);
});

test('the pointer over an empty corner of the window passes through', () => {
  assert.equal(pointInRects({ x: 10, y: 10 }, [HER]), false);
});

test('the pointer just past the right edge of the character passes through', () => {
  assert.equal(pointInRects({ x: 300, y: 400 }, [HER]), false);
});

test('with nothing reported as clickable, everything passes through', () => {
  assert.equal(pointInRects({ x: 190, y: 400 }, []), false);
});

test('rectangles the window reports are kept as they are', () => {
  assert.deepEqual(cleanRects([HER]), [HER]);
});

test('a reported rectangle with a number that is not one is left out', () => {
  assert.deepEqual(cleanRects([{ ...HER, width: Number.NaN }, { ...HER, x: '80' }]), []);
});

test('a reported rectangle with no size is left out', () => {
  assert.deepEqual(cleanRects([{ ...HER, height: 0 }]), []);
});

test('a reported rectangle far bigger than any screen is left out', () => {
  assert.deepEqual(cleanRects([{ x: 0, y: 0, width: 1e9, height: 1e9 }]), []);
});

test('a window cannot report more rectangles than it could have things to click', () => {
  assert.equal(cleanRects(Array.from({ length: 500 }, () => HER)).length, MAX_HOT_RECTS);
});

test('a report that is not a list is no rectangles', () => {
  assert.deepEqual(cleanRects({ length: 1, 0: HER }), []);
});

// --- where the window sits -------------------------------------------------------

const SIZE = { width: 380, height: 640 };
const SCREEN = { x: 0, y: 0, width: 1920, height: 1040 };
const SECOND = { x: 1920, y: 0, width: 1280, height: 984 };

test('with nowhere remembered she starts in the bottom-right corner of the main screen', () => {
  assert.deepEqual(placeWindow(undefined, SIZE, [SCREEN, SECOND]), { x: 1524, y: 400 });
});

test('a remembered place on a screen is kept', () => {
  assert.deepEqual(placeWindow({ x: 300, y: 200 }, SIZE, [SCREEN]), { x: 300, y: 200 });
});

test('a remembered place on the second screen is kept', () => {
  assert.deepEqual(placeWindow({ x: 2400, y: 100 }, SIZE, [SCREEN, SECOND]), { x: 2400, y: 100 });
});

test('a remembered place on a screen that is gone goes back to the corner', () => {
  assert.deepEqual(placeWindow({ x: 2400, y: 100 }, SIZE, [SCREEN]), { x: 1524, y: 400 });
});

test('a remembered place half off the edge is nudged back into view', () => {
  assert.deepEqual(placeWindow({ x: 1800, y: -200 }, SIZE, [SCREEN]), { x: 1540, y: 0 });
});

test('a remembered place that is not numbers goes back to the corner', () => {
  assert.deepEqual(placeWindow({ x: 'left', y: null }, SIZE, [SCREEN]), { x: 1524, y: 400 });
});

test('dragging moves the window by as far as the pointer moved', () => {
  assert.deepEqual(draggedTo({ x: 100, y: 100 }, { x: 500, y: 500 }, { x: 460, y: 530 }), { x: 60, y: 130 });
});

test('centerWindowBounds centers on the primary screen by default', () => {
  assert.deepEqual(centerWindowBounds({ width: 960, height: 680 }, [SCREEN, SECOND]), {
    x: 480,
    y: 180,
    width: 960,
    height: 680,
  });
});

test('centerWindowBounds centers on the anchored monitor when multi-monitor', () => {
  const overlayOnSecond = { x: 2600, y: 300, width: 380, height: 640 };
  assert.deepEqual(centerWindowBounds({ width: 960, height: 680 }, [SCREEN, SECOND], overlayOnSecond), {
    x: 2080,
    y: 152,
    width: 960,
    height: 680,
  });
});

test('centerWindowBounds clamps oversized windows to fit a small or scaled display', () => {
  const small = { x: 0, y: 0, width: 800, height: 600 };
  assert.deepEqual(centerWindowBounds({ width: 960, height: 680 }, [small]), {
    x: 0,
    y: 0,
    width: 800,
    height: 600,
  });
});

// --- the app's own pages ---------------------------------------------------------

test('the overlay page is served from the app folder', () => {
  const page = pageFor('app://overlay/overlay.html');
  assert.deepEqual([page?.root, page?.relative], ['app', 'overlay.html']);
});

test('the overlay script is served from the compiled folder', () => {
  const page = pageFor('app://overlay/js/overlay.js');
  assert.deepEqual([page?.root, page?.relative], ['renderer', 'overlay.js']);
});

test('the overlay page may run only scripts that are files of the app', () => {
  const policy = pageFor('app://overlay/overlay.html')?.headers['Content-Security-Policy'] ?? '';
  assert.match(policy, /script-src 'self'(;|$)/);
});

test('the overlay page may not load anything from the network', () => {
  const policy = pageFor('app://overlay/overlay.html')?.headers['Content-Security-Policy'] ?? '';
  assert.equal(/https?:|\*/.test(policy), false);
});

test('the overlay page has no allowance for inline script or eval', () => {
  const policy = pageFor('app://overlay/overlay.html')?.headers['Content-Security-Policy'] ?? '';
  const scripts = policy.split('; ').find((part) => part.startsWith('script-src')) ?? '';
  assert.equal(/unsafe/.test(scripts), false);
});

test('the character frame may only be shown inside the overlay', () => {
  const policy = pageFor('app://stage/index.html')?.headers['Content-Security-Policy'] ?? '';
  assert.match(policy, /frame-ancestors app:\/\/overlay/);
});

test('the character frame has no allowance for inline script or eval either', () => {
  const policy = pageFor('app://stage/stage.js')?.headers['Content-Security-Policy'] ?? '';
  const scripts = policy.split('; ').find((part) => part.startsWith('script-src')) ?? '';
  assert.equal(scripts, "script-src 'self'");
});

test('a path that tries to climb out of the app folder is not served', () => {
  assert.equal(pageFor('app://overlay/../../package.json'), null);
});

test('an encoded path that tries to climb out of the app folder is not served', () => {
  assert.equal(pageFor('app://overlay/%2e%2e%2f%2e%2e%2fpackage.json'), null);
});

test('a file of the app that is not one of its pages is not served', () => {
  assert.equal(pageFor('app://overlay/js/main.js'), null);
});

test('the overlay pages are not served under the character frame origin', () => {
  assert.equal(pageFor('app://stage/overlay.html'), null);
});

test('an address under another host is not served', () => {
  assert.equal(pageFor('app://elsewhere/overlay.html'), null);
});

test('an address that is not the app scheme is not served', () => {
  assert.equal(pageFor('https://overlay/overlay.html'), null);
});

test('a window is on its own page only at exactly that page', () => {
  assert.deepEqual(
    [
      isOwnPage('app://overlay/overlay.html', 'overlay.html'),
      isOwnPage('app://stage/index.html', 'overlay.html'),
      isOwnPage('app://overlay/settings.html', 'settings.html'),
      isOwnPage('app://overlay/overlay.html', 'settings.html'),
    ],
    [true, false, true, false],
  );
});

test('the unified settings modal page, stylesheet, and script are served under zero-network CSP', () => {
  const html = pageFor('app://overlay/settings.html');
  const css = pageFor('app://overlay/settings.css');
  const js = pageFor('app://overlay/js/settings.js');
  assert.deepEqual([html?.root, html?.relative], ['app', 'settings.html']);
  assert.deepEqual([css?.root, css?.relative], ['app', 'settings.css']);
  assert.deepEqual([js?.root, js?.relative], ['renderer', 'settings.js']);
  const policy = html?.headers['Content-Security-Policy'] ?? '';
  assert.match(policy, /script-src 'self'(;|$)/);
  assert.equal(/https?:|\*|unsafe/.test(policy), false);
});
