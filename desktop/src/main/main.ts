/**
 * HeySimp on the desktop: the character at the edge of the screen, signed in
 * to the same account as the phone and the website.
 *
 * - Talking to her: typed, or live talk (spoken, hands-free; heard on this
 *   computer by Hearing, her turns run by the phone's own call engine).
 * - Their computer's AI sessions (system 2, through the hub): what they ask
 *   for goes to a session when the PC router says so, and she tells them when
 *   it is done, or when a session asks something (Companion).
 *
 * This process holds the sign-in, talks to the network, and runs the
 * microphone's words. The windows only draw, under a content policy with no
 * network; they ask for things over IPC and are told what to show.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import * as electron from 'electron';
import {
  app,
  BrowserWindow,
  clipboard,
  crashReporter,
  desktopCapturer,
  dialog,
  globalShortcut,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  nativeImage,
  type NativeImage,
  Notification,
  powerMonitor,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  Tray,
} from 'electron';

import { isOwnPage, OVERLAY_ORIGIN, pageFor, SCHEME } from '../lib/appPages';
import { overlayBounds } from '../lib/appearance';
import { cleanRects, draggedTo, type Point, pointInRects, type Rect } from '../lib/geometry';
import { type ModuleOverlayCommand, type ModuleOverlayView, type OverlayEvent, type SignInEvent } from '../lib/ipc';
import { Account, type Sealer, SignInProblem } from './account';
import { AppSound } from './appSound';
import { CallAppSound } from './callAppSound';
import type { ListenView } from './mind/callSense';
import { Mind } from './mind/mind';
import { type AiSettings, type Task, TASKS } from './mind/providers';
import type { WatchView } from './mind/screenSense';
import { Companion, type CompanionView } from './companion';
import { WEB_URL } from './config';
import { ModelCleanup } from './modelCleanup';
import { Models } from './models';
import { FocusSession, parseEmotionPrefix } from './focusMode';
import { type ModuleAskResult, moduleContextSection } from './moduleContext';
import type { ModelsAction } from '../lib/models';
import { Hearing, SAMPLE_RATE } from './hearing';
import { ListenAudioRouter } from './listenRouter';
import { captureForWatch, captureScreen as captureScreenForOverlay } from './screenCapture';
import { createMainLogger, type Settings, SettingsStore } from './settingsStore';
import { LocalSpeech } from './localSpeech';
import { WhisperTalk } from './whisperTalk';
import { AccountStudio } from './accountStudio';
import { Studio, studioCache } from './studio';
import { Connections } from './connections';
import { Welcome } from './welcome';
import { LiveTalk, type TalkView } from './talk';
import { appearanceMenu, characterMenu, lookMenu, sameTray, type TrayActs, trayMenu, type TrayState, trayToolTip } from './tray';
import { MAX_NAME_CHARS, SpeakerModel, VoiceBook, VoiceStore } from './voices';
import { DEFAULT_CHAT_MODEL, LISTENED_CALL_LABEL, modelFor } from '../../shared/index.ts';

const ROOT = path.resolve(__dirname, '..', '..', '..');
const APP_DIR = path.join(ROOT, 'app');
const RENDERER_DIR = path.join(ROOT, 'dist', 'renderer');
const PRELOAD_DIR = path.join(ROOT, 'dist', 'src', 'preload');

const TYPE_SHORTCUT = 'CommandOrControl+Shift+Space';
const LIVE_SHORTCUT = 'CommandOrControl+Shift+V';
const HIDE_SHORTCUT = 'CommandOrControl+Shift+H';
const MUTE_SHORTCUT = 'CommandOrControl+Shift+M';
const LISTEN_SHORTCUT = 'CommandOrControl+Shift+L';
const LOOK_SHORTCUT = 'CommandOrControl+Shift+K';
/** On a call: the next thing said is for her (starts live talk if it's off). */
const HER_SHORTCUT = 'CommandOrControl+Shift+J';
/** After her voice stops, the call's sound is ignored a moment longer (the speakers' tail). */
const VOICE_TAIL_MS = 700;
const HOVER_WATCH_MS = 60;
/** The most microphone samples taken in one message (two seconds). */
const MAX_AUDIO_SAMPLES = SAMPLE_RATE * 2;
/** With neither live talk nor listen-in on for this long, the recogniser's thread and its models are let go. */
const HEARING_REST_MS = 5 * 60_000;

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const settingsStore = new SettingsStore(() => app.getPath('userData'));
const log = createMainLogger(() => app.getPath('userData'));

let overlay: BrowserWindow | null = null;
let signInWindow: BrowserWindow | null = null;
let modelsWindow: BrowserWindow | null = null;
let models: Models | null = null;
let tray: Tray | null = null;
let settings: Settings = settingsStore.data;
let hot: Rect[] = [];
let hover = false;
let talkOpen = false;
let ignoring: boolean | null = null;
let drag: { pointer: Point; window: Point; width: number; height: number } | null = null;
let hoverWatch: NodeJS.Timeout | null = null;
let shortcutWorks = false;
let signInBusy = false;
let signInNote = '';
let talkView: TalkView = { phase: 'idle', caption: '', heard: '', muted: false, ears: 'all', herName: '', note: '' };
let listenView: ListenView = { on: false, hearing: '', lines: 0, heardCall: false, heardYou: false, notes: 'none', notesPath: '' };
/** Live talk wants the microphone. */
let talkMic = false;
/** Clips of her voice playing, by id, with when each started. */
const playing = new Map<string, number>();
/** The overlay may still be waiting for a typed clip to start. */
let pendingVoice: { id: string; until: number } | null = null;
let voiceTailUntil = 0;
let userFirstName = '';

const keychain: Sealer = {
  available: () => {
    if (!safeStorage.isEncryptionAvailable()) return false;
    // With no keychain on Linux, Electron "seals" with a fixed password that protects nothing.
    return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
  },
  seal: (plain) => safeStorage.encryptString(plain),
  open: (sealed) => safeStorage.decryptString(sealed),
};

let welcomeWindow: BrowserWindow | null = null;
let speech: LocalSpeech;
let liveHearing: WhisperTalk;
let welcome: Welcome;
let connections: Connections;
let studioWindow: BrowserWindow | null = null;
let studio: Studio | undefined;
let providerWindow: BrowserWindow | null = null;
let providerAbort: AbortController | undefined;
interface EmbeddedModulesHost {
  open(): void;
  act(command: ModuleOverlayCommand): Promise<void>;
  ask(question: string, timeoutMs?: number): Promise<ModuleAskResult>;
  summarizeMatch(timeoutMs?: number): Promise<string>;
  setLastMatchSummary(summary: string): void;
  state(): ModuleOverlayView | null;
  close(): Promise<void>;
}
let embeddedModules: EmbeddedModulesHost | null = null;
let focus: FocusSession | null = null;
let focusAbort: AbortController | null = null;
let moduleSpokenKey = '';
let moduleAskRouting = false;
let account: Account;
let hearing: Hearing;
let hearingRest: NodeJS.Timeout | null = null;
/** Telling the call's voices apart (voices.ts). */
let speaker: SpeakerModel;
let voiceStore: VoiceStore;
let voiceBook: VoiceBook;
let voicesSent = '';

/** The voices on this call, for the overlay's panel, when they change. */
function sendVoices(): void {
  const message: OverlayEvent = { type: 'voices', voices: voiceBook.views(), canSave: voiceStore.canSave, ready: speaker.ready };
  const json = JSON.stringify(message);
  if (json === voicesSent) return;
  voicesSent = json;
  send(message);
}
let companion: Companion;
let talk: LiveTalk;
/** Her mind on this computer: the call, the screen, when to speak up, and where each model call runs (mind/). */
let mind: Mind;
let listenAudio: ListenAudioRouter;
let watchView: WatchView = { on: false, tool: '', looking: false };

process.on('uncaughtException', (failure) => log('uncaught', failure));
// A crash in native code (the speech recogniser, the GPU) leaves a minidump in the same folder › Crashpad; nothing is sent.
crashReporter.start({ uploadToServer: false });
process.on('unhandledRejection', (failure) => log('unhandled', failure));

