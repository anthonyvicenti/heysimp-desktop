/**
 * HeySimp Desktop — Unified Single-Overlay + One-Settings-Modal Main Process.
 *
 * Both HeySimp (cloud account) and Local Mode (Whisper + Pocket TTS + local
 * Ollama / llama-server) run on the exact same transparent floating desktop
 * overlay. One unified Settings modal (`settings.html`) handles mode switching,
 * inline sign-in, character switching & personality, starter & custom models
 * (plus Pro2D photo-to-model submission), voices (HeySimp & Pocket TTS cloning),
 * embedded Modules, and 4-tier hardware-aware AI Engine setup.
 *
 * All windows stay zero-network under strict CSP; credentials, network calls,
 * speech models, and local LLM processes live strictly in this main process.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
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
import { centerWindowBounds, cleanRects, draggedTo, type Point, pointInRects, type Rect } from '../lib/geometry';
import { DEFAULT_LOCAL_LLM_BACKEND, findModelOptionByGguf, type HardwareTierId, type LocalLlmBackend, tierSpec } from '../lib/hardware';
import { type ModuleOverlayCommand, type ModuleOverlayView, type OverlayEvent } from '../lib/ipc';
import type { AppMode, ModulesState, SettingsAction, SettingsTab, SignInState } from '../lib/settingsModal';
import { Account, type Sealer, SignInProblem } from './account';
import { AppSound } from './appSound';
import { CallAppSound } from './callAppSound';
import { Companion, type CompanionView } from './companion';
import { WEB_URL, WORKER_URL } from './config';
import { Connections } from './connections';
import { FocusSession, parseEmotionPrefix } from './focusMode';
import { probeHardware } from './hardwareProbe';
import { Hearing, SAMPLE_RATE } from './hearing';
import { ListenAudioRouter } from './listenRouter';
import { LocalCompanion } from './localCompanion';
import { LocalLlm } from './localLlm';
import { LocalSpeech } from './localSpeech';
import { LocalTalk } from './localTalk';
import type { ListenView } from './mind/callSense';
import { Mind } from './mind/mind';
import { type AiSettings, type Task } from './mind/providers';
import type { WatchView } from './mind/screenSense';
import { ModelCleanup } from './modelCleanup';
import { type ModuleAskResult, moduleContextSection } from './moduleContext';
import { PocketTts } from './pocketTts';
import { captureForWatch, captureScreen as captureScreenForOverlay } from './screenCapture';
import { LOOK_MAX_TOKENS, lookMessages, lookReply } from './screenLook';
import { SettingsHub, type ModulesBridgePort } from './settingsHub';
import { createMainLogger, type Settings, SettingsStore } from './settingsStore';
import { skydiveBounds, SkydiveCompanion } from './skydive';
import { watchSkydive } from './skydiveProbe';
import { StarterCache } from './starterCache';
import { LiveTalk, type TalkView } from './talk';
import { characterMenu, lookMenu, simpleTrayMenu } from './tray';
import { MAX_NAME_CHARS, SpeakerModel, VoiceBook, VoiceStore } from './voices';
import { Welcome } from './welcome';
import { WhisperTalk } from './whisperTalk';
import { DEFAULT_CHAT_MODEL, DEFAULT_EMOTION, LISTENED_CALL_LABEL, modelFor, speakLine, toBase64 } from '../../shared/index.ts';

const ROOT = path.resolve(__dirname, '..', '..', '..');
const APP_DIR = path.join(ROOT, 'app');
const RENDERER_DIR = path.join(ROOT, 'dist', 'renderer');
const PRELOAD_DIR = path.join(ROOT, 'dist', 'src', 'preload');

function hasEmbeddedBuiltInCharacter(): boolean {
  try {
    return readFileSync(path.join(APP_DIR, 'stage', 'index.html'), 'utf8').includes('id="builtin-character"');
  } catch {
    return false;
  }
}

const HAS_BUILTIN_CHARACTER = hasEmbeddedBuiltInCharacter();

const TYPE_SHORTCUT = 'CommandOrControl+Shift+Space';
const LIVE_SHORTCUT = 'CommandOrControl+Shift+V';
const HIDE_SHORTCUT = 'CommandOrControl+Shift+H';
const MUTE_SHORTCUT = 'CommandOrControl+Shift+M';
const LISTEN_SHORTCUT = 'CommandOrControl+Shift+L';
const LOOK_SHORTCUT = 'CommandOrControl+Shift+K';
const HER_SHORTCUT = 'CommandOrControl+Shift+J';

const VOICE_TAIL_MS = 700;
const HOVER_WATCH_MS = 60;
const MAX_AUDIO_SAMPLES = SAMPLE_RATE * 2;
const HEARING_REST_MS = 5 * 60_000;
const QUIT_SAVE_MS = 12_000;
const SETTINGS_WINDOW_SIZE = { width: 960, height: 680 };

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const settingsStore = new SettingsStore(() => app.getPath('userData'));
const log = createMainLogger(() => app.getPath('userData'));

interface EmbeddedModulesHost extends ModulesBridgePort {
  act(command: ModuleOverlayCommand): Promise<void>;
  ask(question: string, timeoutMs?: number): Promise<ModuleAskResult>;
  summarizeMatch(timeoutMs?: number): Promise<string>;
  setLastMatchSummary(summary: string): void;
  state(): ModuleOverlayView | null;
  close(): Promise<void>;
}

const keychain: Sealer = {
  available: () => {
    if (!safeStorage.isEncryptionAvailable()) return false;
    return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
  },
  seal: (plain) => safeStorage.encryptString(plain),
  open: (sealed) => safeStorage.decryptString(sealed),
};

// --- Core app state -------------------------------------------------------------------------

let appMode: AppMode = 'local';
let firstRun = false;
let settings: Settings = settingsStore.data;
let overlay: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let settingsHub: SettingsHub | null = null;
/** Session-only in-memory model portrait cache (cleared on sign-out / quit, never written to disk). */
const sessionPortraitCache = new Map<string, string>();
let tray: Tray | null = null;
let traySignature = '';
let desktopShellReady = false;

let hot: Rect[] = [];
let hover = false;
let talkOpen = false;
let ignoring: boolean | null = null;
let drag: { pointer: Point; window: Point; width: number; height: number } | null = null;
let hoverWatch: NodeJS.Timeout | null = null;
let shortcutWorks = false;
let skydiveReady = false;
let beforeSkydive: { visible: boolean; bounds: Rect } | null = null;

let signInBusy = false;
let signInNote = '';
let signInEmail = '';
let userFirstName = '';

let talkView: TalkView = { phase: 'idle', caption: '', heard: '', muted: false, ears: 'all', herName: '', note: '' };
let localTalkActive = false;
let localTalkMuted = false;
let localTalk: LocalTalk | null = null;
/** Her words in the latest Local Mode answer, to tell her voice from theirs. */
let localAnswer = '';
let listenView: ListenView = { on: false, hearing: '', lines: 0, heardCall: false, heardYou: false, notes: 'none', notesPath: '' };
let talkMic = false;
const playing = new Map<string, number>();
let pendingVoice: { id: string; until: number } | null = null;
let voiceTailUntil = 0;

let speech: LocalSpeech;
let pocketTts: PocketTts;
let localLlm: LocalLlm;
let starterCache: StarterCache;
let liveHearing: WhisperTalk;
let localCompanion: LocalCompanion;
let welcomeStub: Welcome;
let connections: Connections;
let account: Account;
let hearing: Hearing | null = null;
let hearingRest: NodeJS.Timeout | null = null;
let speaker: SpeakerModel | null = null;
let voiceStore: VoiceStore | null = null;
let voiceBook: VoiceBook | null = null;
let voicesSent = '';

let companion: Companion | null = null;
let talk: LiveTalk | null = null;
let mind: Mind | null = null;
let listenAudio: ListenAudioRouter | null = null;
let watchView: WatchView = { on: false, tool: '', looking: false };
let unsubscribeAccount: (() => void) | undefined;

let embeddedModules: EmbeddedModulesHost | null = null;
let focus: FocusSession | null = null;
let focusAbort: AbortController | null = null;
let moduleSpokenKey = '';
let moduleAskRouting = false;
let savedBeforeQuit = false;

process.on('uncaughtException', (failure) => log('uncaught', failure));
crashReporter.start({ uploadToServer: false });
process.on('unhandledRejection', (failure) => log('unhandled', failure));

// --- Shared helpers -------------------------------------------------------------------------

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

function localLlmConfig(): {
  backend: LocalLlmBackend | 'compatible' | 'agent';
  tier: HardwareTierId;
  model: string;
  ollamaUrl: string;
  gameFriendlySleep: boolean;
} {
  return settings.localLlm ?? {
    backend: DEFAULT_LOCAL_LLM_BACKEND,
    tier: 'moderate_gpu',
    model: '',
    ollamaUrl: 'http://127.0.0.1:11434',
    gameFriendlySleep: true,
  };
}

function saveLocalLlmConfig(patch: Partial<ReturnType<typeof localLlmConfig>>): void {
  settings.localLlm = { ...localLlmConfig(), ...patch };
  saveSettings();
}

function isReadyToChat(): boolean {
  return appMode === 'local' || Boolean(companion?.signedIn);
}

function activeCharacterName(): string {
  if (appMode === 'heysimp') return companion?.characterName || 'HeySimp';
  return localCompanion?.characterName || 'Ayaka';
}

function activeCharacterPersona(): { name: string; personality?: string; speakingStyle?: string } | null {
  if (appMode === 'heysimp') {
    const p = companion?.characterPersona;
    return p ? { ...p, ...(userFirstName ? { userName: userFirstName } : {}) } : null;
  }
  return localCompanion?.characterPersona ?? null;
}

