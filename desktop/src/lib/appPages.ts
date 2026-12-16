/**
 * The app's own pages, served to its windows under app://.
 *
 * Two hosts, which the browser engine treats as two separate origins:
 *
 *   app://overlay   the overlay and sign-in windows (they can ask the main
 *                   process for things, through the preload)
 *   app://stage     the character renderer, in a frame inside the overlay
 *
 * The renderer is megabytes of bundled drawing code. Keeping it on its own
 * origin means it cannot reach into the overlay page or anything the overlay
 * can ask for. The two only pass messages.
 */

export const SCHEME = 'app';
export const OVERLAY_ORIGIN = `${SCHEME}://overlay`;
export const STAGE_ORIGIN = `${SCHEME}://stage`;

export interface PageFile {
  /** Which folder of the app it is in. */
  root: 'app' | 'renderer';
  /** Path inside that folder, with forward slashes and no "..". */
  relative: string;
  contentType: string;
  headers: Record<string, string>;
}

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
};

const OVERLAY_FILES = new Set(['overlay.html', 'overlay.css', 'settings.html', 'settings.css', 'models.html', 'models.css', 'signin.html', 'signin.css',
  'welcome.html', 'welcome.css', 'providers.html', 'providers.css', 'studio.html', 'studio.css']);
/** `mic-worklet.js` turns the microphone into 16 kHz samples for live talk, off the page's own thread. */
const OVERLAY_SCRIPTS = new Set(['overlay.js', 'settings.js', 'models.js', 'signin.js', 'welcome.js', 'providers.js', 'studio.js', 'mic-worklet.js']);
const STAGE_FILES = new Set(['index.html', 'stage.css', 'stage.js']);

/** Nothing from anywhere but the app itself, no inline script, no plugins, no forms. */
const OVERLAY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  `frame-src ${STAGE_ORIGIN}`,
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * The renderer draws from images kept in its own page as data: addresses and
 * plays sound it is handed, so it needs those and nothing from the network.
 */
const STAGE_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "base-uri 'none'",
  "form-action 'none'",
  `frame-ancestors ${OVERLAY_ORIGIN}`,
].join('; ');

function typeOf(name: string): string | null {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? null : (TYPES[name.slice(dot + 1)] ?? null);
}

function fileFor(root: PageFile['root'], relative: string, policy: string): PageFile | null {
  const contentType = typeOf(relative);
  if (contentType === null) return null;
  return {
    root,
    relative,
    contentType,
    headers: {
      'Content-Security-Policy': policy,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  };
}

/**
 * Which file an app:// address is, or null for anything that is not one of the
 * app's pages. Only the names listed here are ever served: there is no path
 * to walk out of.
 */
export function pageFor(address: string): PageFile | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== `${SCHEME}:`) return null;
  const name = url.pathname.replace(/^\//, '');

  if (url.host === 'overlay') {
    if (OVERLAY_FILES.has(name)) return fileFor('app', name, OVERLAY_POLICY);
    if (name.startsWith('js/') && OVERLAY_SCRIPTS.has(name.slice(3))) {
      return fileFor('renderer', name.slice(3), OVERLAY_POLICY);
    }
    return null;
  }
  if (url.host === 'stage') {
    if (name === 'bridge.js') return fileFor('renderer', 'stageBridge.js', STAGE_POLICY);
    if (STAGE_FILES.has(name)) return fileFor('app', `stage/${name}`, STAGE_POLICY);
    return null;
  }
  return null;
}

/** Whether a window of ours may go to this address. Only its own first page. */
export function isOwnPage(address: string, page: 'overlay.html' | 'settings.html' | 'models.html' | 'signin.html' | 'welcome.html' | 'providers.html' | 'studio.html'): boolean {
  try {
    // Not `url.origin`: outside a browser, a scheme of our own has none.
    const url = new URL(address);
    return url.protocol === `${SCHEME}:` && url.host === 'overlay' && url.pathname === `/${page}`;
  } catch {
    return false;
  }
}