/** Something for her bubble: one short line, whatever the failure said. */
function notice(text: string): void {
  const line = text.replace(/\s+/g, ' ').trim();
  send({ type: 'notice', text: line.length > 160 ? `${line.slice(0, 157)}…` : line });
}

function saveSettings(): void {
  settingsStore.data = settings;
  settingsStore.save();
}

function aiSettings(): AiSettings {
  settings.ai = settingsStore.ai();
  return settings.ai;
}

// --- the overlay --------------------------------------------------------------------------

function send(event: OverlayEvent): void {
  if (!overlay || overlay.isDestroyed()) return;
  overlay.webContents.send('desk:event', event);
}

function pushStatus(): void {
  send({
    type: 'status',
    signedIn: companion.signedIn,
    frame: settings.appearance.frame,
    voice: settings.voice,
    watchesHover: process.platform !== 'linux',
    shortcut: shortcutWorks ? TYPE_SHORTCUT.replace('CommandOrControl', 'Ctrl') : '',
  });
  refreshTray();
}

function applyMouse(): void {
  if (!overlay || overlay.isDestroyed()) return;
  const catching = drag !== null || hover || talkOpen;
  const ignore = !catching;
  if (ignore === ignoring) return;
  ignoring = ignore;
  if (ignore) overlay.setIgnoreMouseEvents(true, { forward: true });
  else overlay.setIgnoreMouseEvents(false);
}

function setHover(inside: boolean): void {
  if (hover === inside) return;
  hover = inside;
  applyMouse();
}

/** On Linux a click-through window hears nothing of the pointer, so it is looked for. */
function watchHover(on: boolean): void {
  if (process.platform !== 'linux') return;
  if (!on) {
    if (hoverWatch) clearInterval(hoverWatch);
    hoverWatch = null;
    return;
  }
  if (hoverWatch) return;
  hoverWatch = setInterval(() => {
    if (!overlay || overlay.isDestroyed() || !overlay.isVisible() || drag !== null) return;
    const pointer = screen.getCursorScreenPoint();
    const bounds = overlay.getBounds();
    setHover(pointInRects({ x: pointer.x - bounds.x, y: pointer.y - bounds.y }, hot));
  }, HOVER_WATCH_MS);
}

function workAreas(): Rect[] {
  const primary = screen.getPrimaryDisplay();
  const others = screen.getAllDisplays().filter((display) => display.id !== primary.id);
  return [primary, ...others].map((display) => display.workArea);
}

function shown(visible: boolean): void {
  if (!overlay || overlay.isDestroyed()) return;
  if (!visible) {
    setHover(false);
    if (talkOpen) setTalk(false);
  }
  watchHover(visible);
  send({ type: 'visible', visible });
  refreshTray();
  if (visible) {
    companion.tick();
    void companion.refreshModel();
  }
}

function showOverlay(): void {
  if (!overlay || overlay.isDestroyed()) return;
  overlay.showInactive();
  shown(true);
}

function hideOverlay(): void {
  if (!overlay || overlay.isDestroyed()) return;
  overlay.hide();
  shown(false);
}

/** Resizing and moving use the same monitor limits. Save the final top left
 * with the size so a restart doesn't shift her by the change in height. */
function fitOverlay(): void {
  if (!overlay || overlay.isDestroyed()) return;
  const old = overlay.getBounds();
  const bounds = overlayBounds(settings.appearance.size, workAreas(), old);
  if (bounds.width !== old.width || bounds.height !== old.height || bounds.x !== old.x || bounds.y !== old.y) {
    overlay.setBounds(bounds);
  }
  settings.position = { x: bounds.x, y: bounds.y };
  saveSettings();
}