function pushSettingsSnapshot(): void {
  if (!settingsHub || !settingsWindow || settingsWindow.isDestroyed()) return;
  settingsWindow.webContents.send('settings:snapshot', settingsHub.buildSnapshot());
}

function signInState(): SignInState {
  return {
    signedIn: Boolean(companion?.signedIn),
    email: signInEmail,
    busy: signInBusy,
    note: signInNote,
  };
}

function firstName(metadata: Record<string, unknown> | undefined): string {
  const full = metadata?.full_name ?? metadata?.name ?? '';
  return typeof full === 'string' ? (full.trim().split(/\s+/)[0] ?? '').slice(0, 40) : '';
}

function copySetup(message: string): boolean {
  try {
    clipboard.writeText(message);
    return clipboard.readText().replace(/\r\n/g, '\n') === message;
  } catch {
    return false;
  }
}

const cleanText = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');

// --- Overlay window -------------------------------------------------------------------------

function send(event: OverlayEvent): void {
  if (!overlay || overlay.isDestroyed()) return;
  overlay.webContents.send('desk:event', event);
}

function sendVoices(): void {
  if (!voiceBook || !voiceStore || !speaker) return;
  const message: OverlayEvent = { type: 'voices', voices: voiceBook.views(), canSave: voiceStore.canSave, ready: speaker.ready };
  const json = JSON.stringify(message);
  if (json === voicesSent) return;
  voicesSent = json;
  send(message);
}

function pushStatus(): void {
  send({
    type: 'status',
    signedIn: isReadyToChat(),
    frame: settings.appearance.frame,
    voice: settings.voice,
    watchesHover: process.platform !== 'linux',
    shortcut: shortcutWorks ? TYPE_SHORTCUT.replace('CommandOrControl', 'Ctrl') : '',
  });
  refreshTray();
}

function pushActiveView(): void {
  if (appMode === 'heysimp' && companion?.signedIn) {
    companion.push();
  } else if (appMode === 'local') {
    localCompanion.push();
  } else {
    // HeySimp selected while signed out: still show Ayaka cleanly on stage.
    send({
      type: 'view',
      signedIn: false,
      character: 'Sign in',
      characterId: null,
      model: null,
      switching: false,
      busy: false,
      sessions: [],
      ask: null,
      sends: [],
      noticed: '',
      error: '',
    });
  }
}

