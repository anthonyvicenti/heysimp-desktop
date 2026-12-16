/**
 * Runs inside the character's frame, before the phone's renderer bundle.
 *
 * On the phone the renderer talks to the app through the WebView. Here it
 * talks to the overlay page around it, which is a different origin: the two
 * can only pass messages, and each checks who a message is from.
 *
 * The renderer looks for `window.ReactNativeWebView` to report through, so
 * that is what this provides. Nothing in the bundle itself is changed. What
 * is passed on, and how the two pages find each other whichever starts first,
 * is stageLink.ts.
 */
import { frameEnd } from './stageLink';

// Only a local welcome frame opts in. Preserve each hair layer's original
// transparency and shading. The face, clothes and all imported models stay intact.
async function styleHair(look: string | null) {
  const palette: Record<string, [number, number, number]> = {
    luna: [98, 73, 178],
    sage: [27, 103, 106],
    riley: [200, 75, 42],
    amber: [216, 118, 52],
    maomao: [38, 128, 92],
    tohru: [219, 168, 56],
    ryuko: [54, 46, 84],
  };
  const color = look ? (palette[look.toLowerCase()] ?? null) : null;
  if (!color) return;
  const element = document.getElementById('builtin-character');
  if (!element?.textContent) return;
  const builtIn: { textures: Record<string, string> } = JSON.parse(element.textContent);
  for (const side of ['front', 'back']) {
    const key = 'v6_mv/' + side + '_hair_mid_front.webp';
    const url = builtIn.textures[key];
    if (!url?.startsWith('data:image/webp;base64,')) return;
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = pixels.data;
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      const light = (data[i]! + 2 * data[i + 1]! + data[i + 2]!) / 4;
      for (let channel = 0; channel < 3; channel++) {
        const base = color[channel]!;
        data[i + channel] = light < 185 ? base * light / 185 : base + (255 - base) * (light - 185) / 83;
      }
    }
    ctx.putImageData(pixels, 0, 0);
    builtIn.textures[key] = canvas.toDataURL('image/png');
  }
  element.textContent = JSON.stringify(builtIn);
}

(() => {
  const OVERLAY = 'app://overlay';
  const host = window as unknown as {
    ReactNativeWebView?: { postMessage(message: string): void };
    __avatar?: { handle(command: unknown): void };
  };

  const look = new URLSearchParams(window.location.search).get('look');
  const link = frameEnd({
    toOverlay: (message) => window.parent.postMessage(look ? { ...message, look } : message, OVERLAY),
    handle: (command) => host.__avatar?.handle(command),
  });

  // The stage reads its built-in model only after the first load command.
  // Delay the ready handshake for local styles and fall back to original art on error.
  const prepared = look ? styleHair(look).catch(() => {}) : undefined;
  host.ReactNativeWebView = { postMessage: (message: string) => {
    if (prepared) void prepared.then(() => link.said(message));
    else link.said(message);
  } };

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== OVERLAY || event.source !== window.parent) return;
    link.heard(event.data);
  });
})();
