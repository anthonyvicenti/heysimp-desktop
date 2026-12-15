import { isPortrait } from '../lib/avatarGallery.ts';
import type { SelfDrawnAvatar, StageEvent } from './protocol.ts';

const EDGE = 192;
type Drawing = Pick<SelfDrawnAvatar, 'canvas' | 'resize' | 'draw'>;

/**
 * Optional, once for a loaded character. Use her own face camera for a
 * square crop even if the visible stage is tall or showing the full body.
 * Draw and copy in the same frame: WebGL discards the buffer at presentation.
 * The ordinary stage draw follows immediately, with its original framing.
 */
export function stagePortrait(
  drawing: Drawing,
  restore: () => void,
  makeCanvas = () => document.createElement('canvas'),
): string | null {
  try {
    const canvas = makeCanvas();
    canvas.width = canvas.height = EDGE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    try {
      drawing.resize(EDGE, EDGE, 2, 'face');
      drawing.draw();
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(drawing.canvas, 0, 0, EDGE, EDGE);
    } finally {
      restore();
    }
    // A lost context or an empty rig must not leave a blank library tile.
    const { data } = ctx.getImageData(0, 0, EDGE, EDGE);
    let visible = 0;
    for (let i = 3; i < data.length && visible < EDGE; i += 4) {
      if (data[i]! > 32) visible += 1;
    }
    if (visible < EDGE) return null;

    ctx.globalCompositeOperation = 'destination-over';
    const glow = ctx.createRadialGradient(96, 64, 8, 96, 86, 145);
    glow.addColorStop(0, '#51406e');
    glow.addColorStop(1, '#191529');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, EDGE, EDGE);
    for (const quality of [0.9, 0.7]) {
      const url = canvas.toDataURL('image/jpeg', quality);
      if (isPortrait(url)) return url;
    }
  } catch {
    // Thumbnail support is optional. A tainted canvas, for example, is still drawable.
  }
  return null;
}

/** Ignore commands from earlier loads and duplicate requests after mapping edits. */
export function portraitRequested(
  standing: Extract<StageEvent, { type: 'loaded' | 'error' }> | null,
  requested: number,
  last?: number,
): boolean {
  return standing?.type === 'loaded' && standing.renderer !== 'placeholder' &&
    Number.isSafeInteger(requested) && requested > 0 && requested === standing.loadId && requested !== last;
}