function createOverlay(): BrowserWindow {
  const window = new BrowserWindow({
    ...overlayBounds(settings.appearance.size, workAreas(), settings.position),
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    ...(process.platform === 'linux' ? { type: 'toolbar' } : {}),
    title: 'HeySimp',
    webPreferences: {
      preload: path.join(PRELOAD_DIR, 'overlay.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
      backgroundThrottling: false,
    },
  });
  if (process.platform !== 'linux') window.setAlwaysOnTop(true, 'screen-saver');
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  window.setMenuBarVisibility(false);
  ignoring = null;
  overlay = window;
  applyMouse();
  window.once('ready-to-show', () => showOverlay());
  window.on('show', () => shown(true));
  window.on('hide', () => shown(false));
  window.on('blur', () => setTalk(false));
  window.on('closed', () => {
    watchHover(false);
    if (overlay === window) overlay = null;
  });
  void window.loadURL(`${OVERLAY_ORIGIN}/overlay.html`);
  return window;
}

function setTalk(open: boolean): void {
  if (!overlay || overlay.isDestroyed()) return;
  if (open && !companion.signedIn) {
    openSignIn();
    return;
  }
  if (talkOpen === open) return;
  talkOpen = open;
  if (open) {
    if (!overlay.isVisible()) showOverlay();
    overlay.focus();
  } else if (overlay.isFocused()) {
    overlay.blur();
  }
  send({ type: 'talk', open });
  applyMouse();
}

// --- live talk -----------------------------------------------------------------------------

function toggleLiveTalk(): void {
  if (!companion.signedIn) {
    openSignIn();
    return;
  }
  if (talk.active) {
    talk.end();
    return;
  }
  if (companion.switching || !companion.characterId) return notice('Wait for your character to load first.');
  if (overlay && !overlay.isVisible()) showOverlay();
  void liveHearing.prepare().catch(() => notice('Whisper could not start. Try again from Live talk.'));
  void talk.start((text) => notice(text));
}

// --- listen-in, and looking at the screen ---------------------------------------------------

function applyMic(): void {
  send({ type: 'mic', on: talkMic || (mind?.call.active ?? false) });
}

/** Her voice is playing (or just stopped): the computer's sound has her in it. */
function herVoice(): boolean {
  const now = Date.now();
  for (const [id, at] of playing) if (now - at > 60_000) playing.delete(id);
  return playing.size > 0 || now < voiceTailUntil;
}

async function toggleListen(): Promise<void> {
  const owner = companion.core;
  if (!owner) {
    openSignIn();
    return;
  }
  if (mind.call.active) {
    stopListening();
    return;
  }
  if (companion.switching || !companion.characterId) return notice('Wait for your character to load first.');
  if (overlay && !overlay.isVisible()) showOverlay();
  await listenAudio.start(hearing, () => companion.core === owner && !companion.switching, startListening);
}

/** Called synchronously after rechecking the account that asked for listen-in. */
function startListening(): void {
  mind.startListening();
  talk.refreshEars();
  // Telling voices apart starts when it's ready (a one-time 40 MB download); until then lines are just "the call".
  if (!speaker.ready) {
    void speaker
      .prepare()
      .then(() => {
        log('voices: ready');
        sendVoices();
      })
      .catch((failure) => log('voices: preparing failed', failure));
  }
  applyMic();
}

/** Resolves once the call's notes and her memory of it are saved (or failed). */
function stopListening(): Promise<void> {
  if (!(mind?.call.active ?? false)) return Promise.resolve();
  listenAudio.stop();
  const saved = mind.stopListening();
  talk.refreshEars();
  applyMic();
  restHearingLater();
  return saved;
}

/**
 * Hearing is wanted while live talk or listen-in is on. A while after the last
 * of them ends, its thread is ended and the models let go; the next live talk
 * or listen-in prepares it again, as the first one did.
 */
function restHearingLater(): void {
  if (hearingRest) clearTimeout(hearingRest);
  hearingRest = null;
  if ((!hearing.ready && !speech?.ready) || talk.active || mind.call.active) return;
  hearingRest = setTimeout(() => {
    hearingRest = null;
    if ((!hearing.ready && !speech?.ready) || talk.active || mind.call.active) return;
    log('hearing: not wanted for a while; models unloaded');
    hearing.close();
    speech?.close();
    sendVoices();
  }, HEARING_REST_MS);
}

/** Quitting while listening in: this long for the call to be saved first. */
const QUIT_SAVE_MS = 12_000;
let savedBeforeQuit = false;

async function openNotes(file = ''): Promise<void> {
  const folder = path.join(app.getPath('documents'), 'HeySimp Notes');
  mkdirSync(folder, { recursive: true });
  await shell.openPath(file || folder);
}

function firstName(metadata: Record<string, unknown> | undefined): string {
  const full = metadata?.full_name ?? metadata?.name ?? '';
  return typeof full === 'string' ? (full.trim().split(/\s+/)[0] ?? '').slice(0, 40) : '';
}

function stopWatching(): void {
  if (!mind?.stopWatching()) return;
  log('watch: stopped');
  notice('👁 Stopped watching your screen.');
}

async function startWatchingFromMenu(): Promise<void> {
  if (!companion.signedIn) {
    openSignIn();
    return;
  }
  if (companion.switching || !companion.characterId) {
    notice('Wait for your character to load first.');
    return;
  }
  await mind.providers.resolve('vision');
  const hasLocal = Boolean(mind.providers.where('vision', false));
  const tool = hasLocal ? null : 'server';
  const where = await mind.watch(
    'Watch my screen continuously and comment briefly when something interesting or helpful happens.',
    tool,
    (choice) => setAi('vision', choice),
  );
  if (where) {
    log(`watch: started on ${where} (menu)`);
    notice(`👁 Watching your screen every 10s (${where})…`);
  } else {
    notice("Couldn't start watching your screen right now.");
  }
}

/** Where one of her tasks runs (the tray's "Her AI"). */
function setAi(task: Task, choice: AiSettings[Task]): void {
  settings.ai = { ...settings.ai, [task]: choice };
  saveSettings();
  log(`ai: ${task} set to ${choice}`);
  refreshTray();
}

const captureScreen = (): Promise<string | null> => captureScreenForOverlay(overlay);

// --- signing in ----------------------------------------------------------------------------

function openSignIn(): BrowserWindow {
  if (signInWindow && !signInWindow.isDestroyed()) {
    signInWindow.show();
    signInWindow.focus();
    return signInWindow;
  }
  const window = new BrowserWindow({
    width: 420,
    height: 520,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: 'Sign in to HeySimp',
    backgroundColor: '#17141f',
    webPreferences: {
      preload: path.join(PRELOAD_DIR, 'signin.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  window.setMenuBarVisibility(false);
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    if (signInWindow === window) signInWindow = null;
    if (!companion?.signedIn) account.cancelSignIn();
  });
  signInWindow = window;
  void window.loadURL(`${OVERLAY_ORIGIN}/signin.html`);
  return window;
}

function pushSignIn(): void {
  if (!signInWindow || signInWindow.isDestroyed()) return;
  const payload: SignInEvent = { busy: signInBusy, note: signInNote };
  signInWindow.webContents.send('signin:event', payload);
}

async function signIn(run: () => Promise<void>): Promise<void> {
  if (signInBusy) return;
  const source = signInWindow;
  signInBusy = true;
  signInNote = '';
  pushSignIn();
  try {
    await run();
    if (source !== signInWindow || (welcomeWindow && welcome.view().mode !== 'account')) {
      if (!overlay) await account.signOut();
      return;
    }
    if (welcomeWindow) await connectAccount(true);
    signInWindow?.close();
  } catch (failure) {
    signInNote =
      failure instanceof SignInProblem || failure instanceof Error ? failure.message : 'Sign-in failed. Try again.';
  } finally {
    signInBusy = false;
    pushSignIn();
  }
}

async function signOut(): Promise<void> {
  stopListening();
  mind.stopWatching();
  talk.end();
  await account.signOut();
}

function cleanupForAccount(): ModelCleanup {
  return new ModelCleanup(app.getPath('userData'), companion.owner);
}

async function startCompanion(userId: string): Promise<void> {
  await companion.start(userId);
  const core = companion.core;
  const library = companion.models;
  if (!core || !library || companion.owner !== userId) return;
  try {
    if (await cleanupForAccount().resume(core, library) && companion.core === core) await companion.refreshModel();
  } catch {
    if (companion.core === core) notice('Model cleanup is incomplete. It will resume on your next sign-in.');
  }
}

function openModels(): void {
  const core = companion.core;
  const library = companion.models;
  const characterId = companion.characterId;
  if (!core || !library) { openSignIn(); return; }
  if (!characterId || companion.switching) return notice('Choose a character first.');
  void companion.refreshModel();
  if (modelsWindow) {
    modelsWindow.show();
    modelsWindow.focus();
    return;
  }
  const win = modelsWindow = new BrowserWindow({
    title: 'HeySimp · Models', width: 850, height: 680, minWidth: 700, minHeight: 510, show: false,
    backgroundColor: '#171521',
    webPreferences: {
      preload: path.join(PRELOAD_DIR, 'models.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
      spellcheck: false, devTools: !app.isPackaged,
    },
  });
  win.setMenuBarVisibility(false);
  const current = () => !win.isDestroyed() && modelsWindow === win &&
    companion.core === core && companion.characterId === characterId;
  const panel = models = new Models({
    core, library, characterId, current, cleanup: cleanupForAccount(),
    changed: () => { if (current()) void companion.refreshModel(); },
    applied: (character, detail, tuning) => { if (current()) companion.applied(character, detail, tuning); },
    progress: (phase) => { if (current()) win.webContents.send('models:progress', phase); },
    pick: async () => {
      const picked = await dialog.showOpenDialog(win, {
        title: 'Upload model', properties: ['openFile'],
        filters: [{ name: 'VRM or runtime ZIP', extensions: ['vrm', 'zip'] }, { name: 'All files', extensions: ['*'] }],
      });
      return picked.canceled ? null : picked.filePaths[0] ?? null;
    },
    confirm: async (name, people) => {
      const result = await dialog.showMessageBox(win, {
        type: 'warning', buttons: ['Cancel', people.length ? 'Switch to Alya and delete' : 'Delete'],
        defaultId: 0, cancelId: 0, message: 'Delete ' + name + ' from your library?',
        detail: people.length ? 'Characters using this model will switch to Alya.\n\n' + people.join('\n')
          : 'No characters use this model. Deletion cannot be undone.',
      });
      return result.response === 1;
    },
  });
  win.once('closed', () => {
    panel.close();
    if (win === modelsWindow) { modelsWindow = null; models = null; }
  });
  win.once('ready-to-show', () => { if (current()) win.show(); });
  void win.loadURL(OVERLAY_ORIGIN + '/models.html');
}

// --- the tray ------------------------------------------------------------------------------

function trayIcon(): NativeImage {
  const size = 16;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x - 7.5, y - 7.5);
      const i = (y * size + x) * 4;
      if (d <= 7) {
        pixels[i] = 0xff;
        pixels[i + 1] = 0x7a;
        pixels[i + 2] = 0xc8;
        pixels[i + 3] = 0xff;
      }
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}

/** What the tray's menu on show was made from (tray.ts); null when it has to be made again whatever. */
let trayShown: TrayState | null = null;

function trayState(): TrayState {
  const ai = aiSettings();
  return {
    appearance: settings.appearance,
    visible: overlay?.isVisible() ?? false,
    signedIn: companion?.signedIn ?? false,
    liveTalk: talk?.active ?? false,
    voice: settings.voice,
    listening: mind?.call.active ?? false,
    notes: settings.notes,
    watching: mind?.screen.active ? mind.screen.toolName : null,
    savedVoices: voiceBook.savedCount,
    ai: TASKS.map((task) => ({ task, choice: ai[task], where: mind?.providers.where(task, task !== 'vision') ?? '' })),
    custom: ai.custom,
  };
}

const trayActs: TrayActs = {
  studio: openStudio,
  providers: openProviders,
  modules: openModules,
  models: openModels,
  setAppearance: (next) => {
    settings.appearance = next;
    fitOverlay();
    pushStatus();
  },
  showHer: () => showOverlay(),
  hideHer: () => hideOverlay(),
  typeToHer: () => setTalk(true),
  toggleLiveTalk: () => toggleLiveTalk(),
  toggleVoice: () => setVoice(!settings.voice),
  toggleListen: () => void toggleListen(),
  toggleNotes: () => {
    settings.notes = !settings.notes;
    saveSettings();
  },
  openNotes: () => void openNotes(),
  look: () => void companion.lookNow(),
  stopWatching: () => stopWatching(),
  setAi: (task, choice) => setAi(task, choice),
  ownCommand: () => {
    if (!settings.ai.custom) {
      // A starting point to edit: Ollama with a vision model, the picture as {image}.
      settings.ai = { ...settings.ai, custom: 'ollama run llava {image}' };
      saveSettings();
    }
    void shell.openPath(settingsStore.file());
  },
  talkToHer: () => (talk.active ? talk.nextLineIsHers() : toggleLiveTalk()),
  forgetVoices: () => {
    voiceBook.forgetAll();
    sendVoices();
    notice('Forgot every voice you named. Their voice prints are deleted from this computer.');
  },
  website: () => void shell.openExternal(WEB_URL),
  signIn: () => openSignIn(),
  signOut: () => void signOut(),
  quit: () => app.quit(),
  ticked: (act) => {
    trayShown = null;
    act();
    refreshTray();
  },
};

/** The tray's menu, made again only when what it shows has changed. */
function refreshTray(): void {
  if (!tray) return;
  const state = trayState();
  if (sameTray(trayShown, state)) return;
  trayShown = state;
  tray.setToolTip(trayToolTip(state));
  tray.setContextMenu(Menu.buildFromTemplate(trayMenu(state, trayActs)));
}

function setVoice(on: boolean): void {
  settings.voice = on;
  saveSettings();
  if (!on) send({ type: 'stop-voice' });
  pushStatus();
}

// --- messages from the windows --------------------------------------------------------------

function fromOverlay(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return overlay !== null && !overlay.isDestroyed() && event.sender === overlay.webContents &&
    isOwnPage(event.senderFrame?.url ?? '', 'overlay.html');
}

function fromSignIn(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return signInWindow !== null && !signInWindow.isDestroyed() && event.sender === signInWindow.webContents &&
    isOwnPage(event.senderFrame?.url ?? '', 'signin.html');
}

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');

async function showCharacters(): Promise<void> {
  if (!overlay || companion.switching) return;
  const owner = companion.core;
  if (!owner) return;
  try {
    const choices = await companion.characterChoices();
    if (owner !== companion.core || !overlay?.isVisible()) return;
    if (!choices.length) return notice('No characters available.');
    const items = characterMenu(choices, companion.characterId, (id) => {
      if (owner === companion.core) void companion.chooseCharacter(id);
    });
    Menu.buildFromTemplate(items).popup({ window: overlay });
  } catch {
    if (owner === companion.core) notice("Couldn't load your characters. Try again.");
  }
}

function listen(): void {
  ipcMain.handle('models:action', async (event, action: ModelsAction) => {
    if (!modelsWindow || modelsWindow.isDestroyed() || event.sender !== modelsWindow.webContents ||
      event.senderFrame !== modelsWindow.webContents.mainFrame ||
      !isOwnPage(event.senderFrame.url, 'models.html')) return null;
    return models?.act(action) ?? null;
  });
  ipcMain.handle('desk:characters', async (event) => {
    if (fromOverlay(event)) await showCharacters();
  });
  ipcMain.on('desk:expressions', (event, model: unknown, revision: unknown, list: unknown) => {
    if (fromOverlay(event)) companion.drawn(model, revision, list);
  });
  ipcMain.on('desk:retry-model', (event) => {
    if (fromOverlay(event)) void companion.refreshModel();
  });
  ipcMain.on('desk:appearance', (event) => {
    if (!fromOverlay(event) || !overlay) return;
    Menu.buildFromTemplate(appearanceMenu(settings.appearance, trayActs)).popup({ window: overlay });
  });
  ipcMain.on('desk:ready', (event) => {
    if (!fromOverlay(event)) return;
    pushStatus();
    companion.push();
    send({ type: 'live', ...talkView });
    send({ type: 'module', module: embeddedModules?.state() ?? null });
  });
  ipcMain.on('desk:hot', (event, rects: unknown) => {
    if (!fromOverlay(event)) return;
    hot = cleanRects(rects);
  });
  ipcMain.on('desk:hover', (event, inside: unknown) => {
    if (fromOverlay(event)) setHover(inside === true);
  });
  ipcMain.on('desk:drag', (event, phase: unknown) => {
    if (!fromOverlay(event) || !overlay) return;
    const pointer = screen.getCursorScreenPoint();
    if (phase === 'start') {
      const bounds = overlay.getBounds();
      drag = { pointer, window: { x: bounds.x, y: bounds.y }, width: bounds.width, height: bounds.height };
      applyMouse();
    } else if (phase === 'move' && drag) {
      const to = draggedTo(drag.window, drag.pointer, pointer);
      overlay.setBounds({ x: to.x, y: to.y, width: drag.width, height: drag.height });
    } else if (phase === 'end' && drag) {
      drag = null;
      fitOverlay();
      applyMouse();
    }
  });
  ipcMain.on('desk:talk', (event, open: unknown) => {
    if (fromOverlay(event)) setTalk(open === true);
  });
  ipcMain.handle('desk:history', async (event, before: unknown) => {
    if (!fromOverlay(event)) return [];
    try {
      return await companion.history(typeof before === 'string' && before ? before.slice(0, 64) : undefined);
    } catch (failure) {
      log('history failed', failure);
      return null;
    }
  });
  ipcMain.on('desk:say', (event, message: unknown) => {
    if (!fromOverlay(event)) return;
    const clean = text(message, 2000).trim();
    if (!clean) return;
    if (focus?.active) {
      void handleFocusSay(clean);
      return;
    }
    void companion.say(clean);
  });
  ipcMain.on('desk:hush', (event) => {
    if (!fromOverlay(event)) return;
    focusAbort?.abort();
    focusAbort = null;
    companion.hush();
    send({ type: 'stop-voice' });
    if (talk.active) talk.interrupt();
  });
  ipcMain.on('desk:live', (event, what: unknown) => {
    if (!fromOverlay(event)) return;
    if (what === 'toggle') toggleLiveTalk();
    else if (what === 'mute') talk.toggleMute();
  });
  ipcMain.on('desk:audio', (event, samples: unknown, source: unknown) => {
    if (!fromOverlay(event)) return;
    if (!(samples instanceof Float32Array) || samples.length === 0 || samples.length > MAX_AUDIO_SAMPLES) return;
    if (source === 'app') {
      mind.call.hearThem(samples);
      return;
    }
    // Whisper consumes the samples before the call recorder can transfer the buffer.
    if (talk.active && talkMic) liveHearing.hear(samples);
    mind.call.hearYou(samples);
  });
  ipcMain.on('desk:listen', (event) => {
    if (fromOverlay(event)) void toggleListen();
  });
  ipcMain.on('desk:stop-watching', (event) => {
    if (fromOverlay(event)) stopWatching();
  });
  ipcMain.on('desk:name-voice', (event, id: unknown, name: unknown) => {
    if (!fromOverlay(event) || typeof id !== 'number' || !Number.isInteger(id) || typeof name !== 'string') return;
    if (voiceBook.name(id, name.slice(0, MAX_NAME_CHARS))) {
      log('voices: a voice was named');
      sendVoices();
    }
  });
  ipcMain.on('desk:look', (event) => {
    if (fromOverlay(event)) void companion.lookNow();
  });
  ipcMain.on('desk:look-menu', (event) => {
    if (!fromOverlay(event) || !overlay) return;
    if (!companion.signedIn) {
      openSignIn();
      return;
    }
    const watching = mind?.screen.active ? mind.screen.toolName : null;
    Menu.buildFromTemplate(
      lookMenu(watching, {
        look: () => void companion.lookNow(),
        startWatching: () => void startWatchingFromMenu(),
        stopWatching: () => stopWatching(),
      }),
    ).popup({ window: overlay });
  });
  ipcMain.on('desk:open-notes', (event) => {
    if (fromOverlay(event)) void openNotes(listenView.notesPath);
  });
  ipcMain.on('desk:playback', (event, id: unknown, status: unknown, duration: unknown) => {
    if (!fromOverlay(event) || typeof id !== 'string') return;
    if (status !== 'started' && status !== 'ended' && status !== 'failed') return;
    if (pendingVoice?.id === id) pendingVoice = null;
    if (status === 'started') playing.set(id, Date.now());
    else if (playing.delete(id)) voiceTailUntil = Date.now() + VOICE_TAIL_MS;
    talk.playback(id, status, typeof duration === 'number' && Number.isFinite(duration) ? duration : undefined);
    if (status !== 'started') companion.tick();
  });
  ipcMain.on('desk:undo-send', (event, id: unknown) => {
    if (fromOverlay(event)) companion.undoSend(text(id, 80));
  });
  ipcMain.on('desk:answer-ask', (event, id: unknown, answer: unknown) => {
    if (fromOverlay(event)) void companion.answerAsk(text(id, 100), text(answer, 1000));
  });
  ipcMain.on('desk:dismiss-ask', (event, id: unknown) => {
    if (fromOverlay(event)) companion.dismissAsk(text(id, 100));
  });
  ipcMain.on('desk:voice', (event) => {
    if (fromOverlay(event)) setVoice(!settings.voice);
  });
  ipcMain.on('desk:open-modules', (event) => {
    if (fromOverlay(event)) openModules();
  });
  ipcMain.on('desk:module-action', (event, command: unknown) => {
    if (!fromOverlay(event) || !embeddedModules || !command || typeof command !== 'object') return;
    const type = (command as { type?: unknown }).type;
    if (type === 'stop' || type === 'next' || type === 'open') {
      void embeddedModules.act({ type });
    } else if (type === 'mute') {
      const muted = (command as { muted?: unknown }).muted === true;
      if (!muted && !settings.voice) setVoice(true);
      if (muted) send({ type: 'stop-voice' });
      void embeddedModules.act({ type, muted });
    } else if (type === 'mode') {
      const mode = (command as { mode?: unknown }).mode;
      if (mode === 'active' || mode === 'company' || mode === 'quiet' || mode === 'review') void embeddedModules.act({ type, mode });
    } else if (type === 'ask' || type === 'correct') {
      const question = text((command as { text?: unknown }).text, 240);
      if (question || type === 'correct') void embeddedModules.act({ type, text: question });
    }
  });
  ipcMain.on('desk:hide', (event) => {
    if (fromOverlay(event)) hideOverlay();
  });
  ipcMain.on('desk:sign-in', (event) => {
    if (fromOverlay(event)) openSignIn();
  });

  ipcMain.on('signin:ready', (event) => {
    if (fromSignIn(event)) pushSignIn();
  });
  ipcMain.on('signin:google', (event) => {
    if (!fromSignIn(event)) return;
    void signIn(() =>
      account.signInWithGoogle(async (url) => {
        if (!signInWindow || (welcomeWindow && welcome.view().mode !== 'account')) return;
        signInNote = 'Finish signing in in your browser…';
        pushSignIn();
        await shell.openExternal(url);
      }),
    );
  });
  ipcMain.on('signin:password', (event, email: unknown, password: unknown) => {
    if (!fromSignIn(event)) return;
    void signIn(() => account.signInWithPassword(text(email, 320), text(password, 200)));
  });
  ipcMain.on('signin:cancel', (event) => {
    if (fromSignIn(event)) account.cancelSignIn();
  });
}

// --- locking the windows down ------------------------------------------------------------

function lockDown(): void {
  const web = session.defaultSession;
  // The windows never use the network: this process does the talking.
  web.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*', 'file://*/*'] },
    (_details, callback) => callback({ cancel: true }),
  );
  // The two conversation windows can ask for audio. The stage and sign-in page cannot.
  const micFor = (contents: Electron.WebContents | null, permission: string) =>
    permission === 'media' && !!contents && (
      (overlay !== null && !overlay.isDestroyed() && contents === overlay.webContents) ||
      (welcomeWindow !== null && !welcomeWindow.isDestroyed() && contents === welcomeWindow.webContents &&
        welcome.view().mode === 'local' && welcome.view().speech === 'ready')
    );
  web.setPermissionRequestHandler((contents, permission, callback, details) => {
    const audioOnly = !('mediaTypes' in details) || (details.mediaTypes ?? []).every((t) => t === 'audio');
    callback(micFor(contents, permission) && audioOnly);
  });
  web.setPermissionCheckHandler((contents, permission) => micFor(contents, permission));
  // Windows and macOS: the computer's sound for listen-in, asked for by the overlay as a screen
  // share whose picture it drops at once. Only while listening in.
  web.setDisplayMediaRequestHandler((request, callback) => {
    const fromUs = overlay !== null && !overlay.isDestroyed() && request.frame?.url.startsWith(OVERLAY_ORIGIN) === true;
    if (!fromUs || !(mind?.call.active ?? false) || process.platform === 'linux') {
      callback({});
      return;
    }
    void desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        const first = sources[0];
        if (first) callback({ video: first, audio: 'loopback' });
        else callback({});
      })
      .catch(() => callback({}));
  });
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
  protocol.handle(SCHEME, async (request) => {
    const page = request.method === 'GET' ? pageFor(request.url) : null;
    if (page === null) {
      if (models?.assets.owns(request.url)) return models.assets.serve(request);
      if (overlay && companion) return companion.avatars.serve(request);
      return new Response('Not found', { status: 404 });
    }
    try {
      const folder = page.root === 'app' ? APP_DIR : RENDERER_DIR;
      const bytes = await readFile(path.join(folder, page.relative));
      return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': page.contentType, ...page.headers } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

// --- starting --------------------------------------------------------------------------------

async function start(): Promise<void> {
  log(`start ${app.getVersion()} ${process.platform} ${process.arch} electron ${process.versions.electron}`);
  if (process.platform === 'darwin') app.dock?.hide();
  lockDown();
  listen();
  const folder = app.getPath('userData');
  const bundledWhisper = app.isPackaged && process.platform === 'win32'
    ? path.join(process.resourcesPath, 'whisper')
    : undefined;
  speech = new LocalSpeech(path.join(folder, 'models'),
    bundledWhisper && existsSync(bundledWhisper) ? bundledWhisper : undefined);
  ipcMain.handle('welcome', (event, action: unknown, arg: unknown, extra: unknown) => {
    if (!welcomeWindow || welcomeWindow.isDestroyed() || event.sender !== welcomeWindow.webContents ||
      event.senderFrame !== event.sender.mainFrame || !isOwnPage(event.senderFrame?.url ?? '', 'welcome.html')) return;
    return welcome.act(action, arg, extra);
  });
  ipcMain.handle('studio', (event, action: unknown, input: unknown, create: unknown) => {
    const win = studioWindow;
    if (!win || !studio || win.isDestroyed() || event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame || !isOwnPage(event.senderFrame?.url ?? '', 'studio.html')) return;
    if (action === 'close') return win.close();
    return studio.act(action, input, create);
  });
  ipcMain.handle('providers', (event, action: unknown, input: unknown) => {
    const win = providerWindow;
    if (!win || !providerAbort || win.isDestroyed() || event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame || !isOwnPage(event.senderFrame?.url ?? '', 'providers.html')) return;
    if (action === 'close') return win.close();
    return connections.act(action, input, providerAbort.signal);
  });
  await launchWelcome(false);
}

function copySetup(message: string): boolean {
  try {
    clipboard.writeText(message);
    return clipboard.readText().replace(/\r\n/g, '\n') === message;
  } catch { return false; }
}

function changeProfile(userId: string | null): void {
  studioWindow?.destroy();
  providerWindow?.destroy();
  connections?.close();
  connections = new Connections(app.getPath('userData'), userId, keychain, {
    speech, copy: copySetup, notice, modules: openModules,
    welcome: () => welcome, character: () => companion?.characterName ?? '',
    canChange: () => userId ? !companion.busy && !talk.active && !mind.call.active
      : welcome.view().agent !== 'responding',
  });
}

function openStudio(): void {
  if (studioWindow) { studioWindow.show(); studioWindow.focus(); return; }
  if (providerWindow) { providerWindow.focus(); return; }
  const owner = connections;
  const connected = owner.profile.connected;
  const core = connected ? companion.core : null;
  const id = connected ? companion.characterId : null;
  if (connected && (!core || !id)) return notice('Choose a character first.');
  const active = () => owner === connections && (connected ? core === companion.core && id === companion.characterId
    : welcome.view().mode === 'local');
  const busy = () => connected ? companion.busy || talk.active || mind.call.active : welcome.view().agent === 'responding';
  if (busy()) return notice('Finish the current conversation turn or call first.');
  const win = new BrowserWindow({
    title: 'HeySimp · Character studio', width: 780, height: 780, minWidth: 480, minHeight: 540,
    show: false, autoHideMenuBar: true, backgroundColor: '#f8f3fc',
    parent: welcomeWindow ?? undefined, modal: !!welcomeWindow,
    webPreferences: { preload: path.join(PRELOAD_DIR, 'studio.js'), contextIsolation: true, nodeIntegration: false,
      sandbox: true, spellcheck: false, devTools: !app.isPackaged },
  });
  studioWindow = win;
  const editor = studio = new Studio({
    connections: owner, welcome, active, busy,
    account: core && id ? {
      worker: core.worker,
      editor: new AccountStudio(core, id, () => active() && !busy() && !win.isDestroyed(),
        studioCache(path.join(app.getPath('userData'), 'studio'), keychain)),
      saved: async (row) => {
        if (row.id === id) companion.editedCharacter(row);
        else await companion.chooseCharacter(row.id);
        if (companion.core === core) notice(companion.characterId === row.id
          ? 'Character saved.' : 'Saved. Choose your new character from the character menu.');
      },
    } : undefined,
    pick: async () => {
      const chosen = await dialog.showOpenDialog(win, {
        title: 'Import a character card', properties: ['openFile'],
        filters: [{ name: 'Character cards', extensions: ['png', 'json', 'charx', 'txt'] }],
      });
      return chosen.canceled ? null : chosen.filePaths[0] ?? null;
    },
    destination: async () => {
      const chosen = await dialog.showSaveDialog(win, {
        title: 'Export character card', defaultPath: 'Character.json',
        filters: [{ name: 'Character Card V2', extensions: ['json'] }],
      });
      return chosen.canceled ? null : chosen.filePath ?? null;
    },
  });
  win.once('ready-to-show', () => win.show());
  win.once('closed', () => {
    editor.close();
    if (studioWindow === win) { studioWindow = null; studio = undefined; }
  });
  void win.loadURL(OVERLAY_ORIGIN + '/studio.html').catch(() => {
    if (!win.isDestroyed()) win.destroy();
  });
}

function openProviders(): void {
  if (studioWindow) { studioWindow.focus(); return; }
  if (providerWindow) { providerWindow.show(); providerWindow.focus(); return; }
  const win = new BrowserWindow({
    title: 'HeySimp · AI & voice', width: 540, height: 700, minWidth: 375, minHeight: 460, show: false,
    parent: welcomeWindow ?? undefined, modal: !!welcomeWindow, autoHideMenuBar: true,
    backgroundColor: '#f8f3fc',
    webPreferences: { preload: path.join(PRELOAD_DIR, 'providers.js'), contextIsolation: true,
      nodeIntegration: false, sandbox: true, spellcheck: false, devTools: !app.isPackaged },
  });
  providerWindow = win;
  const task = providerAbort = new AbortController();
  win.once('ready-to-show', () => win.show());
  win.once('closed', () => {
    task.abort();
    if (providerWindow === win) { providerAbort = undefined; providerWindow = null; }
  });
  void win.loadURL(OVERLAY_ORIGIN + '/providers.html').catch(() => {
    if (!win.isDestroyed()) win.destroy();
  });
}

async function handleFocusSay(message: string): Promise<void> {
  if (!focus?.active || !companion?.signedIn) return;
  focusAbort?.abort();
  const controller = new AbortController();
  focusAbort = controller;
  moduleAskRouting = true;
  send({ type: 'writing', text: 'Thinking…' });
  try {
    const res = await focus.reply(message, controller.signal);
    if (controller.signal.aborted || focusAbort !== controller) {
      send({ type: 'writing', text: '' });
      return;
    }
    if (!res?.text) {
      send({ type: 'writing', text: '' });
      return;
    }
    const state = embeddedModules?.state();
    if (state) moduleSpokenKey = `${state.runId}:${state.caption.trim() || res.text}`;
    await companion.speakFocusReply(res.text, res.emotion, { aloud: settings.voice && !state?.offline });
  } finally {
    moduleAskRouting = false;
    if (focusAbort === controller) focusAbort = null;
  }
}

function openModules(): void {
  if (embeddedModules) {
    embeddedModules.open();
    return;
  }
  const dev = !app.isPackaged;
  const directory = dev ? path.join(ROOT, '..', 'companion', 'dist') : path.join(process.resourcesPath, 'modules');
  const entry = path.join(directory, 'embedded.cjs');
  if (!existsSync(entry)) {
    dialog.showErrorBox('Modules unavailable', 'This copy is missing its module library. Build companion or download HeySimp again.');
    return;
  }
  try {
    // Load the embedded single-process module host (no detached 2nd Electron process).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const loaded = require(entry) as {
      startEmbeddedModules?: (
        el: typeof electron,
        opts: {
          distDir: string;
          onModuleRun: (state: ModuleOverlayView | null) => void;
          hasDesktopVoice?: () => boolean;
          desktopCharacter?: () => { name: string; personality?: string; speakingStyle?: string; userName?: string } | null;
          accountChat?: () => {
            label: string;
            chat: (
              messages: readonly { role: 'system' | 'user' | 'assistant'; content: string }[],
              opts: { maxTokens: number; signal?: AbortSignal },
            ) => Promise<string | null>;
          } | null;
          sealer?: Sealer;
        },
      ) => EmbeddedModulesHost;
    };
    if (typeof loaded.startEmbeddedModules !== 'function') throw Error('embedded modules entry missing');
    moduleSpokenKey = '';
    embeddedModules = loaded.startEmbeddedModules(electron, {
      distDir: directory,
      hasDesktopVoice: () => Boolean(companion?.signedIn && companion?.voice),
      desktopCharacter: () => {
        const p = companion?.characterPersona;
        return p ? { ...p, ...(userFirstName ? { userName: userFirstName } : {}) } : null;
      },
      accountChat: () => {
        const core = companion?.core;
        if (!core) return null;
        return {
          label: `HeySimp · ${companion.characterName || 'Account'}`,
          chat: async (messages, opts) => {
            const activeCore = companion?.core;
            if (!activeCore) return null;
            const profile = await activeCore.store.getProfile().catch(() => null);
            const model = modelFor(profile?.chatModel) || DEFAULT_CHAT_MODEL;
            const stream = await activeCore.worker.chat(
              { model, messages: [...messages], feature: 'chat', maxTokens: opts.maxTokens, temperature: 0.7 },
              opts.signal,
            );
            let out = '';
            for await (const chunk of stream) out += chunk;
            return out.trim() || null;
          },
        };
      },
      sealer: keychain,
      onModuleRun: (state) => {
        focus?.onModuleState(state);
        send({ type: 'module', module: state });
        if (!state || state.status !== 'running') {
          moduleSpokenKey = '';
          return;
        }
        const rawCaption = state.caption.trim();
        if (!rawCaption || moduleAskRouting) return;
        const key = `${state.runId}:${rawCaption}`;
        if (key === moduleSpokenKey) return;
        moduleSpokenKey = key;
        const parsed = focus ? focus.recordCallout(rawCaption) : parseEmotionPrefix(rawCaption);
        if (!parsed.text) return;
        void companion?.speakFocusReply(parsed.text, parsed.emotion, {
          aloud: !state.muted && settings.voice && !state.offline,
          skipIfSpeaking: true,
        });
      },
    });
    embeddedModules.open();
  } catch (failure) {
    log('modules: failed to open embedded host', failure);
    dialog.showErrorBox('Modules unavailable', 'Could not open the module library.');
  }
}

function leaveLogin(): void {
  signInWindow?.close();
  account?.cancelSignIn();
  if (account) void account.supabase.auth.stopAutoRefresh();
}

async function launchWelcome(reset: boolean): Promise<void> {
  changeProfile(null);
  const instance = new Welcome({
    profile: connections.profile,
    studio: openStudio,
    providers: openProviders,
    ollama: () => connections.quickOllama(),
    folder: path.join(app.getPath('userData'), 'local'),
    speech,
    push: (view) => {
      if (welcomeWindow && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send('welcome:view', view);
    },
    copy: copySetup,
    connect: async () => { await connectAccount(true); },
    back: leaveLogin,
    modules: openModules,
  });
  welcome = instance;
  if (reset) await instance.choose('home');
  if (instance.view().mode === 'account') {
    try { if (await connectAccount(false)) return; } catch { log('Account restore unavailable.'); }
    await instance.choose('home');
  }
  instance.resume();
  const win = new BrowserWindow({
    width: 848, height: 582, minWidth: 540, minHeight: 540, show: false, autoHideMenuBar: true,
    backgroundColor: '#1b1325', title: 'HeySimp',
    webPreferences: { preload: path.join(PRELOAD_DIR, 'welcome.js'), contextIsolation: true,
      nodeIntegration: false, sandbox: true, spellcheck: false, devTools: !app.isPackaged },
  });
  welcomeWindow = win;
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (welcomeWindow !== win) return;
    welcomeWindow = null;
    instance.close();
    app.quit();
  });
  await win.loadURL(OVERLAY_ORIGIN + '/welcome.html');
}

let connecting = false;
async function connectAccount(interactive: boolean): Promise<boolean> {
  if (connecting || welcome.view().mode !== 'account') return false;
  connecting = true;
  try {
    if (!account) account = new Account(path.join(app.getPath('userData'), 'account.json'), keychain);
    else await account.supabase.auth.startAutoRefresh();
    const kept = await account.session();
    if (welcome.view().mode !== 'account') { leaveLogin(); return false; }
    if (!kept) {
      if (interactive) openSignIn();
      return false;
    }
    welcome.connected();
    welcome.close();
    const old = welcomeWindow;
    welcomeWindow = null;
    old?.destroy();
    signInWindow?.close();
    try {
      await startConnected(interactive, kept.user.id, firstName(kept.user.user_metadata));
    } catch (error) {
      log('Unable to initialize account desktop', error);
      endConnected();
      dialog.showErrorBox('HeySimp', 'Could not open your character. Check the connection, then try signing in again.');
    }
    return true;
  } finally { connecting = false; }
}

let unsubscribe: (() => void) | undefined;
function endConnected(): void {
  unsubscribe?.();
  unsubscribe = undefined;
  screen.off('display-metrics-changed', fitOverlay);
  screen.off('display-removed', fitOverlay);
  watchHover(false);
  globalShortcut.unregisterAll();
  tray?.destroy();
  tray = null;
  trayShown = null;
  talk?.end();
  listenAudio?.stop();
  focusAbort?.abort();
  focusAbort = null;
  focus?.onModuleState(null);
  focus = null;
  mind?.stopWatching();
  companion?.stop();
  if (hearingRest) clearTimeout(hearingRest);
  hearing?.close();
  liveHearing?.close();
  overlay?.destroy();
  overlay = null;
  modelsWindow?.destroy();
  modelsWindow = null;
  signInWindow?.destroy();
  signInWindow = null;
  playing.clear();
  pendingVoice = null;
  talkOpen = false;
  hot = [];
  hover = false;
  void launchWelcome(true);
}

async function startConnected(first: boolean, userId: string, userName: string): Promise<void> {
  changeProfile(userId);
  userFirstName = userName;
  settings = settingsStore.load();
  liveHearing = new WhisperTalk(speech, notice);
  hearing = new Hearing(path.join(app.getPath('userData'), 'models'), {
    log: (text) => log(text),
    stopped: (failure) => {
      log('hearing: its thread stopped', failure);
      sendVoices();
      if (mind.call.active) notice('She stopped hearing the call. Turn listen-in off and on again.');
    },
  });
  speaker = new SpeakerModel(path.join(app.getPath('userData'), 'models'), hearing);
  voiceStore = new VoiceStore(path.join(app.getPath('userData'), 'voices.sealed'), keychain);
  voiceBook = new VoiceBook(voiceStore.load(), (saved) => {
    try {
      voiceStore.save(saved);
    } catch (failure) {
      log('voices: saving failed', failure);
    }
    refreshTray();
  });
  companion = new Companion({
    createWorker: options => connections.worker(options),
    token: (userId) => account.tokenFor(userId),
    supabase: account.supabase,
    inCall: () => talk.active || mind.call.active,
    speaking: () => herVoice() || !!(pendingVoice && pendingVoice.until > Date.now()),
    onCharacterChanged: () => {
      studioWindow?.close();
      modelsWindow?.close();
      // Also invalidate a listen-in that was still preparing the microphone.
      listenAudio.stop();
      mind.resetCharacter();
    },
    onView: (view: CompanionView) => {
      send({ type: 'view', ...view });
      refreshTray();
    },
    onWriting: (writing) => send({ type: 'writing', text: writing }),
    onSaid: (said) => {
      pendingVoice = said.audio ? { id: said.id, until: Date.now() + 9000 } : null;
      send({ type: 'said', ...said });
    },
    voiceOn: () => settings.voice,
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    visible: () => overlay?.isVisible() ?? false,
    sayInTalk: (note, outcome) => (talk.active ? (note ? talk.sayUpdate(note, outcome) : false) : null),
    notify: (title, body) => {
      if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
    },
    extraContext: () => {
      const sections = mind?.sections() ?? [];
      const mod = moduleContextSection(embeddedModules?.state() ?? null);
      return mod ? [...sections, mod] : sections;
    },
    captureScreen,
    notice: (text) => notice(text),
    log: (text) => log(text),
    see: async (image, question, account, signal) => (await mind.look(Buffer.from(image, 'base64'), question, account, signal)).text,
    speak: (note, aloud) => mind.speak('report', note, aloud),
  });
  focus = new FocusSession({
    askModule: (message, timeoutMs) =>
      embeddedModules
        ? embeddedModules.ask(message, timeoutMs)
        : Promise.resolve({ status: 'unavailable', reason: 'No active module.' }),
    summarizeMatch: (timeoutMs) => (embeddedModules ? embeddedModules.summarizeMatch(timeoutMs) : Promise.resolve('')),
    setLastMatchSummary: (summary) => embeddedModules?.setLastMatchSummary(summary),
    fallbackChat: async (messages, signal) => {
      const core = companion.core;
      if (!core) return null;
      const profile = await core.store.getProfile().catch(() => null);
      const model = modelFor(profile?.chatModel) || DEFAULT_CHAT_MODEL;
      const stream = await core.worker.chat(
        { model, messages: [...messages], feature: 'chat', maxTokens: 220, temperature: 0.7 },
        signal,
      );
      let out = '';
      for await (const chunk of stream) out += chunk;
      return out.trim() || null;
    },
    persona: () => {
      const p = companion.characterPersona;
      return p ? { ...p, ...(userFirstName ? { userName: userFirstName } : {}) } : null;
    },
    saveEpisode: async (summary, startedAt, endedAt) => {
      const core = companion.core;
      const characterId = companion.characterId;
      if (!core || !characterId) return;
      await core.store.addEpisode(characterId, { summary, startedAt, endedAt });
    },
    onEnterFocus: () => {
      if (mind?.screen.active) stopWatching();
    },
    log: (text) => log(text),
  });
  if (embeddedModules?.state()) focus.onModuleState(embeddedModules.state());
  listenAudio = new ListenAudioRouter({
    appSound: new AppSound((samples) => mind.call.hearThem(samples)),
    callAppSound: new CallAppSound((samples) => mind.call.hearThem(samples)),
    isActive: () => mind.call.active,
    view: () => listenView,
    setWindowLoopback: (on) => send({ type: 'app-sound', on }),
    onFailedToStart: () => {
      void stopListening();
    },
    notice,
    log,
  });
  mind = new Mind({
    ai: {
      settings: aiSettings,
      server: () => companion.core?.worker ?? null,
      onFound: () => refreshTray(),
      log: (text) => log(text),
    },
    name: () => userFirstName,
    character: () => companion.characterName ?? '',
    // In a talk: resolved once the talk says whether they heard it, so one spoken over is not counted as said.
    say: (note, aloud, signal) =>
      talk.active
        ? new Promise<string | null>((resolve) => {
            if (!talk.sayUpdate(note, (said) => resolve(said ? note : null), signal)) resolve(null);
          })
        : companion.sayAside(note, aloud, signal),
    herBusy: () => herVoice() || (talk.active && talkView.phase !== 'listening'),
    mood: (emotion) => send({ type: 'mood', emotion }),
    call: {
      them: hearing.channel(true),
      you: hearing.channel(false),
      voices: {
        startCall: () => voiceBook.startCall(),
        place: (audio, text) => (speaker.ready ? voiceBook.placeLine(speaker.print(audio), text) : null),
        label: (line) => voiceBook.lineLabel(line),
        endCall: () => voiceBook.endCall(),
      },
      othersSpoke: () => talk?.othersSpoke(),
      herVoice,
    },
    notes: {
      notesWanted: () => settings.notes,
      notesFolder: () => path.join(app.getPath('documents'), 'HeySimp Notes'),
      // Whose call it is, settled as it starts: the account signed in and her
      // character on stage then. Notes can take minutes to write after a call,
      // and her memory of it must not go to whoever is signed in by then.
      owner: () => {
        const core = companion.core;
        const characterId = companion.characterId;
        if (!core || !characterId) return null;
        // A new sign-in makes a new core, the same person's included.
        const present = () => companion.core === core;
        return {
          present,
          remember: async (brief, startedAt, endedAt) => {
            if (!present()) return;
            await core.store.addEpisode(characterId, {
              summary: `${LISTENED_CALL_LABEL}${brief}`.slice(0, 600),
              startedAt: new Date(startedAt),
              endedAt: new Date(endedAt),
            });
            log('listen-in: call remembered');
          },
        };
      },
    },
    answeringLate: () => {
      log('listen-in: a line her name check missed was to her; she answers it');
      talk.answeringLate();
    },
    answerFocus: async (words, signal) => {
      if (!focus?.active) return null;
      moduleAskRouting = true;
      try {
        const res = await focus.reply(words, signal);
        if (!res?.text || signal.aborted) return null;
        const state = embeddedModules?.state();
        if (state) moduleSpokenKey = `${state.runId}:${state.caption.trim() || res.text}`;
        await companion.speakFocusReply(res.text, res.emotion, { aloud: settings.voice && !state?.offline });
        return res.text;
      } finally {
        moduleAskRouting = false;
      }
    },
    capture: captureForWatch,
    onWatchView: (view) => {
      const changed = view.on !== watchView.on;
      watchView = view;
      send({ type: 'watch', ...view });
      if (changed) refreshTray();
    },
    onListenView: (view) => {
      const saved = view.notes === 'saved' && listenView.notes !== 'saved';
      const failed = view.notes === 'failed' && listenView.notes !== 'failed';
      listenView = view;
      send({ type: 'listen', ...view });
      sendVoices();
      refreshTray();
      if (saved) {
        send({ type: 'notice', text: '📝 Call notes saved in Documents › HeySimp Notes' });
        if (Notification.isSupported()) {
          const note = new Notification({ title: 'Call notes saved', body: path.basename(view.notesPath), silent: true });
          note.on('click', () => void openNotes(view.notesPath));
          note.show();
        }
      }
      if (failed) send({ type: 'notice', text: "Couldn't write the call notes this time." });
    },
    log: (text) => log(text),
  });
  void mind.providers.warm();
  talk = new LiveTalk({
    core: () => companion.core,
    characterId: () => companion.characterId,
    voice: () => companion.voice,
    hearing: liveHearing,
    context: () => companion.context(),
    route: (message, turn) => companion.noteFor(message, turn),
    answered: (turn) => companion.answered(turn),
    expressions: () => companion.expressions,
    play: (id, audio, face) => send({ type: 'play', id, audio, face }),
    stopPlayback: () => send({ type: 'stop-voice' }),
    microphone: (on) => {
      talkMic = on;
      applyMic();
    },
    onACall: () => mind?.call.active ?? false,
    herName: () => companion.characterName,
    onLine: (line) => {
      companion.noteLine(line);
      mind?.talkLine(line.speaker, line.text, line.id);
    },
    onUnline: (id) => companion.forgetLine(id),
    focusReply: (message, signal) => (focus?.active ? focus.asLiveTalkReply(message, signal) : null),
    onView: (view) => {
      if (view.note && view.note !== talkView.note) log('live talk:', view.phase, view.note);
      talkView = view;
      send({ type: 'live', ...view });
      refreshTray();
      if (view.phase === 'idle') restHearingLater();
      if (view.phase === 'listening' || view.phase === 'idle') companion.tick();
    },
  });
  createOverlay();
  screen.on('display-metrics-changed', fitOverlay);
  screen.on('display-removed', fitOverlay);
  try {
    tray = new Tray(trayIcon());
  } catch {
    tray = null;
  }
  shortcutWorks = globalShortcut.register(TYPE_SHORTCUT, () => setTalk(!talkOpen));
  globalShortcut.register(LIVE_SHORTCUT, () => toggleLiveTalk());
  globalShortcut.register(HIDE_SHORTCUT, () => (overlay?.isVisible() ? hideOverlay() : showOverlay()));
  globalShortcut.register(MUTE_SHORTCUT, () => setVoice(!settings.voice));
  globalShortcut.register(LISTEN_SHORTCUT, () => void toggleListen());
  globalShortcut.register(LOOK_SHORTCUT, () => void companion.lookNow());
  globalShortcut.register(HER_SHORTCUT, () => {
    if (talk.active) talk.nextLineIsHers();
    else toggleLiveTalk();
  });
  refreshTray();

  let activeUserId = userId;
  unsubscribe = account.onChange((signedIn, newSignIn) => {
    const nextUserId = signedIn?.user.id ?? '';
    if (signedIn && activeUserId === nextUserId && !newSignIn) return;
    if (!signedIn || activeUserId !== nextUserId || newSignIn) {
      // Finish the old call with its own name. A fresh sign-in gets a fresh core
      // even for the same person. Token refreshes keep the current one.
      void stopListening();
      talk.end();
      send({ type: 'stop-voice' });
      mind?.resetAccount();
      modelsWindow?.close();
      pendingVoice = null;
      playing.clear();
      companion.stop();
    }
    userFirstName = firstName(signedIn?.user.user_metadata);
    activeUserId = nextUserId;
    if (signedIn) {
      changeProfile(signedIn.user.id);
      void startCompanion(signedIn.user.id).then(pushStatus);
    }
    else if (welcomeWindow === null) endConnected();
  });
  const launched = overlay;
  await startCompanion(userId);
  if (!overlay || overlay !== launched || companion.owner !== userId) return;
  pushStatus();
  if (first) {
    const current = overlay;
    const choose = () => { if (current === overlay && companion.owner === userId) void showCharacters(); };
    if (current.isVisible()) choose();
    else current.once('show', choose);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = signInWindow ?? welcomeWindow;
    if (!win) return showOverlay();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.on('window-all-closed', () => undefined);
  // Quitting mid-call or with modules running: save the call and shut down embedded modules cleanly.
  app.on('before-quit', (event) => {
    const needsCallSave = mind?.call.active ?? false;
    const needsModulesClose = embeddedModules !== null;
    if (savedBeforeQuit || (!needsCallSave && !needsModulesClose)) return;
    event.preventDefault();
    savedBeforeQuit = true;
    const tasks: Promise<unknown>[] = [];
    if (needsCallSave) {
      log('quit while listening in: saving the call first');
      tasks.push(stopListening());
    }
    if (embeddedModules) {
      const closing = embeddedModules;
      embeddedModules = null;
      tasks.push(closing.close().catch(() => undefined));
    }
    void Promise.race([Promise.all(tasks), new Promise((resolve) => setTimeout(resolve, QUIT_SAVE_MS))]).finally(() => app.quit());
  });
  app.on('will-quit', () => {
    screen.off('display-metrics-changed', fitOverlay);
    screen.off('display-removed', fitOverlay);
    watchHover(false);
    globalShortcut.unregisterAll();
    tray?.destroy();
    tray = null;
    talk?.end();
    listenAudio?.stop();
    mind?.stopWatching();
    companion?.stop();
    if (hearingRest) clearTimeout(hearingRest);
    hearing?.close();
    liveHearing?.close();
    welcome?.close();
    connections?.close(true);
    speech?.close();
  });
  void app.whenReady().then(start).catch((error) => {
    log('Unable to launch', error);
    dialog.showErrorBox('HeySimp', 'Could not open HeySimp. Please close it and try again.');
    app.quit();
  });
}