function applyMouse(): void {
  if (!overlay || overlay.isDestroyed()) return;
  const catching = !skydive.active && (drag !== null || hover || talkOpen);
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
    skydive.cancel();
    setHover(false);
    if (talkOpen) setTalk(false);
  }
  watchHover(visible);
  send({ type: 'visible', visible });
  refreshTray();
  if (visible && !skydive.active && appMode === 'heysimp' && companion?.signedIn) {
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

function fitOverlay(): void {
  if (!overlay || overlay.isDestroyed() || skydive.active) return;
  const old = overlay.getBounds();
  const bounds = overlayBounds(settings.appearance.size, workAreas(), old);
  if (bounds.width !== old.width || bounds.height !== old.height || bounds.x !== old.x || bounds.y !== old.y) {
    overlay.setBounds(bounds);
  }
  settings.position = { x: bounds.x, y: bounds.y };
  saveSettings();
}

function fitSettingsWindow(): void {
  if (!settingsWindow || settingsWindow.isDestroyed() || settingsWindow.isMaximized() || settingsWindow.isFullScreen()) return;
  const old = settingsWindow.getBounds();
  const bounds = centerWindowBounds({ width: old.width, height: old.height }, workAreas(), old);
  if (bounds.width !== old.width || bounds.height !== old.height || bounds.x !== old.x || bounds.y !== old.y) {
    settingsWindow.setBounds(bounds);
  }
}

function fitAllWindows(): void {
  fitOverlay();
  fitSettingsWindow();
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
  if (!overlay || overlay.isDestroyed() || (open && skydive.active)) return;
  if (open && !isReadyToChat()) {
    openSettings('engine');
    return;
  }
  if (talkOpen === open) return;
  talkOpen = open;
  if (open) {
    if (!overlay.isVisible()) showOverlay();
    overlay.focus();
    warmLocalLlm();
    warmLocalVoice();
  } else if (overlay.isFocused()) {
    overlay.blur();
  }
  send({ type: 'talk', open });
  applyMouse();
}

function setVoice(on: boolean): void {
  settings.voice = on;
  saveSettings();
  configureSkydive();
  if (!on) {
    pendingVoice = null;
    send({ type: 'stop-voice' });
  } else {
    warmLocalVoice();
  }
  pushStatus();
  pushSettingsSnapshot();
}

// --- Windows Skydive companion ---------------------------------------------------------------

function skydiveEnabled(): boolean {
  return process.platform === 'win32' && settings.skydive?.enabled === true;
}

const skydive = new SkydiveCompanion({
  watch: watchSkydive,
  dock: dockSkydive,
  visible: () => Boolean(overlay?.isVisible()),
  synthesize: async (text, signal) => {
    if (appMode === 'local') return localSpeak(text, localCompanion.characterVoice, signal);
    const owner = companion?.core;
    if (!owner || !companion?.voice) return '';
    const clip = await speakLine(owner.worker, companion.voice, text, { feature: 'voice', emotion: DEFAULT_EMOTION, signal });
    return owner === companion?.core ? toBase64(clip.audio) : '';
  },
  play: (id, audio) => {
    pendingVoice = { id, until: Date.now() + 9000 };
    send({ type: 'said', id, text: '', emotion: DEFAULT_EMOTION, audio });
  },
  stop: () => {
    pendingVoice = null;
    send({ type: 'stop-voice' });
  },
  changed: () => {
    pushSettingsSnapshot();
    refreshTray();
  },
});

function configureSkydive(): void {
  const enabled = skydiveEnabled();
  // Skydive must be able to register its shortcut even before its first window appears.
  if (enabled && shortcutWorks) {
    globalShortcut.unregister(TYPE_SHORTCUT);
    shortcutWorks = false;
  } else if (!enabled && !shortcutWorks) {
    shortcutWorks = globalShortcut.register(TYPE_SHORTCUT, () => setTalk(!talkOpen));
  }
  // Boot starts in Local while the saved profile is still being resolved.
  // Never send a reply through that provisional voice configuration.
  if (skydiveReady) skydive.configure(enabled, settings.voice && settings.skydive?.speak === true);
}

function dockSkydive(physical: Rect | null): void {
  if (!overlay || overlay.isDestroyed()) return;
  if (!physical) {
    const prior = beforeSkydive;
    beforeSkydive = null;
    if (!prior) return;
    if (!prior.visible) hideOverlay();
    overlay.setBounds(overlayBounds(settings.appearance.size, workAreas(), prior.bounds));
    overlay.setFocusable(true);
    send({ type: 'skydive', active: false });
    applyMouse();
    if (prior.visible) showOverlay();
    return;
  }

  const entering = !beforeSkydive;
  if (entering) {
    beforeSkydive = { visible: overlay.isVisible(), bounds: overlay.getBounds() };
    drag = null;
    hover = false;
    setTalk(false);
    applyMouse();
    overlay.setFocusable(false);
    // Stop competing input sources. Never turn a microphone back on automatically.
    stopLocalTalk();
    talk?.end();
    if (mind?.call.active) void stopListening();
    else listenAudio?.stop(); // cancel a pending listen-in download
    mind?.stopWatching();
    focusAbort?.abort();
    companion?.hush();
    localCompanion.hush();
    pendingVoice = null;
    send({ type: 'skydive', active: true });
  }
  const bar = screen.screenToDipRect(null, physical);
  const next = skydiveBounds(bar, screen.getDisplayMatching(bar).workArea);
  const old = overlay.getBounds();
  if (old.x !== next.x || old.y !== next.y || old.width !== next.width || old.height !== next.height) {
    overlay.setBounds(next);
  }
  if (entering) showOverlay();
}

// --- Tray -----------------------------------------------------------------------------------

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

function refreshTray(): void {
  if (!tray) return;
  const state = {
    visible: overlay?.isVisible() ?? false,
    mode: appMode,
    voice: settings.voice,
    liveTalk: appMode === 'heysimp' ? (talk?.active ?? false) : localTalkActive,
    character: activeCharacterName(),
    ...(skydiveEnabled() ? {
      skydive: { active: skydive.active, speak: Boolean(settings.skydive?.speak), status: skydive.status },
    } : {}),
  };
  const sig = JSON.stringify(state);
  if (sig === traySignature) return;
  traySignature = sig;
  tray.setToolTip(`HeySimp · ${state.character} (${state.mode === 'heysimp' ? 'HeySimp' : 'Local'})`);
  tray.setContextMenu(Menu.buildFromTemplate(simpleTrayMenu(state, {
    showHer: () => showOverlay(),
    hideHer: () => hideOverlay(),
    openSettings: () => openSettings(),
    openSkydive: () => openSettings('look'),
    readCopied: () => {
      if (!skydiveEnabled() || !settings.voice || !settings.skydive?.speak || localTalkActive || talk?.active) return;
      if (!overlay?.isVisible()) showOverlay();
      skydive.readCopied(() => clipboard.readText());
    },
    toggleLiveTalk: () => toggleLiveTalk(),
    toggleVoice: () => setVoice(!settings.voice),
    quit: () => app.quit(),
  })));
}

function ensureDesktopShell(): void {
  if (desktopShellReady) return;
  desktopShellReady = true;
  createOverlay();
  screen.on('display-metrics-changed', fitAllWindows);
  screen.on('display-removed', fitAllWindows);
  try {
    tray = new Tray(trayIcon());
    tray.on('double-click', () => openSettings());
  } catch {
    tray = null;
  }
  configureSkydive();
  globalShortcut.register(LIVE_SHORTCUT, () => toggleLiveTalk());
  globalShortcut.register(HIDE_SHORTCUT, () => (overlay?.isVisible() ? hideOverlay() : showOverlay()));
  globalShortcut.register(MUTE_SHORTCUT, () => setVoice(!settings.voice));
  globalShortcut.register(LISTEN_SHORTCUT, () => void toggleListen());
  globalShortcut.register(LOOK_SHORTCUT, () => void triggerLookOnce());
  globalShortcut.register(HER_SHORTCUT, () => {
    if (talk?.active) talk.nextLineIsHers();
    else toggleLiveTalk();
  });
  refreshTray();
}

// --- Live talk & audio (both Local and HeySimp) ---------------------------------------------

function applyMic(): void {
  send({ type: 'mic', on: !skydive.active && (talkMic || localTalkActive || (mind?.call.active ?? false)) });
}

function herVoice(): boolean {
  const now = Date.now();
  for (const [id, at] of playing) if (now - at > 60_000) playing.delete(id);
  return playing.size > 0 || now < voiceTailUntil;
}

function pushLocalTalkView(phase: TalkView['phase'], heard = '', caption = '', note = ''): void {
  talkView = {
    phase,
    caption,
    heard,
    muted: localTalkMuted,
    ears: 'all',
    herName: localCompanion.characterName,
    note,
  };
  send({ type: 'live', ...talkView });
  refreshTray();
}

function stopLocalTalk(): void {
  if (!localTalkActive) return;
  localTalkActive = false;
  localTalkMuted = false;
  localTalk?.close();
  localTalk = null;
  liveHearing.setListener(null);
  applyMic();
  pushLocalTalkView('idle');
  restHearingLater();
}

/** Stops her answer, and her voice with it. */
function hushLocal(): void {
  focusAbort?.abort();
  focusAbort = null;
  pendingVoice = null;
  localCompanion.hush();
  playing.clear();
  send({ type: 'stop-voice' });
}

function startLocalTalk(): void {
  if (overlay && !overlay.isVisible()) showOverlay();
  localTalkActive = true;
  localTalkMuted = false;
  warmLocalLlm();
  warmLocalVoice();
  pushLocalTalkView('starting', '', '', 'Preparing Whisper on this PC…');
  applyMic();
  void liveHearing.prepare((f) => {
    if (localTalkActive) pushLocalTalkView('starting', '', '', `Preparing Whisper… ${Math.round(f * 100)}%`);
  }).then(() => {
    if (!localTalkActive) return;
    pushLocalTalkView('listening');
    const talking = new LocalTalk({
      answering: () => localCompanion.busy || moduleAskRouting || herVoice() || !!(pendingVoice && pendingVoice.until > Date.now()),
      herWords: () => localAnswer,
      stop: hushLocal,
      say: (text) => {
        localAnswer = '';
        return handleSay(text);
      },
      view: (phase, heard) => pushLocalTalkView(phase, heard),
    });
    localTalk?.close();
    localTalk = talking;
    liveHearing.setListener((words, isFinal) => {
      if (localTalkActive && !localTalkMuted) talking.hear(words, isFinal);
    });
  }).catch(() => {
    stopLocalTalk();
    notice('Whisper could not start. Check your connection and try Live talk again.');
  });
}

function toggleLiveTalk(): void {
  if (skydive.active) return;
  if (appMode === 'local') {
    if (localTalkActive) stopLocalTalk();
    else startLocalTalk();
    return;
  }
  if (!companion?.signedIn || !talk) {
    openSettings('engine');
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

function restHearingLater(): void {
  if (hearingRest) clearTimeout(hearingRest);
  hearingRest = null;
  if ((!hearing?.ready && !speech?.ready) || talk?.active || localTalkActive || mind?.call.active) return;
  hearingRest = setTimeout(() => {
    hearingRest = null;
    if ((!hearing?.ready && !speech?.ready) || talk?.active || localTalkActive || mind?.call.active) return;
    log('hearing: idle; models unloaded');
    hearing?.close();
    speech?.close();
    sendVoices();
  }, HEARING_REST_MS);
}

async function toggleListen(): Promise<void> {
  if (skydive.active) return;
  if (appMode !== 'heysimp' || !companion?.core || !mind || !listenAudio || !hearing) {
    notice('Call listen-in is available in HeySimp mode.');
    return;
  }
  const owner = companion.core;
  if (mind.call.active) {
    await stopListening();
    return;
  }
  if (companion.switching || !companion.characterId) return notice('Wait for your character to load first.');
  if (overlay && !overlay.isVisible()) showOverlay();
  await listenAudio.start(hearing, () => companion?.core === owner && !companion.switching, startListening);
}

function startListening(): void {
  if (!mind || !talk || !speaker) return;
  mind.startListening();
  talk.refreshEars();
  if (!speaker.ready) {
    void speaker.prepare().then(() => sendVoices()).catch((failure) => log('voices: preparing failed', failure));
  }
  applyMic();
}

function stopListening(): Promise<void> {
  if (!(mind?.call.active ?? false)) return Promise.resolve();
  listenAudio?.stop();
  const saved = mind!.stopListening();
  talk?.refreshEars();
  applyMic();
  restHearingLater();
  return saved;
}

async function openNotes(file = ''): Promise<void> {
  const folder = path.join(app.getPath('documents'), 'HeySimp Notes');
  mkdirSync(folder, { recursive: true });
  await shell.openPath(file || folder);
}

function stopWatching(): void {
  if (!mind?.stopWatching()) return;
  log('watch: stopped');
  notice('👁 Stopped watching your screen.');
}

async function startWatchingFromMenu(): Promise<void> {
  if (skydive.active) return;
  if (appMode !== 'heysimp' || !companion?.signedIn || !mind) {
    notice('Continuous watch is available in HeySimp mode.');
    return;
  }
  if (companion.switching || !companion.characterId) return notice('Wait for your character to load first.');
  await mind.providers.resolve('vision');
  if (skydive.active) return;
  const hasLocal = Boolean(mind.providers.where('vision', false));
  const tool = hasLocal ? null : 'server';
  const where = await mind.watch(
    'Watch my screen continuously and comment briefly when something interesting or helpful happens.',
    tool,
    (choice) => setAi('vision', choice),
  );
  if (where) notice(`👁 Watching your screen every 10s (${where})…`);
  else notice("Couldn't start watching your screen right now.");
}

function setAi(task: Task, choice: AiSettings[Task]): void {
  settings.ai = { ...settings.ai, [task]: choice };
  saveSettings();
  log(`ai: ${task} set to ${choice}`);
}

const captureScreen = (): Promise<string | null> => captureScreenForOverlay(overlay);

function warmLocalLlm(): void {
  if (appMode !== 'local' || !localLlm) return;
  const cfg = localLlmConfig();
  if (cfg.backend !== 'llama_server' || !localLlm.hasLlamaServer()) return;
  const model = cfg.model || localLlm.listInstalledGgufs()[0] || '';
  if (!model) return;
  void ensureLocalLlamaReady(model).catch(() => undefined);
}

function warmLocalVoice(voiceId?: string): void {
  if (appMode !== 'local' || !settings.voice || !pocketTts) return;
  const profileView = connections?.profile.view(false);
  const voiceMode = profileView ? (profileView.voice === 'heysimp' ? 'pocket' : profileView.voice) : 'pocket';
  if (voiceMode !== 'pocket') return;
  const targetVoice = voiceId ?? localCompanion?.characterVoice;
  void pocketTts.warmup(targetVoice).catch(() => undefined);
}

async function ensureLocalLlamaReady(model: string, signal?: AbortSignal): Promise<void> {
  const cfg = localLlmConfig();
  const spec = tierSpec(cfg.tier);
  const modelCtx = findModelOptionByGguf(model)?.ctxSize ?? spec.primary.ctxSize;
  const preferGpu = cfg.tier !== 'no_gpu';
  await localLlm.ensureLlamaServer({ preferGpu, signal });
  try {
    await localLlm.startLlamaServer(model, {
      ctxSize: modelCtx,
      gpuLayers: preferGpu ? 99 : 0,
      signal,
    });
  } catch (err) {
    if (!preferGpu || signal?.aborted) throw err;
    log('localLlm: GPU start failed, retrying on CPU', err);
    await localLlm.startLlamaServer(model, {
      ctxSize: Math.min(modelCtx, 4096),
      gpuLayers: 0,
      signal,
    });
  }
}

async function triggerLookOnce(): Promise<void> {
  if (skydive.active) return;
  if (appMode === 'heysimp' && companion?.signedIn) {
    await companion.lookNow();
    return;
  }
  // Local Mode offline screenshot look (via built-in llama-server or Ollama multimodal model).
  const cfg = localLlmConfig();
  if (cfg.backend === 'agent') {
    notice('Screen Look requires a local vision model (like Gemma 4 E4B) or HeySimp Cloud. CLI agents are text-only right now.');
    return;
  }
  const isOllama = cfg.backend === 'ollama' && Boolean(cfg.model);
  const llamaModel = cfg.backend === 'llama_server' ? (cfg.model || localLlm.listInstalledGgufs()[0] || '') : '';
  if (!isOllama && !llamaModel) {
    notice('Set up a vision-capable model (like Gemma 4 E4B or Qwen3.5 4B) in Settings → AI Engine to look at your screen locally.');
    return;
  }
  if (!isOllama) {
    const modelOpt = findModelOptionByGguf(llamaModel);
    if (modelOpt && !modelOpt.supportsVision) {
      notice(`${modelOpt.name} is text-only. Switch to Gemma 4 E2B/E4B or Qwen3.5 4B in Settings → AI Engine to read images.`);
      return;
    }
    if (modelOpt?.mmprojFilename && modelOpt.mmprojUrl && !localLlm.installedMmprojFor(llamaModel)) {
      notice(`👀 Downloading vision add-on for ${modelOpt.name} (one-time)…`);
      let lastPct = 0;
      try {
        await localLlm.downloadMmproj(modelOpt, (frac) => {
          const pct = Math.round(frac * 100);
          if (pct >= lastPct + 20 || pct === 100) {
            lastPct = pct;
            notice(`👀 Downloading vision add-on for ${modelOpt.name} (${pct}%)…`);
          }
        });
      } catch (err) {
        log('localLlm: mmproj download failed', err);
        notice(`Couldn't download vision support for ${modelOpt.name}. Check your internet connection and try again.`);
        return;
      }
    }
  }
  if (skydive.active) return;
  notice('👀 Looking at your screen…');
  const image = await captureScreen().catch(() => null);
  if (skydive.active) return;
  if (!image) {
    notice("Couldn't capture your screen.");
    return;
  }
  try {
    const persona = localCompanion.characterPersona;
    const visionMessages = lookMessages(persona, image);
    let reply: string;
    if (isOllama) {
      reply = await localLlm.chatStreamOllama(cfg.ollamaUrl, cfg.model, visionMessages, { maxTokens: LOOK_MAX_TOKENS });
    } else {
      await ensureLocalLlamaReady(llamaModel);
      reply = await localLlm.chatStreamLlamaServer(visionMessages, { maxTokens: LOOK_MAX_TOKENS });
    }
    await localCompanion.speakFocusReply(lookReply(reply), 'curious', { aloud: settings.voice });
  } catch (err) {
    log('localLlm: vision look failed', err);
    notice('Your current local model could not read images. Try Gemma 4 E2B/E4B or Qwen3.5 4B in Settings → AI Engine.');
  }
}

// --- Local Mode LLM & Pocket TTS pipelines --------------------------------------------------

async function localReplyStream(
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[],
  onDelta: (delta: string) => void,
  signal: AbortSignal,
): Promise<string> {
  const cfg = localLlmConfig();
  if (cfg.backend === 'llama_server') {
    const model = cfg.model || localLlm.listInstalledGgufs()[0] || '';
    if (!model) throw new Error('Set up a local model in Settings → AI Engine first.');
    await ensureLocalLlamaReady(model, signal);
    return localLlm.chatStreamLlamaServer(messages, { signal, onDelta });
  }
  if (cfg.backend === 'ollama') {
    let model = cfg.model;
    if (!model) {
      const check = await localLlm.checkOllama(cfg.ollamaUrl, signal);
      if (check.running && check.models.length) {
        model = check.models[0]!;
        saveLocalLlmConfig({ model });
      }
    }
    if (!model) {
      throw new Error('Set up a local model in Settings → AI Engine first.');
    }
    return localLlm.chatStreamOllama(cfg.ollamaUrl, model, messages, { signal, onDelta });
  }
  if (cfg.backend === 'compatible') {
    const out = await connections.profile.complete(messages, signal);
    onDelta(out);
    return out;
  }
  // CLI agent
  const persona = localCompanion.characterPersona;
  const out = await connections.chatAgent(messages, signal, {
    name: persona.name,
    personality: persona.personality,
  });
  onDelta(out);
  return out;
}

async function localSpeak(sentence: string, voiceId: string, signal: AbortSignal): Promise<string> {
  const profileView = connections.profile.view(false);
  const voiceMode = profileView.voice === 'heysimp' ? 'pocket' : profileView.voice;
  if (voiceMode === 'pocket') {
    if (pocketTts.usesLight(voiceId)) return pocketTts.speak(sentence, { voiceId, signal });
    if (!pocketTts.ready && pocketTts.isInstalled()) {
      await pocketTts.prepare(() => pushSettingsSnapshot(), signal);
    }
    if (pocketTts.ready) {
      return pocketTts.speak(sentence, { voiceId, signal });
    }
    // Pocket TTS weights not downloaded yet — stay silent with captions unless user sets it up or picks system voice.
    return '';
  }
  return connections.profile.speak(sentence, signal);
}

// --- Chat & Focus routing -------------------------------------------------------------------

async function handleFocusSay(message: string): Promise<void> {
  if (!focus?.active) return;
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
    if (appMode === 'heysimp' && companion?.signedIn) {
      await companion.speakFocusReply(res.text, res.emotion, { aloud: settings.voice && !state?.offline });
    } else {
      await localCompanion.speakFocusReply(res.text, res.emotion, { aloud: settings.voice && !state?.offline });
    }
  } finally {
    moduleAskRouting = false;
    if (focusAbort === controller) focusAbort = null;
  }
}

async function handleSay(message: string): Promise<void> {
  if (skydive.active) return;
  if (focus?.active) {
    await handleFocusSay(message);
    return;
  }
  if (appMode === 'heysimp') {
    if (!companion?.signedIn) {
      openSettings('engine');
      return;
    }
    await companion.say(message);
  } else {
    await localCompanion.say(message);
  }
}

// --- Embedded Modules (works in BOTH Local & HeySimp without popping a second window) -------

function ensureEmbeddedModules(): EmbeddedModulesHost | null {
  if (embeddedModules) return embeddedModules;
  const dev = !app.isPackaged;
  const directory = dev ? path.join(ROOT, '..', 'companion', 'dist') : path.join(process.resourcesPath, 'modules');
  const entry = path.join(directory, 'embedded.cjs');
  if (!existsSync(entry)) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const loaded = require(entry) as {
      startEmbeddedModules?: (
        el: typeof electron,
        opts: {
          distDir: string;
          onModuleRun: (state: ModuleOverlayView | null) => void;
          onModulesChange?: (snapshot: Omit<ModulesState, 'available'>) => void;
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
    if (typeof loaded.startEmbeddedModules !== 'function') return null;
    moduleSpokenKey = '';
    embeddedModules = loaded.startEmbeddedModules(electron, {
      distDir: directory,
      hasDesktopVoice: () => (appMode === 'heysimp' ? Boolean(companion?.signedIn && companion.voice) : settings.voice),
      desktopCharacter: () => activeCharacterPersona(),
      accountChat: () => {
        if (appMode === 'heysimp' && companion?.core) {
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
        }
        const cfg = localLlmConfig();
        if (cfg.backend === 'llama_server') {
          const model = cfg.model || localLlm.listInstalledGgufs()[0] || '';
          if (model) {
            return {
              label: `Local · ${model}`,
              chat: async (messages, opts) => {
                try {
                  await ensureLocalLlamaReady(model, opts.signal);
                  const out = await localLlm.chatStreamLlamaServer([...messages], { signal: opts.signal });
                  return out.trim() || null;
                } catch {
                  return null;
                }
              },
            };
          }
        }
        if (cfg.backend === 'ollama' && cfg.model) {
          return {
            label: `Local · ${cfg.model}`,
            chat: async (messages, opts) => {
              try {
                const out = await localLlm.chatStreamOllama(cfg.ollamaUrl, cfg.model, [...messages], { signal: opts.signal });
                return out.trim() || null;
              } catch {
                return null;
              }
            },
          };
        }
        return null;
      },
      sealer: keychain,
      onModulesChange: () => pushSettingsSnapshot(),
      onModuleRun: (state) => {
        focus?.onModuleState(state);
        send({ type: 'module', module: state });
        pushSettingsSnapshot();
        if (!state || state.status !== 'running') {
          moduleSpokenKey = '';
          return;
        }
        const rawCaption = state.caption.trim();
        if (!rawCaption || moduleAskRouting || skydive.active) return;
        const key = `${state.runId}:${rawCaption}`;
        if (key === moduleSpokenKey) return;
        moduleSpokenKey = key;
        const parsed = focus ? focus.recordCallout(rawCaption) : parseEmotionPrefix(rawCaption);
        if (!parsed.text) return;
        if (appMode === 'heysimp' && companion?.signedIn) {
          void companion.speakFocusReply(parsed.text, parsed.emotion, {
            aloud: !state.muted && settings.voice && !state.offline,
            skipIfSpeaking: true,
          });
        } else {
          void localCompanion.speakFocusReply(parsed.text, parsed.emotion, {
            aloud: !state.muted && settings.voice && !state.offline,
            skipIfSpeaking: true,
          });
        }
      },
    });
    return embeddedModules;
  } catch (failure) {
    log('modules: failed to initialize embedded host', failure);
    return null;
  }
}

function ensureFocusSession(): void {
  if (focus) return;
  focus = new FocusSession({
    askModule: (message, timeoutMs) =>
      embeddedModules
        ? embeddedModules.ask(message, timeoutMs)
        : Promise.resolve({ status: 'unavailable', reason: 'No active module.' }),
    summarizeMatch: (timeoutMs) => (embeddedModules ? embeddedModules.summarizeMatch(timeoutMs) : Promise.resolve('')),
    setLastMatchSummary: (summary) => embeddedModules?.setLastMatchSummary(summary),
    fallbackChat: async (messages, signal) => {
      if (appMode === 'heysimp' && companion?.core) {
        const core = companion.core;
        const profile = await core.store.getProfile().catch(() => null);
        const model = modelFor(profile?.chatModel) || DEFAULT_CHAT_MODEL;
        const stream = await core.worker.chat(
          { model, messages: [...messages], feature: 'chat', maxTokens: 220, temperature: 0.7 },
          signal,
        );
        let out = '';
        for await (const chunk of stream) out += chunk;
        return out.trim() || null;
      }
      try {
        return await localReplyStream([...messages], () => undefined, signal ?? new AbortController().signal);
      } catch {
        return null;
      }
    },
    persona: () => activeCharacterPersona(),
    saveEpisode: async (summary, startedAt, endedAt) => {
      const core = companion?.core;
      const characterId = companion?.characterId;
      if (appMode !== 'heysimp' || !core || !characterId) return;
      await core.store.addEpisode(characterId, { summary, startedAt, endedAt });
    },
    onEnterFocus: () => {
      if (mind?.screen.active) stopWatching();
    },
    log: (text) => log(text),
  });
}

// --- Account / HeySimp Mode lifecycle -------------------------------------------------------

function changeProfile(userId: string | null): void {
  skydive.cancel();
  connections?.close();
  let wasPaired = false;
  connections = new Connections(app.getPath('userData'), userId, keychain, {
    speech,
    pocket: pocketTts,
    copy: copySetup,
    notice,
    modules: () => openSettings('modules'),
    welcome: () => welcomeStub,
    character: () => activeCharacterName(),
    canChange: () => (userId ? !(companion?.busy || talk?.active || mind?.call.active) : !localCompanion?.busy),
    onAgentChange: (paired) => {
      if (userId && paired && !wasPaired && connections.profile.chat !== 'agent') {
        try {
          const cur = connections.profile.view(true);
          connections.profile.save({ ...cur, chat: 'agent' });
          notice('CLI agent connected and active.');
        } catch (err) {
          log('connections: auto-activating CLI agent failed', err);
        }
      }
      wasPaired = paired;
      pushSettingsSnapshot();
    },
  });
  wasPaired = connections.agentPaired;
}

function cleanupForAccount(): ModelCleanup | null {
  if (!companion?.owner) return null;
  return new ModelCleanup(app.getPath('userData'), companion.owner);
}

async function startCompanionSession(userId: string): Promise<void> {
  if (!companion) return;
  await companion.start(userId);
  const core = companion.core;
  const library = companion.models;
  if (!core || !library || companion.owner !== userId) return;
  try {
    const cleanup = cleanupForAccount();
    if (cleanup && await cleanup.resume(core, library) && companion.core === core) await companion.refreshModel();
  } catch {
    if (companion.core === core) notice('Model cleanup is incomplete. It will resume on your next sign-in.');
  }
}

function teardownHeySimpSession(): void {
  skydive.cancel();
  unsubscribeAccount?.();
  unsubscribeAccount = undefined;
  void stopListening();
  talk?.end();
  talk = null;
  listenAudio?.stop();
  listenAudio = null;
  mind?.stopWatching();
  mind = null;
  companion?.stop();
  companion = null;
  hearing?.close();
  hearing = null;
  speaker = null;
  voiceStore = null;
  voiceBook = null;
  signInEmail = '';
  sessionPortraitCache.clear();
}

async function startHeySimpSession(userId: string, userName: string, email: string): Promise<void> {
  teardownHeySimpSession();
  changeProfile(userId);
  userFirstName = userName;
  signInEmail = email;
  hearing = new Hearing(path.join(app.getPath('userData'), 'models'), {
    log: (text) => log(text),
    stopped: (failure) => {
      log('hearing: its thread stopped', failure);
      sendVoices();
      if (mind?.call.active) notice('She stopped hearing the call. Turn listen-in off and on again.');
    },
  });
  speaker = new SpeakerModel(path.join(app.getPath('userData'), 'models'), hearing);
  voiceStore = new VoiceStore(path.join(app.getPath('userData'), 'voices.sealed'), keychain);
  voiceBook = new VoiceBook(voiceStore.load(), (saved) => {
    try {
      voiceStore?.save(saved);
    } catch (failure) {
      log('voices: saving failed', failure);
    }
  });
  companion = new Companion({
    createWorker: (options) => connections.worker(options),
    token: (userId) => account.tokenFor(userId),
    supabase: account.supabase,
    inCall: () => Boolean(talk?.active || mind?.call.active),
    speaking: () => herVoice() || !!(pendingVoice && pendingVoice.until > Date.now()),
    onCharacterChanged: () => {
      skydive.cancel();
      listenAudio?.stop();
      mind?.resetCharacter();
      pushSettingsSnapshot();
    },
    onView: (view: CompanionView) => {
      if (appMode === 'heysimp') {
        send({ type: 'view', ...view });
        refreshTray();
      }
    },
    onWriting: (writing) => { if (appMode === 'heysimp') send({ type: 'writing', text: writing }); },
    onSaid: (said) => {
      if (appMode !== 'heysimp' || skydive.active) return;
      pendingVoice = said.audio ? { id: said.id, until: Date.now() + 9000 } : null;
      send({ type: 'said', ...said });
    },
    voiceOn: () => settings.voice && !skydive.active,
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    visible: () => !skydive.active && Boolean(overlay?.isVisible()),
    sayInTalk: (note, outcome) => (talk?.active ? (note ? talk.sayUpdate(note, outcome) : false) : null),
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
    see: async (image, question, acct, signal) => (await mind!.look(Buffer.from(image, 'base64'), question, acct, signal)).text,
    speak: (note, aloud) => mind!.speak('report', note, aloud),
    builtInAvailable: HAS_BUILTIN_CHARACTER,
    starterFolder: (slug) => localCompanion?.starterFolderPath(slug) ?? null,
  });
  listenAudio = new ListenAudioRouter({
    appSound: new AppSound((samples) => mind?.call.hearThem(samples)),
    callAppSound: new CallAppSound((samples) => mind?.call.hearThem(samples)),
    isActive: () => mind?.call.active ?? false,
    view: () => listenView,
    setWindowLoopback: (on) => send({ type: 'app-sound', on }),
    onFailedToStart: () => { void stopListening(); },
    notice,
    log,
  });
  mind = new Mind({
    ai: {
      settings: aiSettings,
      server: () => companion?.core?.worker ?? null,
      onFound: () => refreshTray(),
      log: (text) => log(text),
    },
    name: () => userFirstName,
    character: () => companion?.characterName ?? '',
    say: (note, aloud, signal) =>
      talk?.active
        ? new Promise<string | null>((resolve) => {
            if (!talk!.sayUpdate(note, (said) => resolve(said ? note : null), signal)) resolve(null);
          })
        : (companion?.sayAside(note, aloud, signal) ?? Promise.resolve(null)),
    herBusy: () => herVoice() || Boolean(talk?.active && talkView.phase !== 'listening'),
    mood: (emotion) => send({ type: 'mood', emotion }),
    call: {
      them: hearing.channel(true),
      you: hearing.channel(false),
      voices: {
        startCall: () => voiceBook?.startCall(),
        place: (audio, text) => (speaker?.ready && voiceBook ? voiceBook.placeLine(speaker.print(audio), text) : null),
        label: (line) => voiceBook?.lineLabel(line) ?? '',
        endCall: () => voiceBook?.endCall(),
      },
      othersSpoke: () => talk?.othersSpoke(),
      herVoice,
    },
    notes: {
      notesWanted: () => settings.notes,
      notesFolder: () => path.join(app.getPath('documents'), 'HeySimp Notes'),
      owner: () => {
        const core = companion?.core;
        const characterId = companion?.characterId;
        if (!core || !characterId) return null;
        const present = () => companion?.core === core;
        return {
          present,
          remember: async (brief, startedAt, endedAt) => {
            if (!present()) return;
            await core.store.addEpisode(characterId, {
              summary: `${LISTENED_CALL_LABEL}${brief}`.slice(0, 600),
              startedAt: new Date(startedAt),
              endedAt: new Date(endedAt),
            });
          },
        };
      },
    },
    answeringLate: () => talk?.answeringLate(),
    answerFocus: async (words, signal) => {
      if (!focus?.active) return null;
      moduleAskRouting = true;
      try {
        const res = await focus.reply(words, signal);
        if (!res?.text || signal.aborted) return null;
        const state = embeddedModules?.state();
        if (state) moduleSpokenKey = `${state.runId}:${state.caption.trim() || res.text}`;
        await companion?.speakFocusReply(res.text, res.emotion, { aloud: settings.voice && !state?.offline });
        return res.text;
      } finally {
        moduleAskRouting = false;
      }
    },
    capture: captureForWatch,
    onWatchView: (view) => {
      watchView = view;
      send({ type: 'watch', ...view });
    },
    onListenView: (view) => {
      const saved = view.notes === 'saved' && listenView.notes !== 'saved';
      const failed = view.notes === 'failed' && listenView.notes !== 'failed';
      listenView = view;
      send({ type: 'listen', ...view });
      sendVoices();
      if (saved) send({ type: 'notice', text: '📝 Call notes saved in Documents › HeySimp Notes' });
      if (failed) send({ type: 'notice', text: "Couldn't write the call notes this time." });
    },
    log: (text) => log(text),
  });
  void mind.providers.warm();
  talk = new LiveTalk({
    core: () => companion?.core ?? null,
    characterId: () => companion?.characterId ?? null,
    voice: () => companion?.voice ?? '',
    hearing: liveHearing,
    context: () => companion?.context() ?? [],
    route: (message, turn) => companion?.noteFor(message, turn) ?? Promise.resolve(''),
    answered: (turn) => companion?.answered(turn),
    expressions: () => companion?.expressions ?? [],
    play: (id, audio, face) => send({ type: 'play', id, audio, face }),
    stopPlayback: () => send({ type: 'stop-voice' }),
    microphone: (on) => {
      talkMic = on;
      applyMic();
    },
    onACall: () => mind?.call.active ?? false,
    herName: () => companion?.characterName ?? '',
    onLine: (line) => {
      companion?.noteLine(line);
      mind?.talkLine(line.speaker, line.text, line.id);
    },
    onUnline: (id) => companion?.forgetLine(id),
    focusReply: (message, signal) => (focus?.active ? focus.asLiveTalkReply(message, signal) : null),
    onView: (view) => {
      talkView = view;
      send({ type: 'live', ...view });
      refreshTray();
      if (view.phase === 'idle') restHearingLater();
      if (view.phase === 'listening' || view.phase === 'idle') companion?.tick();
    },
  });

  let activeUserId = userId;
  unsubscribeAccount = account.onChange((signedIn, newSignIn) => {
    const nextUserId = signedIn?.user.id ?? '';
    if (signedIn && activeUserId === nextUserId && companion?.signedIn) return;
    if (signedIn && activeUserId === nextUserId && !newSignIn) return;
    if (!signedIn || activeUserId !== nextUserId || newSignIn) {
      skydive.cancel();
      void stopListening();
      talk?.end();
      send({ type: 'stop-voice' });
      mind?.resetAccount();
      pendingVoice = null;
      playing.clear();
      companion?.stop();
      sessionPortraitCache.clear();
    }
    userFirstName = firstName(signedIn?.user.user_metadata);
    signInEmail = signedIn?.user.email ?? '';
    activeUserId = nextUserId;
    if (signedIn && appMode === 'heysimp') {
      changeProfile(signedIn.user.id);
      void startCompanionSession(signedIn.user.id).then(async () => {
        pushStatus();
        await settingsHub?.refreshAll().catch(() => undefined);
        pushSettingsSnapshot();
      });
    } else {
      pushStatus();
      pushActiveView();
      pushSettingsSnapshot();
    }
  });

  await startCompanionSession(userId);
  await settingsHub?.refreshAll().catch(() => undefined);
  pushStatus();
  pushActiveView();
  pushSettingsSnapshot();
}

async function runSignIn(action: () => Promise<void>): Promise<void> {
  if (signInBusy) return;
  signInBusy = true;
  signInNote = '';
  pushSettingsSnapshot();
  try {
    await action();
    const kept = await account.session();
    if (kept) {
      appMode = 'heysimp';
      firstRun = false;
      settings.mode = 'heysimp';
      saveSettings();
      await startHeySimpSession(kept.user.id, firstName(kept.user.user_metadata), kept.user.email ?? '');
      void starterCache?.warmAll();
    }
  } catch (failure) {
    signInNote = failure instanceof SignInProblem || failure instanceof Error ? failure.message : 'Sign-in failed. Try again.';
  } finally {
    signInBusy = false;
    pushSettingsSnapshot();
  }
}

async function switchAppMode(next: AppMode): Promise<void> {
  firstRun = false;
  if (appMode === next && (next === 'local' || companion?.signedIn)) return;
  skydive.cancel();
  stopLocalTalk();
  send({ type: 'stop-voice' });
  appMode = next;
  settings.mode = next;
  saveSettings();

  if (next === 'local') {
    teardownHeySimpSession();
    changeProfile(null);
    pushStatus();
    localCompanion.refreshModel();
    pushActiveView();
    warmLocalVoice();
    return;
  }

  // Switching to HeySimp: restore saved session if available; otherwise Settings shows inline Sign-In.
  await account.supabase.auth.startAutoRefresh().catch(() => undefined);
  const kept = await account.session().catch(() => null);
  if (kept) {
    await startHeySimpSession(kept.user.id, firstName(kept.user.user_metadata), kept.user.email ?? '');
  } else {
    pushStatus();
    pushActiveView();
  }
}

// --- The ONE unified Settings modal ---------------------------------------------------------

function openSettings(tab?: SettingsTab): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (tab && settingsHub) settingsHub.setTab(tab);
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  const anchor = overlay && !overlay.isDestroyed() ? overlay.getBounds() : undefined;
  const initialBounds = centerWindowBounds(SETTINGS_WINDOW_SIZE, workAreas(), anchor);

  const win = new BrowserWindow({
    title: 'HeySimp · Settings',
    ...initialBounds,
    minWidth: 820,
    minHeight: 580,
    center: true,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#181222',
    webPreferences: {
      preload: path.join(PRELOAD_DIR, 'settings.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  win.setMenuBarVisibility(false);
  settingsWindow = win;

  const hub = new SettingsHub({
    getMode: () => appMode,
    isFirstRun: () => firstRun,
    setMode: (mode) => switchAppMode(mode),
    getSignIn: () => signInState(),
    signInGoogle: () => runSignIn(() =>
      account.signInWithGoogle(async (url) => {
        signInNote = 'Finish signing in in your browser…';
        pushSettingsSnapshot();
        await shell.openExternal(url);
      }),
    ),
    signInPassword: (email, password) => runSignIn(() => account.signInWithPassword(email, password)),
    signInCancel: () => {
      account.cancelSignIn();
      signInNote = '';
    },
    signOut: async () => {
      await account.signOut();
      teardownHeySimpSession();
      changeProfile(null);
      pushStatus();
      pushActiveView();
    },
    getAppearance: () => settings.appearance,
    setAppearance: (next) => {
      settings.appearance = next;
      if (skydive.active) saveSettings();
      else fitOverlay();
      pushStatus();
    },
    getSkydive: () => process.platform === 'win32'
      ? { enabled: skydiveEnabled(), speak: Boolean(settings.skydive?.speak), status: skydive.status }
      : undefined,
    setSkydive: (enabled, speak) => {
      if (process.platform !== 'win32') return;
      settings.skydive = { enabled, speak: enabled && speak };
      saveSettings();
      configureSkydive();
      pushStatus();
    },
    copySetup,
    getVoiceEnabled: () => settings.voice,
    setVoiceEnabled: (enabled) => setVoice(enabled),
    accountCore: () => companion?.core ?? null,
    accountLibrary: () => companion?.models ?? null,
    accountCharacterId: () => companion?.characterId ?? null,
    accountChooseCharacter: async (id) => {
      if (companion) await companion.chooseCharacter(id);
    },
    accountEditedCharacter: (row) => {
      companion?.editedCharacter(row);
    },
    accountRefreshModel: async () => {
      if (companion) await companion.refreshModel();
    },
    accountAppliedModel: (character, detail, tuning) => {
      companion?.applied(character, detail, tuning);
    },
    accountCleanup: () => cleanupForAccount(),
    localCompanion: () => localCompanion,
    ensureStarterBundle: (slug, signal) => starterCache.ensureStarter(slug, signal),
    whisperInstalled: () => speech.isInstalled(),
    prepareWhisper: (progress, signal) => speech.prepare(progress, signal),
    pocketTts: () => pocketTts,
    localLlm: () => localLlm,
    probeHardware: () => probeHardware(path.join(app.getPath('userData'), 'models'), {
      gpuInfo: () => app.getGPUInfo('complete'),
    }),
    getLocalLlmConfig: () => localLlmConfig(),
    saveLocalLlmConfig: (patch) => saveLocalLlmConfig(patch),
    connections: () => connections,
    systemVoices: () => speech.voices(),
    modules: () => ensureEmbeddedModules(),
    pickModelFile: async () => {
      const picked = await dialog.showOpenDialog(win, {
        title: 'Import 2D or 3D model (VRM, Pro2D, ZIP, or model.json)',
        properties: ['openFile'],
        filters: [
          { name: '2D & 3D Models (VRM, Pro2D, ZIP, model.json)', extensions: ['vrm', 'pro2d', 'zip', 'json'] },
          { name: 'All files', extensions: ['*'] },
        ],
      });
      return picked.canceled ? null : (picked.filePaths[0] ?? null);
    },
    pickPhotoFile: async () => {
      const picked = await dialog.showOpenDialog(win, {
        title: 'Choose portrait image for new Pro2D model',
        properties: ['openFile'],
        filters: [{ name: 'Portrait images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      });
      return picked.canceled ? null : (picked.filePaths[0] ?? null);
    },
    pickAudioFile: async () => {
      const picked = await dialog.showOpenDialog(win, {
        title: 'Choose voice clip (3–15s recording)',
        properties: ['openFile'],
        filters: appMode === 'local'
          ? [{ name: 'WAV audio', extensions: ['wav'] }]
          : [{ name: 'Audio files', extensions: ['wav', 'mp3', 'm4a', 'ogg', 'webm', 'flac'] }],
      });
      return picked.canceled ? null : (picked.filePaths[0] ?? null);
    },
    pickCardFile: async () => {
      const picked = await dialog.showOpenDialog(win, {
        title: 'Import character card',
        properties: ['openFile'],
        filters: [{ name: 'Character cards', extensions: ['png', 'json', 'charx', 'txt'] }],
      });
      return picked.canceled ? null : (picked.filePaths[0] ?? null);
    },
    pickCardExport: async () => {
      const picked = await dialog.showSaveDialog(win, {
        title: 'Export character card',
        defaultPath: `${activeCharacterName() || 'Character'}.json`,
        filters: [{ name: 'Character Card V2', extensions: ['json'] }],
      });
      return picked.canceled ? null : (picked.filePath ?? null);
    },
    confirmDeleteModel: async (name, people) => {
      const result = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['Cancel', people.length ? 'Switch to Ayaka and delete' : 'Delete'],
        defaultId: 0,
        cancelId: 0,
        message: `Delete ${name}?`,
        detail: people.length
          ? `Characters using this model will switch to Ayaka:\n\n${people.join('\n')}`
          : 'Deletion cannot be undone.',
      });
      return result.response === 1;
    },
    builtInAvailable: HAS_BUILTIN_CHARACTER,
    portraitCache: sessionPortraitCache,
    log,
    push: (snapshot) => {
      if (!win.isDestroyed()) win.webContents.send('settings:snapshot', snapshot);
    },
    close: () => {
      if (!win.isDestroyed()) win.close();
    },
  });
  if (tab) hub.setTab(tab);
  settingsHub = hub;

  win.once('ready-to-show', () => {
    fitSettingsWindow();
    win.show();
  });
  win.once('closed', () => {
    hub.close();
    if (settingsWindow === win) {
      settingsWindow = null;
      settingsHub = null;
    }
  });
  void win.loadURL(`${OVERLAY_ORIGIN}/settings.html`);
}

// --- IPC listeners --------------------------------------------------------------------------

function fromOverlay(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return overlay !== null && !overlay.isDestroyed() && event.sender === overlay.webContents &&
    isOwnPage(event.senderFrame?.url ?? '', 'overlay.html');
}

function fromSettings(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return settingsWindow !== null && !settingsWindow.isDestroyed() && event.sender === settingsWindow.webContents &&
    event.senderFrame === settingsWindow.webContents.mainFrame &&
    isOwnPage(event.senderFrame.url, 'settings.html');
}

async function showCharacters(): Promise<void> {
  if (!overlay) return;
  if (appMode === 'local') {
    const choices = localCompanion.characterChoices();
    const items = [
      ...characterMenu(choices, localCompanion.characterId, (id) => {
        localCompanion.chooseCharacter(id);
        pushSettingsSnapshot();
      }),
      { type: 'separator' as const },
      { label: 'Manage characters in Settings…', click: () => openSettings('personality') },
    ];
    Menu.buildFromTemplate(items).popup({ window: overlay });
    return;
  }
  if (!companion?.core || companion.switching) {
    openSettings('personality');
    return;
  }
  const owner = companion.core;
  try {
    const choices = await companion.characterChoices();
    if (owner !== companion.core || !overlay?.isVisible()) return;
    const items = [
      ...characterMenu(choices, companion.characterId, (id) => {
        if (owner === companion?.core) void companion.chooseCharacter(id);
      }),
      { type: 'separator' as const },
      { label: 'Manage characters in Settings…', click: () => openSettings('personality') },
    ];
    Menu.buildFromTemplate(items).popup({ window: overlay });
  } catch {
    if (owner === companion?.core) notice("Couldn't load your characters. Try again.");
  }
}

function listen(): void {
  ipcMain.handle('settings:action', async (event, action: SettingsAction) => {
    if (!fromSettings(event) || !settingsHub) return null;
    return settingsHub.act(action);
  });

  ipcMain.handle('desk:characters', async (event) => {
    if (fromOverlay(event)) await showCharacters();
  });
  ipcMain.on('desk:expressions', (event, model: unknown, revision: unknown, list: unknown) => {
    if (fromOverlay(event) && appMode === 'heysimp') companion?.drawn(model, revision, list);
  });
  ipcMain.on('desk:retry-model', (event) => {
    if (!fromOverlay(event)) return;
    if (appMode === 'heysimp') void companion?.refreshModel();
    else localCompanion.refreshModel();
  });
  ipcMain.on('desk:open-settings', (event, rawTab: unknown) => {
    if (!fromOverlay(event)) return;
    const tab = rawTab === 'personality' || rawTab === 'look' || rawTab === 'voice' || rawTab === 'modules' || rawTab === 'engine'
      ? rawTab : undefined;
    openSettings(tab);
  });
  ipcMain.on('desk:appearance', (event) => {
    if (fromOverlay(event)) openSettings('look');
  });
  ipcMain.on('desk:ready', (event) => {
    if (!fromOverlay(event)) return;
    send({ type: 'skydive', active: skydive.active });
    pushStatus();
    pushActiveView();
    send({ type: 'live', ...talkView });
    send({ type: 'module', module: embeddedModules?.state() ?? null });
  });
  ipcMain.on('desk:hot', (event, rects: unknown) => {
    if (fromOverlay(event)) hot = cleanRects(rects);
  });
  ipcMain.on('desk:hover', (event, inside: unknown) => {
    if (fromOverlay(event)) setHover(inside === true);
  });
  ipcMain.on('desk:drag', (event, phase: unknown) => {
    if (!fromOverlay(event) || !overlay || skydive.active) return;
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
    const cursor = typeof before === 'string' && before ? before.slice(0, 64) : undefined;
    if (appMode === 'local') return localCompanion.history(cursor);
    try {
      return await (companion?.history(cursor) ?? Promise.resolve([]));
    } catch (failure) {
      log('history failed', failure);
      return null;
    }
  });
  ipcMain.on('desk:say', (event, message: unknown) => {
    if (!fromOverlay(event)) return;
    const clean = cleanText(message, 2000).trim();
    if (!clean) return;
    void handleSay(clean);
  });
  ipcMain.on('desk:hush', (event) => {
    if (!fromOverlay(event)) return;
    skydive.cancel();
    focusAbort?.abort();
    focusAbort = null;
    pendingVoice = null;
    companion?.hush();
    localCompanion.hush();
    send({ type: 'stop-voice' });
    if (talk?.active) talk.interrupt();
  });
  ipcMain.on('desk:live', (event, what: unknown) => {
    if (!fromOverlay(event)) return;
    if (what === 'toggle') toggleLiveTalk();
    else if (what === 'mute') {
      if (appMode === 'local') {
        localTalkMuted = !localTalkMuted;
        pushLocalTalkView(localTalkActive ? 'listening' : 'idle');
      } else {
        talk?.toggleMute();
      }
    }
  });
  ipcMain.on('desk:audio', (event, samples: unknown, source: unknown) => {
    if (!fromOverlay(event)) return;
    if (!(samples instanceof Float32Array) || samples.length === 0 || samples.length > MAX_AUDIO_SAMPLES) return;
    if (source === 'app') {
      mind?.call.hearThem(samples);
      return;
    }
    if ((talk?.active && talkMic) || (localTalkActive && !localTalkMuted)) liveHearing.hear(samples);
    mind?.call.hearYou(samples);
  });
  ipcMain.on('desk:listen', (event) => {
    if (fromOverlay(event)) void toggleListen();
  });
  ipcMain.on('desk:stop-watching', (event) => {
    if (fromOverlay(event)) stopWatching();
  });
  ipcMain.on('desk:name-voice', (event, id: unknown, name: unknown) => {
    if (!fromOverlay(event) || typeof id !== 'number' || !Number.isInteger(id) || typeof name !== 'string') return;
    if (voiceBook?.name(id, name.slice(0, MAX_NAME_CHARS))) sendVoices();
  });
  ipcMain.on('desk:look', (event) => {
    if (fromOverlay(event)) void triggerLookOnce();
  });
  ipcMain.on('desk:look-menu', (event) => {
    if (!fromOverlay(event) || !overlay) return;
    if (appMode === 'local') {
      void triggerLookOnce();
      return;
    }
    if (!companion?.signedIn) {
      openSettings('engine');
      return;
    }
    const watching = mind?.screen.active ? mind.screen.toolName : null;
    const items = [
      ...lookMenu(watching, {
        look: () => void triggerLookOnce(),
        startWatching: () => void startWatchingFromMenu(),
        stopWatching: () => stopWatching(),
      }),
      { type: 'separator' as const },
      { label: mind?.call.active ? 'Stop call listen-in' : 'Listen in on a call', click: () => void toggleListen() },
    ];
    Menu.buildFromTemplate(items).popup({ window: overlay });
  });
  ipcMain.on('desk:open-notes', (event) => {
    if (fromOverlay(event)) void openNotes(listenView.notesPath);
  });
  ipcMain.on('desk:playback', (event, id: unknown, status: unknown, duration: unknown) => {
    if (!fromOverlay(event) || typeof id !== 'string') return;
    if (status !== 'started' && status !== 'ended' && status !== 'failed') return;
    skydive.playback(id, status);
    if (pendingVoice?.id === id) pendingVoice = null;
    if (status === 'started') playing.set(id, Date.now());
    else if (playing.delete(id)) voiceTailUntil = Date.now() + VOICE_TAIL_MS;
    talk?.playback(id, status, typeof duration === 'number' && Number.isFinite(duration) ? duration : undefined);
    if (status !== 'started') companion?.tick();
  });
  ipcMain.on('desk:undo-send', (event, id: unknown) => {
    if (fromOverlay(event)) companion?.undoSend(cleanText(id, 80));
  });
  ipcMain.on('desk:answer-ask', (event, id: unknown, answer: unknown) => {
    if (fromOverlay(event)) void companion?.answerAsk(cleanText(id, 100), cleanText(answer, 1000));
  });
  ipcMain.on('desk:dismiss-ask', (event, id: unknown) => {
    if (fromOverlay(event)) companion?.dismissAsk(cleanText(id, 100));
  });
  ipcMain.on('desk:voice', (event) => {
    if (fromOverlay(event)) setVoice(!settings.voice);
  });
  ipcMain.on('desk:open-modules', (event) => {
    if (fromOverlay(event)) openSettings('modules');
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
      const question = cleanText((command as { text?: unknown }).text, 240);
      if (question || type === 'correct') void embeddedModules.act({ type, text: question });
    }
  });
  ipcMain.on('desk:hide', (event) => {
    if (fromOverlay(event)) hideOverlay();
  });
  ipcMain.on('desk:sign-in', (event) => {
    if (fromOverlay(event)) openSettings('engine');
  });
}

// --- Zero-network CSP lockdown --------------------------------------------------------------

function lockDown(): void {
  const web = session.defaultSession;
  web.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*', 'file://*/*'] },
    (_details, callback) => callback({ cancel: true }),
  );
  const micFor = (contents: Electron.WebContents | null, permission: string) =>
    permission === 'media' && !!contents && overlay !== null && !overlay.isDestroyed() && contents === overlay.webContents;
  web.setPermissionRequestHandler((contents, permission, callback, details) => {
    const audioOnly = !('mediaTypes' in details) || (details.mediaTypes ?? []).every((t) => t === 'audio');
    callback(micFor(contents, permission) && audioOnly);
  });
  web.setPermissionCheckHandler((contents, permission) => micFor(contents, permission));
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
      if (settingsHub?.previewAssets.owns(request.url)) return settingsHub.previewAssets.serve(request);
      if (settingsHub?.thumbnailAssets.owns(request.url)) return settingsHub.thumbnailAssets.serve(request);
      if (appMode === 'local' && localCompanion?.avatars.owns(request.url)) return localCompanion.avatars.serve(request);
      if (companion?.avatars.owns(request.url)) return companion.avatars.serve(request);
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

// --- Boot -----------------------------------------------------------------------------------

async function start(): Promise<void> {
  log(`start ${app.getVersion()} ${process.platform} ${process.arch} electron ${process.versions.electron}`);
  if (process.platform === 'darwin') app.dock?.hide();
  lockDown();
  listen();

  const folder = app.getPath('userData');
  settings = settingsStore.load();

  const bundledWhisper = app.isPackaged && process.platform === 'win32'
    ? path.join(process.resourcesPath, 'whisper')
    : undefined;
  const bundledPocket = app.isPackaged
    ? path.join(process.resourcesPath, 'pocket-tts')
    : undefined;
  const starterDirs = [
    path.join(folder, 'local', 'starters'),
    ...(app.isPackaged ? [path.join(process.resourcesPath, 'starters')] : [path.join(ROOT, '..', 'engine', 'assets', 'characters')]),
  ];

  speech = new LocalSpeech(path.join(folder, 'models'), bundledWhisper && existsSync(bundledWhisper) ? bundledWhisper : undefined);
  pocketTts = new PocketTts(
    path.join(folder, 'models'),
    path.join(folder, 'local', 'voices'),
    bundledPocket && existsSync(bundledPocket) ? bundledPocket : undefined,
  );
  localLlm = new LocalLlm(path.join(folder, 'models'), {
    onStatus: () => pushSettingsSnapshot(),
  });
  localLlm.setGameFriendlySleep(localLlmConfig().gameFriendlySleep);
  liveHearing = new WhisperTalk(speech, notice);
  account = new Account(path.join(folder, 'account.json'), keychain);

  localCompanion = new LocalCompanion({
    folder: path.join(folder, 'local'),
    startersDir: starterDirs,
    replyStream: localReplyStream,
    speak: localSpeak,
    voiceOn: () => settings.voice && !skydive.active,
    speaking: () => herVoice() || !!(pendingVoice && pendingVoice.until > Date.now()),
    onView: (view) => {
      if (appMode === 'local') {
        send({ type: 'view', ...view });
        refreshTray();
      }
    },
    onWriting: (writing) => { if (appMode === 'local') send({ type: 'writing', text: writing }); },
    onSaid: (said) => {
      if (appMode !== 'local' || skydive.active) return;
      localAnswer = said.text;
      pendingVoice = said.audio ? { id: said.id, until: Date.now() + 9000 } : null;
      send({ type: 'said', ...said });
    },
    onSaidChunk: (chunk) => {
      if (appMode !== 'local' || skydive.active) return;
      localAnswer = chunk.first ? chunk.text : `${localAnswer} ${chunk.text}`;
      pendingVoice = chunk.audio
        ? { id: chunk.id, until: Date.now() + (chunk.first ? 9000 : 30_000) }
        : null;
      send({
        type: 'said',
        id: chunk.id,
        text: chunk.text,
        emotion: chunk.emotion,
        audio: chunk.audio,
        ...(chunk.first ? {} : { append: true }),
      });
    },
    onCharacterChanged: (character) => {
      skydive.cancel();
      pushSettingsSnapshot();
      refreshTray();
      warmLocalVoice(character.voice);
    },
    notice,
  });

  starterCache = new StarterCache({
    startersDir: path.join(folder, 'local', 'starters'),
    workerUrl: WORKER_URL,
    webUrl: WEB_URL,
    getToken: async () => {
      const current = await account.session().catch(() => null);
      return current?.access_token ?? null;
    },
    onCached: (slug) => {
      if (localCompanion?.activeCharacter.avatar === slug) {
        localCompanion.refreshModel();
      }
      if (appMode === 'heysimp' && companion?.signedIn) {
        void companion.refreshModel();
      }
      void settingsHub?.onStarterCached(slug);
      pushSettingsSnapshot();
    },
    log,
  });

  // Local CLI agent mailbox bridge (uses Welcome's private agent room in Local Mode).
  let welcomeAgentPaired = false;
  welcomeStub = new Welcome({
    folder: path.join(folder, 'local'),
    speech: {
      speak: (text, signal, name) => speech.speak(text, signal, name),
      transcribe: (pcm, signal) => speech.transcribe(pcm, signal),
      prepare: async () => undefined,
      close: () => undefined,
    },
    push: (view) => {
      const paired = view.agent === 'ready' || view.agent === 'responding';
      if (paired && !welcomeAgentPaired && appMode === 'local') {
        if (localLlmConfig().backend !== 'agent') {
          saveLocalLlmConfig({ backend: 'agent' });
        }
        try {
          const cur = connections.profile.view(true);
          if (cur.chat !== 'agent') connections.profile.save({ ...cur, chat: 'agent' });
        } catch (err) {
          log('welcomeStub: syncing CLI agent profile failed', err);
        }
        notice('CLI agent connected and active.');
      }
      welcomeAgentPaired = paired;
      pushSettingsSnapshot();
    },
    copy: copySetup,
    connect: async () => undefined,
    back: () => undefined,
    modules: () => openSettings('modules'),
  });
  if (welcomeStub.view().mode === 'account') await welcomeStub.choose('home');
  await welcomeStub.choose('local');

  changeProfile(null);
  if (localLlmConfig().backend === 'agent') welcomeStub.resume();
  ensureFocusSession();
  ensureDesktopShell();

  // Determine startup mode: restore saved choice or existing account session; on first run open Settings cleanly.
  const kept = await account.session().catch(() => null);
  if (kept) {
    // Background-cache the 5 starter 2D bundles into local/starters/ so Local Mode renders them offline.
    void starterCache.warmAll();
  }
  if (settings.mode === 'heysimp' || (!settings.mode && kept)) {
    appMode = 'heysimp';
    if (kept) {
      await startHeySimpSession(kept.user.id, firstName(kept.user.user_metadata), kept.user.email ?? '');
    } else {
      pushStatus();
      pushActiveView();
      openSettings('engine');
    }
  } else {
    appMode = 'local';
    firstRun = !settings.mode;
    pushStatus();
    pushActiveView();
    warmLocalVoice();
    const cfg = localLlmConfig();
    const llmReady = cfg.backend === 'llama_server'
      ? (localLlm.hasLlamaServer() && localLlm.listInstalledGgufs().length > 0)
      : cfg.backend === 'ollama'
        ? Boolean(cfg.model)
        : true;
    const localSoftwareReady = speech.isInstalled() && (pocketTts.isInstalled() || pocketTts.ready) && llmReady;
    if ((firstRun || !localSoftwareReady) && !skydiveEnabled()) openSettings('engine');
  }
  skydiveReady = true;
  configureSkydive();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      if (settingsWindow.isMinimized()) settingsWindow.restore();
      settingsWindow.show();
      settingsWindow.focus();
    }
    showOverlay();
  });
  app.on('window-all-closed', () => undefined);
  app.on('before-quit', (event) => {
    const needsCallSave = mind?.call.active ?? false;
    const needsModulesClose = embeddedModules !== null;
    if (savedBeforeQuit || (!needsCallSave && !needsModulesClose)) return;
    event.preventDefault();
    savedBeforeQuit = true;
    const tasks: Promise<unknown>[] = [];
    if (needsCallSave) tasks.push(stopListening());
    if (embeddedModules) {
      const closing = embeddedModules;
      embeddedModules = null;
      tasks.push(closing.close().catch(() => undefined));
    }
    void Promise.race([Promise.all(tasks), new Promise((resolve) => setTimeout(resolve, QUIT_SAVE_MS))]).finally(() => app.quit());
  });
  app.on('will-quit', () => {
    skydive.close();
    screen.off('display-metrics-changed', fitAllWindows);
    screen.off('display-removed', fitAllWindows);
    watchHover(false);
    globalShortcut.unregisterAll();
    tray?.destroy();
    tray = null;
    stopLocalTalk();
    teardownHeySimpSession();
    if (hearingRest) clearTimeout(hearingRest);
    liveHearing?.close();
    localCompanion?.close();
    starterCache?.close();
    localLlm?.close();
    pocketTts?.close();
    welcomeStub?.close();
    connections?.close(true);
    speech?.close();
    settingsHub?.close();
    sessionPortraitCache.clear();
  });
  void app.whenReady().then(start).catch((error) => {
    log('Unable to launch', error);
    dialog.showErrorBox('HeySimp', 'Could not open HeySimp. Please close it and try again.');
    app.quit();
  });
}
