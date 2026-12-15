/**
 * Desktop screen capture for both continuous watching (small grey delta + lazy JPEG)
 * and one-off "look at my screen" requests (fading the overlay out briefly).
 */
import { type BrowserWindow, desktopCapturer, screen } from 'electron';

import type { ScreenPicture } from './mind/screenSense';

const WATCH_MAX_SIDE = 1280;
const LOOK_MAX_SIDE = 1600;

/** A small picture of the screen the pointer is on, for watching: no fading her out (that would blink every look). */
export async function captureForWatch(): Promise<ScreenPicture | null> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const scale = Math.min(1, WATCH_MAX_SIDE / Math.max(display.size.width, display.size.height));
  const size = { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
  if (!source || source.thumbnail.isEmpty()) return null;
  const bgra = source.thumbnail.resize({ width: 32, height: 18 }).toBitmap();
  const tiny = new Uint8Array(32 * 18);
  for (let i = 0; i < tiny.length; i += 1) tiny[i] = Math.round((bgra[i * 4]! + bgra[i * 4 + 1]! + bgra[i * 4 + 2]!) / 3);
  // The JPEG is made only if the watch finds the screen worth a look (screenSense.ts).
  const picture = source.thumbnail;
  return { tiny, jpeg: () => picture.toJPEG(70) };
}

/** One picture of the screen the pointer is on, as base64 JPEG. Only when they asked her to look. */
export async function captureScreen(overlay: BrowserWindow | null): Promise<string | null> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const scale = Math.min(1, LOOK_MAX_SIDE / Math.max(display.size.width, display.size.height));
  const size = { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) };
  // Out of her own way where the system allows it (setOpacity does nothing on Linux).
  const fade = process.platform !== 'linux' && overlay !== null && !overlay.isDestroyed() && overlay.isVisible();
  if (fade) {
    overlay?.setOpacity(0);
    await new Promise((r) => setTimeout(r, 150));
  }
  try {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    if (!source || source.thumbnail.isEmpty()) return null;
    let jpeg = source.thumbnail.toJPEG(72);
    if (jpeg.length > 1_000_000) jpeg = source.thumbnail.resize({ width: Math.round(size.width * 0.75) }).toJPEG(55);
    return jpeg.length > 1_100_000 ? null : jpeg.toString('base64');
  } finally {
    if (fade && overlay && !overlay.isDestroyed()) overlay.setOpacity(1);
  }
}
