import assert from 'node:assert/strict';
import { test } from 'node:test';

import { portraitRequested, stagePortrait } from '../stagePortrait.ts';

test('only one portrait can be requested for the currently rendered load', () => {
  const current = { type: 'loaded', loadId: 7, renderer: 'vrm' } as const;
  assert.equal(portraitRequested(current, 7), true);
  assert.equal(portraitRequested(current, 6), false);
  assert.equal(portraitRequested(current, 7, 7), false);
  assert.equal(portraitRequested(null, 7), false);
  assert.equal(portraitRequested({ type: 'error', message: 'Lost context.', loadId: 7 }, 7), false);
  assert.equal(portraitRequested({ ...current, renderer: 'placeholder' }, 7), false);
  assert.equal(portraitRequested({ ...current, loadId: undefined }, 7), false);
});

const jpeg = 'data:image/jpeg;base64,/9j/AA==';
const tooLarge = jpeg.replace('AA==', 'A'.repeat(48 * 1024));

/** Record camera and paint operations without requiring WebGL on a test runner. */
function capture({ urls = [jpeg], transparent = false, tainted = false } = {}) {
  const steps: string[] = [];
  const drawing = {
    canvas: {} as HTMLCanvasElement,
    resize: (...args: unknown[]) => { steps.push(args.join(' ')); },
    draw: () => { steps.push('draw'); },
  };
  const context = {
    globalCompositeOperation: '',
    drawImage: () => {
      steps.push('copy');
      if (tainted) throw new Error('Cannot copy.');
    },
    getImageData: () => ({ data: new Uint8ClampedArray(192 * 192 * 4).fill(transparent ? 0 : 255) }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    fillRect: () => { steps.push(context.globalCompositeOperation); },
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => context,
    toDataURL: (mime: string) => {
      steps.push(mime);
      return urls.shift();
    },
  };
  const data = stagePortrait(drawing, () => steps.push('restore'), () => canvas as unknown as HTMLCanvasElement);
  return { data, steps, width: canvas.width, height: canvas.height };
}

test('the square face camera is restored before compositing behind the copied pixels', () => {
  assert.deepEqual(capture(), {
    data: jpeg, width: 192, height: 192,
    steps: ['192 192 2 face', 'draw', 'copy', 'restore', 'destination-over', 'image/jpeg'],
  });
});

test('a failed copy restores the stage and a lost context does not yield a blank portrait', () => {
  const failed = capture({ tainted: true });
  assert.equal(failed.data, null);
  assert.equal(failed.steps.at(-1), 'restore');
  assert.equal(capture({ transparent: true }).data, null);
});

test('encoding retries once at a lower quality and never sends oversized or non-JPEG data', () => {
  assert.equal(capture({ urls: [tooLarge, jpeg] }).data, jpeg);
  assert.equal(capture({ urls: [tooLarge, tooLarge] }).data, null);
  assert.equal(capture({ urls: ['data:image/png;base64,ZmFrZQ==', 'data:,'] }).data, null);
});
