/**
 * Renderer controller for the unified Settings modal (`settings.html`).
 * Pure browser TypeScript — zero Node or Electron imports, zero inline styles,
 * zero innerHTML (strict OVERLAY_POLICY CSP).
 */
import type { AvatarFormat } from '../../../engine/core/contract/avatars.ts';
import { madeUpVoice, TALK_PREVIEW_MS } from '../../../engine/lib/stagePreview.ts';
import { FRAMES, type Appearance } from '../lib/appearance';
import type { HardwareModelOption, HardwareTierId, HardwareTierSpec, LocalLlmBackend } from '../lib/hardware';
import type {
  AppMode,
  LocalDownloadItemId,
  LookModelItem,
  ModuleCard,
  SettingsAction,
  SettingsActionResult,
  SettingsSnapshot,
  SettingsTab,
  VoiceOption,
  VoiceState,
} from '../lib/settingsModal';
import { blankDraft, LIMITS, renderPersona, SWITCHES, TRAITS, type StudioDraft } from '../lib/studio';
import { LookPreviewController } from './lookController';
import { overlayEnd, stageFormats } from './stageLink';

const api = window.settings;
const STAGE_ORIGIN = 'app://stage';
const PRO2D_POLL_MS = 5000;
const OVERLAY_SIZE_PRESETS: readonly Appearance['size'][] = [75, 100, 125];
const SWITCH_KEYS = Object.keys(SWITCHES) as (keyof typeof SWITCHES)[];

interface StarterPreset {
  id: string;
  label: string;
  name: string;
  personality: string;
}

const STARTER_PRESETS: readonly StarterPreset[] = [
  { id: '', label: 'Blank', name: '', personality: '' },
  { id: 'ayaka', label: 'Ayaka', name: 'Ayaka', personality: 'Warm, composed, and gently teasing — quietly looks out for you.' },
  { id: 'hina', label: 'Hina', name: 'Hina', personality: 'Bright, lively, and endlessly enthusiastic about what you love.' },
  { id: 'rin', label: 'Rin', name: 'Rin', personality: 'Sharp-tongued, stubborn, and secretly soft-hearted once it counts.' },
  { id: 'yui', label: 'Yui', name: 'Yui', personality: 'Sweet, deeply devoted, and notices every little shift in your mood.' },
  { id: 'rei', label: 'Rei', name: 'Rei', personality: 'Cool, concise, observant, and steadily on your side.' },
];

const FORMAT_LABELS: Record<AvatarFormat, string> = {
  pro2d: 'Pro2D',
  vrm: 'VRM',
  live2d: 'Live2D',
};

const FRAME_SHORT_LABELS: Record<Appearance['frame'], string> = {
  full: 'Full',
  half: 'Waist',
  face: 'Head',
};

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing settings element #${id}`);
  return node as T;
}

function normalizeProgress(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const pct = value <= 1 ? value * 100 : value;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function errorText(error: unknown, secrets: readonly string[] = []): string {
  const raw = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').trim()
    : '';
  if (!raw) return 'Could not finish that action. Please try again.';
  if (secrets.some((secret) => secret.length > 0 && raw.includes(secret))) {
    return 'Could not finish that action. Check your settings and try again.';
  }
  return raw;
}

function toneForSlug(slug: string): string {
  let sum = 0;
  for (let i = 0; i < slug.length; i++) sum += slug.charCodeAt(i);
  return String(sum % 5);
}

// ─── DOM References ───────────────────────────────────────────
const modeHeySimpBtn = el<HTMLButtonElement>('mode-heysimp');
const modeLocalBtn = el<HTMLButtonElement>('mode-local');
const charBar = el('char-bar');
const charStrip = el('char-strip');
const newCharBtn = el<HTMLButtonElement>('new-char-btn');
const newCharPopover = el('new-char-popover');
const newCharForm = el<HTMLFormElement>('new-char-form');
const newCharPresets = el('new-char-presets');
const newCharName = el<HTMLInputElement>('new-char-name');
const newCharPersonality = el<HTMLInputElement>('new-char-personality');
const newCharCreateBtn = el<HTMLButtonElement>('new-char-create');

const railStatus = el('rail-status');
const railStatusLabel = el('rail-status-label');
const doneBtn = el<HTMLButtonElement>('done-btn');
const contentEl = el('settings-content');

const panelSignIn = el('panel-signin');
const panelLocalSetup = el('panel-local-setup');
const panelOverview = el('panel-overview');
const panelPersonality = el('panel-personality');
const panelLook = el('panel-look');
const panelVoice = el('panel-voice');
const panelModules = el('panel-modules');
const panelEngine = el('panel-engine');

// Overview
const ovTileEngine = el<HTMLButtonElement>('ov-tile-engine');
const ovEngineValue = el('ov-engine-value');
const ovEngineSub = el('ov-engine-sub');
const ovTileChar = el<HTMLButtonElement>('ov-tile-character');
const ovCharValue = el('ov-char-value');
const ovCharSub = el('ov-char-sub');
const ovTileVoice = el<HTMLButtonElement>('ov-tile-voice');
const ovVoiceValue = el('ov-voice-value');
const ovVoiceSub = el('ov-voice-sub');
const overviewLocal = el('overview-local');
const overviewBundleSub = el('overview-bundle-sub');
const overviewCancelBtn = el<HTMLButtonElement>('overview-cancel-btn');
const overviewDownloadBtn = el<HTMLButtonElement>('overview-download-btn');
const overviewBundleList = el('overview-bundle-list');
const overviewHwText = el('overview-hw-text');
const overviewOpenEngineBtn = el<HTMLButtonElement>('overview-open-engine');
const overviewHeySimp = el('overview-heysimp');
const ovHsEmail = el('ov-hs-email');
const ovHsSpending = el('ov-hs-spending');
const ovHsSpendingText = el('ov-hs-spending-text');
const ovHsSpendingBar = el<HTMLProgressElement>('ov-hs-spending-bar');
const ovHsSignOutBtn = el<HTMLButtonElement>('ov-hs-signout');
const ovHsEngineNote = el('ov-hs-engine-note');
const ovHsOpenEngineBtn = el<HTMLButtonElement>('ov-hs-open-engine');

const localQuickSub = el('local-quick-sub');
const localQuickList = el('local-quick-list');
const localQuickGoBtn = el<HTMLButtonElement>('local-quick-go');
const localQuickCancelBtn = el<HTMLButtonElement>('local-quick-cancel');
const localQuickMoreBtn = el<HTMLButtonElement>('local-quick-more');

const signInGoogleBtn = el<HTMLButtonElement>('signin-google');
const signInForm = el<HTMLFormElement>('signin-form');
const signInEmail = el<HTMLInputElement>('signin-email');
const signInPassword = el<HTMLInputElement>('signin-password');
const signInSubmitBtn = el<HTMLButtonElement>('signin-submit');
const signInStatusRow = el('signin-status-row');
const signInNote = el('signin-note');
const signInCancelBtn = el<HTMLButtonElement>('signin-cancel');
const signInToLocalBtn = el<HTMLButtonElement>('signin-to-local');

// Personality
const pEmpty = el('p-empty');
const pBody = el('p-body');
const pImported = el('p-imported');
const pImportTitle = el('p-import-title');
const pImportWarnings = el('p-import-warnings');
const pName = el<HTMLInputElement>('p-name');
const pTotalCount = el('p-total-count');
const pTraitCount = el('p-trait-count');
const pTraits = el('p-traits');
const pPersonality = el<HTMLTextAreaElement>('p-personality');
const pSuggestion = el('p-suggestion');
const pProposed = el('p-proposed');
const pSaveBtn = el<HTMLButtonElement>('p-save');
const pAssistBtn = el<HTMLButtonElement>('p-assist');
const pValidation = el('p-validation');
const pStyle = el<HTMLTextAreaElement>('p-style');
const pDescription = el<HTMLTextAreaElement>('p-description');
const pScenario = el<HTMLTextAreaElement>('p-scenario');
const pGreeting = el<HTMLTextAreaElement>('p-greeting');
const pExamples = el<HTMLTextAreaElement>('p-examples');
const pSwitches = el('p-switches');
const pImportBtn = el<HTMLButtonElement>('p-import');
const pExportBtn = el<HTMLButtonElement>('p-export');
const pSaveNewBtn = el<HTMLButtonElement>('p-save-new');
const pArchiveBtn = el<HTMLButtonElement>('p-archive');

// Look & Models
const lookPhotoBtn = el<HTMLButtonElement>('look-photo-btn');
const lookImportBtn = el<HTMLButtonElement>('look-import-btn');
const lookRefreshBtn = el<HTMLButtonElement>('look-refresh-btn');
const lookFilters = el('look-filters');
const lookSearch = el<HTMLInputElement>('look-search');
const lookPhotoForm = el<HTMLFormElement>('look-photo-form');
const lookPhotoName = el<HTMLInputElement>('look-photo-name');
const lookJob = el('look-job');
const lookJobTitle = el('look-job-title');
const lookJobWord = el('look-job-word');
const lookJobProgress = el<HTMLProgressElement>('look-job-progress');
const lookJobLine = el('look-job-line');
const lookJobQuestion = el('look-job-question');
const lookJobQText = el('look-job-qtext');
const lookJobQOpts = el('look-job-qopts');
const lookJobQForm = el<HTMLFormElement>('look-job-qform');
const lookJobQInput = el<HTMLInputElement>('look-job-qinput');
const lookJobReady = el('look-job-ready');
const lookJobUseBtn = el<HTMLButtonElement>('look-job-use');
const lookJobPreviewBtn = el<HTMLButtonElement>('look-job-preview');
const lookUpload = el('look-upload');
const lookUploadFile = el('look-upload-file');
const lookUploadPhase = el('look-upload-phase');
const lookUploadPerm = el<HTMLInputElement>('look-upload-perm');
const lookUploadGo = el<HTMLButtonElement>('look-upload-go');
const lookNote = el('look-note');
const lookGroups = el('look-groups');
const lookPreviewState = el('look-preview-state');
const lookPreviewName = el('look-preview-name');
const lookPreviewFormat = el('look-preview-format');
const lookRenameBtn = el<HTMLButtonElement>('look-rename-btn');
const lookDeleteBtn = el<HTMLButtonElement>('look-delete-btn');
const lookRenameForm = el<HTMLFormElement>('look-rename-form');
const lookRenameInput = el<HTMLInputElement>('look-rename-input');
const stageFrame = el<HTMLIFrameElement>('stage');
const stageOverlay = el('stage-overlay');
const stageSpinner = el('stage-spinner');
const stageStatus = el('stage-status');
const stageProgress = el<HTMLProgressElement>('stage-progress');
const stageRetryBtn = el<HTMLButtonElement>('stage-retry');
const lookCancelDraftBtn = el<HTMLButtonElement>('look-cancel-draft');
const lookSaveDraftBtn = el<HTMLButtonElement>('look-save-draft');
const lookUseBtn = el<HTMLButtonElement>('look-use-btn');
const lookTweakForm = el<HTMLFormElement>('look-tweak-form');
const lookTweakInput = el<HTMLInputElement>('look-tweak-input');
const lookTweakSendBtn = el<HTMLButtonElement>('look-tweak-send');
const lookCopyBar = el('look-copy-bar');
const lookCopyBtn = el<HTMLButtonElement>('look-copy-btn');
const framePills = el('frame-pills');
const sizePills = el('size-pills');
const skydiveSettings = el('skydive-settings');
const skydiveEnabled = el<HTMLInputElement>('skydive-enabled');
const skydiveStatus = el('skydive-status');
const skydiveSpeech = el('skydive-speech');
const skydiveSpeak = el<HTMLInputElement>('skydive-speak');
const skydivePrivacy = el('skydive-privacy');
const skydiveMuted = el('skydive-muted');
const skydiveHelp = el('skydive-help');
const skydiveCopy = el<HTMLButtonElement>('skydive-copy');

// Voice
const voiceEnabled = el<HTMLInputElement>('voice-enabled');
const voiceStatusBadge = el('voice-status-badge');
const pocketBanner = el('pocket-banner');
const pocketNote = el('pocket-note');
const pocketSetupBtn = el<HTMLButtonElement>('pocket-setup-btn');
const pocketProgress = el<HTMLProgressElement>('pocket-progress');
const voiceFilters = el('voice-filters');
const voiceLocalHeading = el('voice-local-heading');
const voiceCloneToggle = el<HTMLButtonElement>('voice-clone-toggle');
const voiceCloneForm = el<HTMLFormElement>('voice-clone-form');
const voiceCloneName = el<HTMLInputElement>('voice-clone-name');
const voiceCloneGo = el<HTMLButtonElement>('voice-clone-go');
const voiceList = el('voice-list');
const voiceEmpty = el('voice-empty');
const voiceProviderSelect = el<HTMLSelectElement>('voice-provider-select');
const voiceSystemWrap = el('voice-system-wrap');
const voiceSystemSelect = el<HTMLSelectElement>('voice-system-select');
const voiceCompatWrap = el('voice-compat-wrap');
const voiceCompatUrl = el<HTMLInputElement>('voice-compat-url');
const voiceCompatModel = el<HTMLInputElement>('voice-compat-model');
const voiceCompatVoice = el<HTMLInputElement>('voice-compat-voice');
const voiceCompatKey = el<HTMLInputElement>('voice-compat-key');
const voiceCompatRemoveWrap = el('voice-compat-remove-wrap');
const voiceCompatRemove = el<HTMLInputElement>('voice-compat-remove');
const voiceAdvSaveBtn = el<HTMLButtonElement>('voice-adv-save');

// Modules
const modImportBtn = el<HTMLButtonElement>('mod-import-btn');
const modGithubForm = el<HTMLFormElement>('mod-github-form');
const modGithubInput = el<HTMLInputElement>('mod-github-input');
const modGithubBtn = el<HTMLButtonElement>('mod-github-btn');
const modRefreshBtn = el<HTMLButtonElement>('mod-refresh-btn');
const modConsoleBtn = el<HTMLButtonElement>('mod-console-btn');
const modRunning = el('mod-running');
const modRunningTitle = el('mod-running-title');
const modRunningMode = el('mod-running-mode');
const modStopBannerBtn = el<HTMLButtonElement>('mod-stop-banner');
const modNotice = el('mod-notice');
const modList = el('mod-list');
const modEmpty = el('mod-empty');
const modEmptyText = el('mod-empty-text');

// AI Engine
const engineHeySimp = el('engine-heysimp');
const engineLocal = el('engine-local');
const hsEmail = el('hs-email');
const hsSignOutBtn = el<HTMLButtonElement>('hs-signout');
const hsSpending = el('hs-spending');
const hsSpendingText = el('hs-spending-text');
const hsSpendingBar = el<HTMLProgressElement>('hs-spending-bar');
const hsSourceTabs = el('hs-source-tabs');
const hsPaneCloud = el('hs-pane-cloud');
const hsPaneAgent = el('hs-pane-agent');
const hsPaneCustom = el('hs-pane-custom');
const hsResetOverrideBtn = el<HTMLButtonElement>('hs-reset-override');
const hsModels = el('hs-models');
const hsCompatUrl = el<HTMLInputElement>('hs-compat-url');
const hsCompatModel = el<HTMLInputElement>('hs-compat-model');
const hsCompatKey = el<HTMLInputElement>('hs-compat-key');
const hsCompatSaveBtn = el<HTMLButtonElement>('hs-compat-save');
const hsCompatSaved = el('hs-compat-saved');
const hsOllamaUrl = el<HTMLInputElement>('hs-ollama-url');
const hsOllamaModel = el<HTMLInputElement>('hs-ollama-model');
const hsOllamaSaveBtn = el<HTMLButtonElement>('hs-ollama-save');
const hsAgentCard = el('hs-agent-card');
const hsAgentPill = el('hs-agent-pill');
const hsAgentNote = el('hs-agent-note');
const hsAgentGuide = el('hs-agent-guide');
const hsCopyAgentBtn = el<HTMLButtonElement>('hs-copy-agent');
const hsUseAgentBtn = el<HTMLButtonElement>('hs-use-agent');
const hsBridgeCard = el('hs-bridge-card');
const hsCopyBridgeBtn = el<HTMLButtonElement>('hs-copy-bridge');

const localSourceTabs = el('local-source-tabs');
const localPaneAgent = el('local-pane-agent');
const localPaneLocal = el('local-pane-local');
const localPaneCustom = el('local-pane-custom');
const localHwText = el('local-hw-text');
const localRefreshBtn = el<HTMLButtonElement>('local-refresh-btn');
const localResetBuiltinBtn = el<HTMLButtonElement>('local-reset-builtin');
const rtOllamaBtn = el<HTMLButtonElement>('rt-ollama');
const localOllamaPill = el('local-ollama-pill');
const localRuntimeBadge = el('local-runtime-badge');
const localRuntimeHint = el('local-runtime-hint');
const localTiers = el('local-tiers');
const localModelFilters = el('local-model-filters');
const localFilterCount = el('local-filter-count');
const localModelCards = el('local-model-cards');
const localOllamaPicker = el('local-ollama-picker');
const localOllamaSelect = el<HTMLSelectElement>('local-ollama-select');
const localGameSleep = el<HTMLInputElement>('local-game-sleep');
const localCompatUrl = el<HTMLInputElement>('local-compat-url');
const localCompatModel = el<HTMLInputElement>('local-compat-model');
const localCompatKey = el<HTMLInputElement>('local-compat-key');
const localCompatSaveBtn = el<HTMLButtonElement>('local-compat-save');
const localCompatSaved = el('local-compat-saved');
const localOllamaUrl = el<HTMLInputElement>('local-ollama-url');
const localOllamaUrlSaveBtn = el<HTMLButtonElement>('local-ollama-url-save');
const localAgentCard = el('local-agent-card');
const localAgentPill = el('local-agent-pill');
const localAgentNote = el('local-agent-note');
const localAgentGuide = el('local-agent-guide');
const localCopyAgentBtn = el<HTMLButtonElement>('local-copy-agent');
const localUseAgentBtn = el<HTMLButtonElement>('local-use-agent');

// Toast & Templates
const toastEl = el('toast');
const toastText = el('toast-text');
const toastCloseBtn = el<HTMLButtonElement>('toast-close');
const tplModelCard = el<HTMLTemplateElement>('tpl-model-card');
const tplVoiceCard = el<HTMLTemplateElement>('tpl-voice-card');

// ─── Local UI State ───────────────────────────────────────────
let snap: SettingsSnapshot | null = null;
let activeTab: SettingsTab = 'overview';
let closed = false;
let busy = false;

// New character popover state
let selectedPresetId = '';

// Personality editor state (preserved across background snapshot pushes)
let personalityCharId: string | null = null;
let personalityBaseline = '';
let personalityDirty = false;
let preservedLook: StudioDraft['look'] = 'Nova';
let preservedAltGreetings: string[] = [];
let importedBackup: StudioDraft | null = null;
let suggestedPersonality = '';

// Look & Stage state
type LookFilter = 'all' | 'starters' | 'mine' | 'local';
let lookFilter: LookFilter = 'all';
let lookQuery = '';
let lastLookVisible = false;
let lastViewLayoutKey = '';
let contentResizeObserver: ResizeObserver | null = null;
let recenterFrame = 0;
let listedFormats = false;
let autoPreviewedKey = '';
let stopTalking: (() => void) | undefined;
let talkTimer = 0;
let jobPollTimer = 0;
const modelCardNodes = new Map<string, HTMLButtonElement>();
let renderedLookLayoutKey = '';

// Voice state
type VoiceFilter = 'all' | 'female' | 'male' | 'clones';
let voiceFilter: VoiceFilter = 'all';
let voiceAudioCtx: AudioContext | undefined;
let playingVoiceId: string | null = null;
let voiceAdvDirty = false;
let voiceAdvSyncedKey = '';

// Engine advanced form dirty guards & source tabs
type HsSourceTab = 'cloud' | 'agent' | 'custom';
type LocalSourceTab = 'agent' | 'local' | 'custom';
type LocalModelFilter = 'all' | 'vision' | 'uncensored';
let hsSourceTab: HsSourceTab | null = null;
let lastHsOverride: string | null = null;
let localSourceTab: LocalSourceTab | null = null;
let lastLocalBackend: string | null = null;
let localModelFilter: LocalModelFilter = 'all';
let downloadingModelId: string | null = null;
let hsAdvDirty = false;
let hsAdvSyncedKey = '';
let localAdvDirty = false;
let localAdvSyncedKey = '';
let localSetupDismissed = false;
const CORE_LOCAL_ITEMS: readonly LocalDownloadItemId[] = ['whisper', 'llm', 'pocket_tts'];
const checkedBundleItems = new Set<LocalDownloadItemId>(['whisper', 'llm', 'pocket_tts', 'starters']);

// Inline 2-click delete/archive confirmation
let pendingConfirmKey: string | null = null;
let confirmResetTimer = 0;

// Toast state
let toastTimer = 0;
let lastSnapNotice = '';
let lastSnapError = '';

// ─── Toast & Confirm Helpers ──────────────────────────────────
function hideToast(): void {
  window.clearTimeout(toastTimer);
  toastTimer = 0;
  toastEl.hidden = true;
}

function showToast(text: string, error = false): void {
  const clean = text.trim();
  if (!clean) return;
  window.clearTimeout(toastTimer);
  toastText.textContent = clean;
  toastEl.toggleAttribute('data-error', error);
  toastEl.hidden = false;
  if (!error) {
    toastTimer = window.setTimeout(hideToast, 4500);
  }
}

function clearPendingConfirm(): void {
  window.clearTimeout(confirmResetTimer);
  confirmResetTimer = 0;
  pendingConfirmKey = null;
}

function requestTwoStepConfirm(key: string, onConfirmed: () => void, rerender: () => void): void {
  if (pendingConfirmKey === key) {
    clearPendingConfirm();
    rerender();
    onConfirmed();
    return;
  }
  window.clearTimeout(confirmResetTimer);
  pendingConfirmKey = key;
  rerender();
  confirmResetTimer = window.setTimeout(() => {
    if (pendingConfirmKey === key) {
      pendingConfirmKey = null;
      rerender();
    }
  }, 3500);
}

// ─── IPC Dispatch ─────────────────────────────────────────────
async function dispatch(
  action: SettingsAction,
  options: { quiet?: boolean; secrets?: readonly string[]; successToast?: string } = {},
): Promise<SettingsActionResult | null> {
  if (closed) return null;
  const silent = options.quiet === true;
  if (!silent) {
    busy = true;
    syncBusyState();
  }
  try {
    const result = await api.act(action);
    if (closed) return null;
    if (result?.snapshot) {
      applySnapshot(result.snapshot);
    }
    if (options.successToast && (!result?.snapshot.error)) {
      showToast(options.successToast);
    }
    return result;
  } catch (error) {
    if (!closed && !silent) {
      showToast(errorText(error, options.secrets), true);
    }
    return null;
  } finally {
    if (!silent) {
      busy = false;
      syncBusyState();
    }
  }
}

function syncBusyState(): void {
  modeHeySimpBtn.disabled = busy;
  modeLocalBtn.disabled = busy;
  newCharCreateBtn.disabled = busy;
  pImportBtn.disabled = busy;
  pExportBtn.disabled = busy;
  pSaveNewBtn.disabled = busy;
  pAssistBtn.disabled = busy || Boolean(suggestedPersonality);
  if (snap?.personality) refreshPersonalityControls();
  if (snap) renderLookControls();
}

// ─── Stage Iframe Bridge & Look Controller ────────────────────
const lookCtrl = new LookPreviewController({
  sendToStage: (command) => sendToStage(command),
  previewModel: async (slug) => {
    if (closed) return;
    const result = await api.act({ type: 'previewModel', slug });
    if (closed) return;
    if (result?.snapshot.error) {
      showToast(result.snapshot.error, true);
      throw new Error(result.snapshot.error);
    }
    if (result?.snapshot) applySnapshot(result.snapshot);
  },
  prepareThumbnail: async (slug) => {
    if (closed) return { target: null, cached: null };
    const result = await api.act({ type: 'prepareModelThumbnail', slug });
    return {
      target: result?.thumbnailTarget ?? null,
      cached: result?.cachedThumbnail ?? null,
    };
  },
  releaseThumbnail: async (payload) => {
    if (closed) return;
    await api.act({ type: 'releaseModelThumbnail', ...payload });
  },
  onStateChange: () => {
    if (!closed && snap) {
      renderStageStatus();
      syncModelCardStates();
    }
  },
  onThumbnail: (slug, revision, data) => {
    if (!closed) applyCardThumbnail(slug, revision, data);
  },
});

const stageLink = overlayEnd({
  toFrame: (message) => stageFrame.contentWindow?.postMessage(message, STAGE_ORIGIN),
  event(event) {
    if (event.type === 'ready') {
      const formats = stageFormats(event.formats);
      lookCtrl.onStageReady(formats);
      if (!listedFormats && formats.length > 0) {
        listedFormats = true;
        void dispatch({ type: 'listModels', formats }, { quiet: true });
      }
      renderStageStatus();
    } else {
      lookCtrl.onStageEvent(event);
    }
  },
});

function sendToStage(command: Record<string, unknown>): void {
  stageLink.send(command);
}

function isSignInRequired(s: SettingsSnapshot | null): boolean {
  return Boolean(s && s.mode === 'heysimp' && !s.signIn.signedIn);
}

function isLocalSetupRequired(s: SettingsSnapshot | null): boolean {
  if (!s || s.mode !== 'local' || localSetupDismissed) return false;
  const bundle = s.engine.local.setupBundle;
  if (bundle.running) return true;
  // The avatar can follow Skydive without Whisper or a local chat model.
  if (s.skydive?.enabled) return false;
  if (s.engine.local.backend === 'compatible' || s.engine.local.backend === 'agent') return false;
  return CORE_LOCAL_ITEMS.some((id) => !bundle.items.find((item) => item.id === id)?.installed);
}

function isLookTabVisible(): boolean {
  return Boolean(snap && !isSignInRequired(snap) && !isLocalSetupRequired(snap) && activeTab === 'look');
}

function idleStage(): void {
  window.clearTimeout(talkTimer);
  talkTimer = 0;
  stopTalking?.();
  stopTalking = undefined;
  sendToStage({ type: 'state', state: 'idle' });
  sendToStage({ type: 'emotion', emotion: 'neutral' });
  sendToStage({ type: 'expression', id: null });
}

function testTalkStage(): void {
  idleStage();
  sendToStage({ type: 'state', state: 'speaking' });
  stopTalking = madeUpVoice((level) => sendToStage({ type: 'mouth', level }));
  talkTimer = window.setTimeout(idleStage, TALK_PREVIEW_MS);
}

function applyCardThumbnail(slug: string, revision: string, data: string): void {
  const card = modelCardNodes.get(slug);
  if (!card) return;
  if (card.dataset.revision && card.dataset.revision !== revision) return;
  const img = card.querySelector<HTMLImageElement>('.model-thumb');
  if (img) {
    if (img.src !== data) img.src = data;
    img.hidden = false;
    img.classList.add('loaded');
  }
  card.classList.remove('is-preloading');
}

function syncModelCardStates(): void {
  if (!snap) return;
  const ctrl = lookCtrl.getState();
  const wearing = snap.look.wearing;
  for (const model of snap.look.models) {
    const card = modelCardNodes.get(model.slug);
    if (!card) continue;
    const isWearing = model.wearing || model.slug === wearing;
    const isSelected = model.slug === ctrl.selectedSlug;
    card.setAttribute('aria-pressed', String(isSelected));
    const badge = card.querySelector<HTMLElement>('.model-badge');
    if (badge) badge.hidden = !isWearing;
    const cached = lookCtrl.getThumbnail(model.slug, model.revision);
    const img = card.querySelector<HTMLImageElement>('.model-thumb');
    if (img) {
      if (cached) {
        if (img.src !== cached) img.src = cached;
        img.hidden = false;
        img.classList.add('loaded');
      } else {
        img.hidden = true;
        img.classList.remove('loaded');
      }
    }
    card.classList.toggle('is-preloading', !cached && lookCtrl.isThumbnailPending(model.slug, model.revision));
  }
}

function renderStageStatus(): void {
  const preview = snap?.look.preview ?? null;
  const ctrl = lookCtrl.getState();
  const status = ctrl.status;
  const selectedItem = snap?.look.models.find((m) => m.slug === ctrl.selectedSlug) ?? null;
  const ready = Boolean(preview && status.phase === 'ready' && !preview.model.unavailable);
  const loadingNow = status.phase === 'selecting' || status.phase === 'loading';

  stageFrame.classList.toggle('waiting', !ready);
  stageOverlay.hidden = ready;
  stageSpinner.hidden = !loadingNow;

  const showProgress = status.phase === 'loading' && status.fraction > 0;
  stageProgress.hidden = !showProgress;
  if (showProgress) {
    stageProgress.value = normalizeProgress(status.fraction);
  }

  const canRetry = Boolean(
    status.phase === 'error' &&
    ctrl.selectedSlug &&
    !selectedItem?.unavailable &&
    !preview?.model.unavailable,
  );
  stageRetryBtn.hidden = !canRetry;

  if (status.phase === 'ready') {
    stageStatus.textContent = '';
  } else if (status.phase === 'selecting') {
    const targetName = selectedItem?.name || preview?.model.name || 'model';
    stageStatus.textContent = `Opening ${targetName}…`;
  } else if (status.phase === 'loading') {
    const pct = Math.round(status.fraction * 100);
    stageStatus.textContent = pct > 0 ? `Loading preview (${pct}%)…` : 'Starting preview…';
  } else if (status.phase === 'error') {
    stageStatus.textContent = status.message || 'Preview could not load. Your current look is unchanged.';
  } else {
    stageStatus.textContent = snap?.look.models.length ? 'Select a model to preview.' : 'No models available yet.';
  }

  renderLookControls();
}

// ─── Audio Preview (Voice Tab) ────────────────────────────────
function updateVoicePlayButtons(): void {
  for (const card of voiceList.querySelectorAll<HTMLElement>('.voice-card')) {
    const vid = card.dataset.voiceId;
    const playBtn = card.querySelector<HTMLButtonElement>('.voice-play');
    if (!playBtn) continue;
    const isPlaying = vid !== undefined && vid === playingVoiceId;
    playBtn.classList.toggle('playing', isPlaying);
    playBtn.setAttribute('aria-label', isPlaying ? 'Stop preview' : 'Preview voice');
    playBtn.title = isPlaying ? 'Stop preview' : 'Preview voice';
    const playIcon = playBtn.querySelector<SVGElement>('.icon-play');
    const stopIcon = playBtn.querySelector<SVGElement>('.icon-stop');
    if (playIcon) playIcon.toggleAttribute('hidden', isPlaying);
    if (stopIcon) stopIcon.toggleAttribute('hidden', !isPlaying);
  }
}

function stopVoicePreview(): void {
  playingVoiceId = null;
  if (voiceAudioCtx) {
    const ctx = voiceAudioCtx;
    voiceAudioCtx = undefined;
    void ctx.close().catch(() => {});
  }
  updateVoicePlayButtons();
}

async function toggleVoicePreview(voiceId: string): Promise<void> {
  if (playingVoiceId === voiceId) {
    stopVoicePreview();
    return;
  }
  stopVoicePreview();
  playingVoiceId = voiceId;
  updateVoicePlayButtons();

  const res = await dispatch({ type: 'previewVoice', voiceId }, { quiet: true });
  if (closed || playingVoiceId !== voiceId) return;
  if (!res?.audioBase64) {
    stopVoicePreview();
    if (!res?.snapshot.error) showToast('No preview audio available for this voice.', true);
    return;
  }
  try {
    const binary = atob(res.audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const ctx = new AudioContext();
    voiceAudioCtx = ctx;
    const decoded = await ctx.decodeAudioData(bytes.buffer.slice(0));
    if (closed || voiceAudioCtx !== ctx) {
      void ctx.close().catch(() => {});
      return;
    }
    const source = ctx.createBufferSource();
    source.buffer = decoded;
    source.connect(ctx.destination);
    source.onended = () => {
      if (voiceAudioCtx === ctx) stopVoicePreview();
    };
    source.start();
  } catch {
    if (!closed) {
      stopVoicePreview();
      showToast('Could not play that voice preview.', true);
    }
  }
}

// ─── One-Time Static Controls Setup ───────────────────────────
function buildStaticControls(): void {
  // Preset chips inside New Character popover
  for (const preset of STARTER_PRESETS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'preset-chip';
    chip.dataset.presetId = preset.id;
    chip.textContent = preset.label;
    chip.setAttribute('aria-pressed', String(preset.id === selectedPresetId));
    chip.addEventListener('click', () => selectNewCharPreset(preset.id));
    newCharPresets.append(chip);
  }

  // Personality quick traits
  for (const trait of TRAITS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'trait-chip';
    chip.id = `p-trait-${trait}`;
    chip.dataset.trait = trait;
    chip.textContent = trait;
    chip.setAttribute('aria-pressed', 'false');
    chip.addEventListener('click', () => {
      const next = chip.getAttribute('aria-pressed') !== 'true';
      chip.setAttribute('aria-pressed', String(next));
      personalityDirty = true;
      refreshPersonalityControls();
    });
    pTraits.append(chip);
  }

  // Personality behavior switches
  for (const key of SWITCH_KEYS) {
    const label = document.createElement('label');
    label.className = 'switch-tile';
    const span = document.createElement('span');
    span.textContent = SWITCHES[key];
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.id = `p-sw-${key}`;
    input.addEventListener('change', () => {
      personalityDirty = true;
      refreshPersonalityControls();
    });
    label.append(span, input);
    pSwitches.append(label);
  }

  // Max lengths on personality fields
  pPersonality.maxLength = LIMITS.personality;
  pStyle.maxLength = LIMITS.style;
  pDescription.maxLength = LIMITS.description;
  pScenario.maxLength = LIMITS.scenario;
  pGreeting.maxLength = LIMITS.firstMessage;
  pExamples.maxLength = LIMITS.examples;

  // Overlay framing pills
  for (const frame of FRAMES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'seg-btn';
    btn.dataset.frame = frame.level;
    btn.textContent = FRAME_SHORT_LABELS[frame.level];
    btn.title = frame.label;
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('click', () => {
      if (!snap) return;
      const next: Appearance = { ...snap.look.appearance, frame: frame.level };
      lookCtrl.setFrame(frame.level);
      void dispatch({ type: 'setAppearance', appearance: next });
    });
    framePills.append(btn);
  }

  // Overlay size pills
  for (const size of OVERLAY_SIZE_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'seg-btn';
    btn.dataset.size = String(size);
    btn.textContent = `${size}%`;
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('click', () => {
      if (!snap) return;
      const next: Appearance = { ...snap.look.appearance, size };
      void dispatch({ type: 'setAppearance', appearance: next });
    });
    sizePills.append(btn);
  }
}

// ─── New Character Popover ────────────────────────────────────
function selectNewCharPreset(presetId: string): void {
  const prev = STARTER_PRESETS.find((p) => p.id === selectedPresetId);
  const next = STARTER_PRESETS.find((p) => p.id === presetId) ?? STARTER_PRESETS[0];
  selectedPresetId = next?.id ?? '';

  for (const chip of newCharPresets.querySelectorAll<HTMLButtonElement>('.preset-chip')) {
    chip.setAttribute('aria-pressed', String(chip.dataset.presetId === selectedPresetId));
  }

  if (next && next.id !== '') {
    newCharName.value = next.name;
    newCharPersonality.value = next.personality;
  } else if (prev && prev.id !== '') {
    if (newCharName.value.trim() === prev.name) newCharName.value = '';
    if (newCharPersonality.value.trim() === prev.personality) newCharPersonality.value = '';
  }
  newCharName.focus();
}

function setNewCharPopoverOpen(open: boolean): void {
  newCharPopover.hidden = !open;
  newCharBtn.setAttribute('aria-expanded', String(open));
  if (open) {
    selectedPresetId = '';
    newCharName.value = '';
    newCharPersonality.value = '';
    for (const chip of newCharPresets.querySelectorAll<HTMLButtonElement>('.preset-chip')) {
      chip.setAttribute('aria-pressed', String(chip.dataset.presetId === ''));
    }
    newCharName.focus();
  }
}

// ─── Snapshot Application & Rendering ─────────────────────────
function applySnapshot(next: SettingsSnapshot): void {
  const prevTab = activeTab;
  const prevMode = snap?.mode ?? null;
  const prevSignedIn = snap?.signIn.signedIn ?? null;
  snap = next;
  activeTab = next.tab;

  if (prevMode !== null && prevMode !== next.mode) {
    voiceAdvDirty = false;
    voiceAdvSyncedKey = '';
    hsAdvDirty = false;
    localAdvDirty = false;
    hsSourceTab = null;
    lastHsOverride = null;
    localSourceTab = null;
    lastLocalBackend = null;
    localModelFilter = 'all';
    localSetupDismissed = false;
    autoPreviewedKey = '';
    lookFilter = 'all';
    lookQuery = '';
    lookSearch.value = '';
    renderedLookLayoutKey = '';
    modelCardNodes.clear();
    lookCtrl.reset({ clearCache: false });
    stopVoicePreview();
    clearPendingConfirm();
  } else if (prevSignedIn !== null && prevSignedIn !== next.signIn.signedIn) {
    autoPreviewedKey = '';
    renderedLookLayoutKey = '';
    modelCardNodes.clear();
    lookCtrl.reset({ clearCache: !next.signIn.signedIn });
  }

  // Surface transient notices / errors without re-showing dismissed identical messages
  if (next.error && next.error !== lastSnapError) {
    lastSnapError = next.error;
    showToast(next.error, true);
  } else if (!next.error) {
    lastSnapError = '';
  }

  if (next.notice && next.notice !== lastSnapNotice) {
    lastSnapNotice = next.notice;
    if (!next.error) showToast(next.notice, false);
  } else if (!next.notice) {
    lastSnapNotice = '';
  }

  renderHeader(next);
  renderRail(next);
  renderVisiblePanel(next, prevTab !== activeTab);

  if (isSignInRequired(next)) {
    renderSignIn(next);
  } else if (isLocalSetupRequired(next)) {
    renderLocalQuickSetup(next);
  } else {
    renderOverview(next);
    renderPersonality(next);
    renderLook(next);
    renderVoice(next);
    renderModules(next);
    renderEngine(next);
  }

  syncJobPolling(next);
}

function renderHeader(s: SettingsSnapshot): void {
  modeHeySimpBtn.setAttribute('aria-pressed', String(s.mode === 'heysimp'));
  modeLocalBtn.setAttribute('aria-pressed', String(s.mode === 'local'));

  const hideChars = isSignInRequired(s);
  charBar.hidden = hideChars;
  if (hideChars) {
    setNewCharPopoverOpen(false);
    return;
  }

  const visibleChars = s.characters.filter((c) => !c.archived);
  const frag = document.createDocumentFragment();
  for (const c of visibleChars) {
    const isActive = c.active || c.id === s.activeCharacterId;
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'char-pill';
    pill.setAttribute('aria-pressed', String(isActive));
    pill.title = c.tagline ? `${c.name} · ${c.tagline}` : c.name;
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.setAttribute('aria-hidden', 'true');
    const nameSpan = document.createElement('span');
    nameSpan.textContent = c.name;
    pill.append(dot, nameSpan);
    pill.addEventListener('click', () => {
      if (!isActive) {
        personalityDirty = false;
        autoPreviewedKey = '';
        clearPendingConfirm();
        void dispatch({ type: 'selectCharacter', id: c.id });
      }
    });
    frag.append(pill);
  }
  charStrip.replaceChildren(frag);
}

function renderRail(s: SettingsSnapshot): void {
  const locked = isSignInRequired(s) || isLocalSetupRequired(s);
  for (const btn of document.querySelectorAll<HTMLButtonElement>('.nav-tab')) {
    const tab = btn.dataset.tab as SettingsTab | undefined;
    btn.setAttribute('aria-selected', String(!locked && tab === activeTab));
  }
  railStatus.classList.toggle('ok', s.status.ok);
  railStatusLabel.textContent = s.status.label || (s.status.ok ? 'Ready' : 'Setup needed');
  railStatus.title = railStatusLabel.textContent;
}

function recenterContent(resetScroll = false): void {
  if (closed) return;
  contentEl.scrollLeft = 0;
  const centeredPanel = !panelSignIn.hidden || !panelLocalSetup.hidden;
  if (resetScroll) {
    contentEl.scrollTop = 0;
  } else if (centeredPanel && contentEl.scrollHeight <= contentEl.clientHeight + 1) {
    contentEl.scrollTop = 0;
  }
}

function scheduleRecenter(resetScroll = false): void {
  if (closed) return;
  if (resetScroll) {
    recenterContent(true);
  }
  if (recenterFrame !== 0) window.cancelAnimationFrame(recenterFrame);
  recenterFrame = window.requestAnimationFrame(() => {
    recenterFrame = 0;
    recenterContent(resetScroll);
  });
}

function renderVisiblePanel(s: SettingsSnapshot, tabChanged: boolean): void {
  const needSignIn = isSignInRequired(s);
  const needLocalSetup = !needSignIn && isLocalSetupRequired(s);
  const gated = needSignIn || needLocalSetup;
  const viewKey = `${s.mode}:${needSignIn ? 'signin' : needLocalSetup ? 'local-setup' : activeTab}`;
  const viewChanged = viewKey !== lastViewLayoutKey;
  lastViewLayoutKey = viewKey;

  panelSignIn.hidden = !needSignIn;
  panelLocalSetup.hidden = !needLocalSetup;
  panelOverview.hidden = gated || activeTab !== 'overview';
  panelPersonality.hidden = gated || activeTab !== 'personality';
  panelLook.hidden = gated || activeTab !== 'look';
  panelVoice.hidden = gated || activeTab !== 'voice';
  panelModules.hidden = gated || activeTab !== 'modules';
  panelEngine.hidden = gated || activeTab !== 'engine';

  if (viewChanged || tabChanged) {
    scheduleRecenter(true);
  }

  const lookVisible = !gated && activeTab === 'look';
  if (lookVisible !== lastLookVisible) {
    lastLookVisible = lookVisible;
    if (!lookVisible) {
      idleStage();
      lookRenameForm.hidden = true;
    } else if (!lookCtrl.getState().stageReady) {
      stageLink.start();
    }
    lookCtrl.syncPreview(s.look.preview, s.look.appearance.frame, lookVisible);
  }
  if (tabChanged && activeTab !== 'voice') {
    stopVoicePreview();
  }
}

// ─── Inline Sign-In ───────────────────────────────────────────
function renderSignIn(s: SettingsSnapshot): void {
  const busyNow = s.signIn.busy;
  signInGoogleBtn.disabled = busyNow;
  signInSubmitBtn.disabled = busyNow;
  signInEmail.disabled = busyNow;
  signInPassword.disabled = busyNow;
  if (s.signIn.email && !signInEmail.value && document.activeElement !== signInEmail) {
    signInEmail.value = s.signIn.email;
  }
  signInNote.textContent = s.signIn.note;
  signInCancelBtn.hidden = !busyNow;
  signInStatusRow.hidden = !s.signIn.note && !busyNow;
}

// ─── First-Screen Local Setup ─────────────────────────────────
function renderLocalQuickSetup(s: SettingsSnapshot): void {
  const local = s.engine.local;
  const bundle = local.setupBundle;
  const working = bundle.running || local.setupState === 'downloading' || local.setupState === 'starting';

  localQuickSub.textContent = local.hardware?.summary
    ? `Auto-picked for ${local.hardware.summary}.`
    : 'Check what you want to download on this PC.';

  const frag = document.createDocumentFragment();
  let pendingGb = 0;
  let pendingCount = 0;
  let checkedCoreCount = 0;

  for (const id of CORE_LOCAL_ITEMS) {
    const item = bundle.items.find((entry) => entry.id === id);
    if (!item) continue;
    const checked = checkedBundleItems.has(id);
    if (checked) {
      checkedCoreCount += 1;
      if (!item.installed) {
        pendingGb += item.sizeGb;
        pendingCount += 1;
      }
    }

    const row = document.createElement('div');
    row.className = 'bundle-row' + (item.installed ? ' ready' : '');

    const label = document.createElement('label');
    label.className = 'bundle-row-main';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.disabled = working;
    cb.addEventListener('change', () => {
      if (cb.checked) checkedBundleItems.add(id);
      else checkedBundleItems.delete(id);
      if (snap) renderLocalQuickSetup(snap);
    });

    const copy = document.createElement('div');
    copy.className = 'bundle-row-copy';

    const head = document.createElement('div');
    head.className = 'bundle-row-head';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'bundle-row-title';
    titleSpan.textContent = item.label;

    const badges = document.createElement('span');
    badges.className = 'bundle-row-badges';
    const sizePill = document.createElement('span');
    sizePill.className = 'pill';
    sizePill.textContent = item.sizeLabel;
    badges.append(sizePill);

    const statusPill = document.createElement('span');
    if (item.status === 'downloading') {
      statusPill.className = 'pill accent';
      statusPill.textContent = `${normalizeProgress(item.progress)}%`;
    } else if (item.installed || item.status === 'ready') {
      statusPill.className = 'pill ok';
      statusPill.textContent = 'Ready';
    } else if (item.status === 'error') {
      statusPill.className = 'pill danger';
      statusPill.textContent = 'Retry';
    } else {
      statusPill.className = 'pill';
      statusPill.textContent = 'Not installed';
    }
    badges.append(statusPill);
    head.append(titleSpan, badges);

    const detail = document.createElement('small');
    detail.className = 'muted-xs';
    detail.textContent = item.detail;
    copy.append(head, detail);

    label.append(cb, copy);
    row.append(label);

    if (item.status === 'downloading') {
      const bar = document.createElement('progress');
      bar.className = 'bar';
      bar.max = 100;
      bar.value = normalizeProgress(item.progress);
      row.append(bar);
    }

    if (item.note && (item.status === 'downloading' || item.status === 'error')) {
      const noteEl = document.createElement('small');
      noteEl.className = 'bundle-row-note' + (item.status === 'error' ? ' error' : '');
      noteEl.textContent = item.note;
      row.append(noteEl);
    }

    frag.append(row);
  }
  localQuickList.replaceChildren(frag);

  const formatSize = (gb: number) => (gb >= 1 ? `~${gb.toFixed(1)} GB` : `~${Math.max(10, Math.round(gb * 1000))} MB`);
  localQuickGoBtn.disabled = busy || working || checkedCoreCount === 0;
  localQuickGoBtn.textContent = working
    ? 'Downloading…'
    : pendingCount > 0
      ? `Download & set up (${formatSize(pendingGb)})`
      : 'Continue';
  localQuickCancelBtn.hidden = !bundle.running;
  localQuickCancelBtn.disabled = !bundle.running;
  localQuickMoreBtn.disabled = working;
}

function navigateToTab(tab: SettingsTab): void {
  const leavingQuickSetup = isLocalSetupRequired(snap);
  if (leavingQuickSetup) localSetupDismissed = true;
  if (tab === activeTab && !leavingQuickSetup) return;
  activeTab = tab;
  if (snap) {
    renderRail(snap);
    renderVisiblePanel(snap, true);
    renderOverview(snap);
    renderPersonality(snap);
    renderLook(snap);
    renderVoice(snap);
    renderModules(snap);
    renderEngine(snap);
    syncJobPolling(snap);
  }
  void dispatch({ type: 'setTab', tab }, { quiet: true });
}

// ─── Tab 0: Overview ──────────────────────────────────────────
function findCatalogModel(local: SettingsSnapshot['engine']['local'], modelName: string): HardwareModelOption | undefined {
  const cur = modelName.trim().toLowerCase();
  if (!cur) return undefined;
  for (const tier of local.tiers) {
    const found = tier.models.find((m) =>
      m.ggufFilename.toLowerCase() === cur || m.ollamaTag.toLowerCase() === cur,
    );
    if (found) return found;
  }
  return undefined;
}

function renderOverview(s: SettingsSnapshot): void {
  const isHeySimp = s.mode === 'heysimp';
  overviewHeySimp.hidden = !isHeySimp;
  overviewLocal.hidden = isHeySimp;

  // Summary Tile 1: AI Engine
  if (isHeySimp) {
    const hs = s.engine.heysimp;
    if (hs.chatOverride === 'agent') {
      ovEngineValue.textContent = 'CLI Agent';
      ovEngineSub.textContent = hs.agentPaired ? 'Paired & active' : 'Not paired yet';
    } else if (hs.chatOverride === 'compatible') {
      ovEngineValue.textContent = hs.compatible.model || 'Custom API';
      ovEngineSub.textContent = 'BYOK API override';
    } else if (hs.chatOverride === 'ollama') {
      ovEngineValue.textContent = hs.ollamaModel || 'Ollama';
      ovEngineSub.textContent = 'Ollama override';
    } else {
      const m = hs.models.find((entry) => entry.id === hs.chatModel);
      ovEngineValue.textContent = m?.name ?? hs.chatModel;
      ovEngineSub.textContent = 'HeySimp Cloud';
    }
  } else {
    const local = s.engine.local;
    if (local.backend === 'agent') {
      ovEngineValue.textContent = 'CLI Agent';
      ovEngineSub.textContent = local.agentPaired ? 'Paired & active' : 'Waiting to pair';
    } else if (local.backend === 'ollama') {
      ovEngineValue.textContent = local.selectedModel || 'Ollama';
      ovEngineSub.textContent = local.ollamaRunning ? 'Ollama running' : 'Ollama offline';
    } else if (local.backend === 'compatible') {
      ovEngineValue.textContent = local.compatible.model || 'Custom API';
      ovEngineSub.textContent = 'OpenAI-compatible API';
    } else {
      const matched = findCatalogModel(local, local.selectedModel);
      const ready = local.llamaServerInstalled && local.installedGgufs.length > 0;
      ovEngineValue.textContent = matched?.name ?? (ready ? (local.selectedModel || local.installedGgufs[0]!) : 'Not installed');
      ovEngineSub.textContent = ready ? 'Built-in local AI' : 'Choose or download a model';
    }
  }

  // Summary Tile 2: Character
  const activeChar = s.characters.find((c) => c.active || c.id === s.activeCharacterId);
  ovCharValue.textContent = activeChar?.name ?? 'No character';
  ovCharSub.textContent = activeChar?.tagline || 'Edit personality';

  // Summary Tile 3: Voice
  if (s.voice.muted) {
    ovVoiceValue.textContent = 'Muted';
    ovVoiceSub.textContent = 'Click to unmute';
  } else {
    const activeVoice = s.voice.voices.find((v) => v.id === s.voice.selectedVoiceId);
    ovVoiceValue.textContent = activeVoice?.name ?? (s.voice.selectedVoiceId || 'Default');
    ovVoiceSub.textContent = s.voice.provider === 'pocket'
      ? 'Pocket TTS (local)'
      : s.voice.provider === 'heysimp'
        ? 'HeySimp Cloud'
        : s.voice.provider === 'system'
          ? 'System voice'
          : 'Custom TTS';
  }

  if (isHeySimp) {
    const hs = s.engine.heysimp;
    ovHsEmail.textContent = s.signIn.email || 'Signed in';
    const spend = hs.spending;
    ovHsSpending.hidden = !spend;
    if (spend) {
      if (spend.capUsd !== null && spend.capUsd > 0) {
        ovHsSpendingText.textContent = `$${spend.spentUsd.toFixed(2)} / $${spend.capUsd.toFixed(2)} today`;
        ovHsSpendingBar.hidden = false;
        ovHsSpendingBar.value = Math.min(100, Math.round((spend.spentUsd / spend.capUsd) * 100));
      } else {
        ovHsSpendingText.textContent = `$${spend.spentUsd.toFixed(2)} today`;
        ovHsSpendingBar.hidden = true;
      }
    }
    ovHsEngineNote.textContent = hs.chatOverride === 'agent'
      ? (hs.agentPaired ? 'Chat is routed through your paired CLI agent.' : 'CLI agent selected — open AI Engine to copy the 1-line prompt.')
      : 'Switch HeySimp cloud models or pair Codex, Claude Code, or Gemini CLI.';
    return;
  }

  // Local Mode: Full Software & Models Checkmark Checklist
  const local = s.engine.local;
  const bundle = local.setupBundle;
  const working = bundle.running || local.setupState === 'downloading' || local.setupState === 'starting';

  const listFrag = document.createDocumentFragment();
  let pendingGb = 0;
  let pendingCount = 0;

  for (const item of bundle.items) {
    const checked = checkedBundleItems.has(item.id);
    if (checked && !item.installed) {
      pendingGb += item.sizeGb;
      pendingCount += 1;
    }

    const row = document.createElement('div');
    row.className = 'bundle-row' + (item.installed ? ' ready' : '');

    const mainLabel = document.createElement('label');
    mainLabel.className = 'bundle-row-main';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.disabled = working;
    cb.addEventListener('change', () => {
      if (cb.checked) checkedBundleItems.add(item.id);
      else checkedBundleItems.delete(item.id);
      if (snap) renderOverview(snap);
    });

    const copy = document.createElement('div');
    copy.className = 'bundle-row-copy';

    const head = document.createElement('div');
    head.className = 'bundle-row-head';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'bundle-row-title';
    titleSpan.textContent = item.label;

    const badges = document.createElement('span');
    badges.className = 'bundle-row-badges';
    const sizePill = document.createElement('span');
    sizePill.className = 'pill';
    sizePill.textContent = item.sizeLabel;
    badges.append(sizePill);

    const statusPill = document.createElement('span');
    if (item.status === 'downloading') {
      statusPill.className = 'pill accent';
      statusPill.textContent = `${normalizeProgress(item.progress)}%`;
    } else if (item.installed || item.status === 'ready') {
      statusPill.className = 'pill ok';
      statusPill.textContent = 'Ready';
    } else if (item.status === 'needs_signin') {
      statusPill.className = 'pill warn';
      statusPill.textContent = 'Sign in once';
    } else if (item.status === 'error') {
      statusPill.className = 'pill danger';
      statusPill.textContent = 'Retry';
    } else {
      statusPill.className = 'pill';
      statusPill.textContent = 'Not installed';
    }
    badges.append(statusPill);
    head.append(titleSpan, badges);

    const detail = document.createElement('small');
    detail.className = 'muted-xs';
    detail.textContent = item.id === 'llm' && local.backend === 'agent'
      ? `Optional with CLI Agent · ${item.detail}`
      : item.detail;
    copy.append(head, detail);

    mainLabel.append(cb, copy);
    row.append(mainLabel);

    if (item.status === 'downloading') {
      const bar = document.createElement('progress');
      bar.className = 'bar';
      bar.max = 100;
      bar.value = normalizeProgress(item.progress);
      row.append(bar);
    }

    if (item.note && (item.status === 'downloading' || item.status === 'needs_signin' || item.status === 'error')) {
      const noteEl = document.createElement('small');
      noteEl.className = 'bundle-row-note' + (item.status === 'needs_signin' ? ' warn' : item.status === 'error' ? ' error' : '');
      noteEl.textContent = item.note;
      row.append(noteEl);
    }

    listFrag.append(row);
  }
  overviewBundleList.replaceChildren(listFrag);

  const formatSize = (gb: number) => (gb >= 1 ? `~${gb.toFixed(1)} GB` : `~${Math.max(10, Math.round(gb * 1000))} MB`);
  overviewBundleSub.textContent = pendingCount > 0
    ? `${pendingCount} selected to download (${formatSize(pendingGb)} total)`
    : checkedBundleItems.size > 0
      ? 'All checked local components are ready.'
      : 'Check the components you want installed.';

  overviewCancelBtn.hidden = !bundle.running;
  overviewCancelBtn.disabled = !bundle.running;
  overviewDownloadBtn.disabled = busy || working || checkedBundleItems.size === 0;
  if (working) {
    overviewDownloadBtn.textContent = 'Downloading…';
    overviewDownloadBtn.className = 'btn primary sm';
  } else if (pendingCount === 0 && checkedBundleItems.size > 0) {
    overviewDownloadBtn.textContent = '✓ All ready';
    overviewDownloadBtn.className = 'btn soft sm';
  } else {
    overviewDownloadBtn.textContent = `Download selected (${formatSize(pendingGb)})`;
    overviewDownloadBtn.className = 'btn primary sm';
  }

  overviewHwText.textContent = local.hardware?.summary
    ? `Detected: ${local.hardware.summary}`
    : 'Detecting hardware…';
}

// ─── Tab 1: Personality ───────────────────────────────────────
function fillPersonalityForm(draft: StudioDraft): void {
  pName.value = draft.name;
  pPersonality.value = draft.personality;
  pStyle.value = draft.style;
  pDescription.value = draft.description;
  pScenario.value = draft.scenario;
  pGreeting.value = draft.firstMessage;
  pExamples.value = draft.examples;
  preservedLook = draft.look;
  preservedAltGreetings = [...draft.alternateGreetings];

  for (const trait of TRAITS) {
    const chip = document.getElementById(`p-trait-${trait}`);
    if (chip) chip.setAttribute('aria-pressed', String(draft.traits.includes(trait)));
  }
  for (const key of SWITCH_KEYS) {
    const sw = document.getElementById(`p-sw-${key}`) as HTMLInputElement | null;
    if (sw) sw.checked = Boolean(draft.switches[key]);
  }
}

function readPersonalityDraft(): StudioDraft {
  const draft = blankDraft(pName.value.trim(), pPersonality.value);
  draft.look = preservedLook;
  draft.style = pStyle.value;
  draft.description = pDescription.value;
  draft.scenario = pScenario.value;
  draft.firstMessage = pGreeting.value;
  draft.examples = pExamples.value;
  draft.alternateGreetings = [...preservedAltGreetings];
  draft.traits = TRAITS.filter((t) => document.getElementById(`p-trait-${t}`)?.getAttribute('aria-pressed') === 'true');
  for (const key of SWITCH_KEYS) {
    const sw = document.getElementById(`p-sw-${key}`) as HTMLInputElement | null;
    draft.switches[key] = Boolean(sw?.checked);
  }
  return draft;
}

function refreshPersonalityControls(): void {
  const p = snap?.personality;
  if (!p) return;
  const draft = readPersonalityDraft();
  const rendered = renderPersona(draft);
  const nameTooLong = draft.name.length > p.maxName;
  const promptTooLong = rendered.length > p.maxChars;
  const missingCore = !draft.name || !rendered;

  pTotalCount.textContent = `${rendered.length.toLocaleString()} / ${p.maxChars.toLocaleString()}`;
  pTotalCount.toggleAttribute('data-error', promptTooLong);
  pTraitCount.textContent = draft.traits.length > 0 ? `${draft.traits.length} selected` : 'Optional';

  const deciding = Boolean(suggestedPersonality);
  pPersonality.readOnly = deciding;
  pSaveBtn.textContent = p.canUpdate ? 'Save' : 'Save as new';
  pSaveBtn.disabled = busy || deciding || nameTooLong || promptTooLong || missingCore;
  pSaveNewBtn.disabled = busy || deciding || nameTooLong || promptTooLong || missingCore;
  pAssistBtn.disabled = busy || deciding || missingCore;
  pAssistBtn.title = p.providerLabel ? `Polish with ${p.providerLabel}` : 'Polish personality with AI';

  if (nameTooLong) {
    pValidation.textContent = `Name must be ${p.maxName} characters or fewer.`;
  } else if (promptTooLong) {
    pValidation.textContent = `Prompt is ${(rendered.length - p.maxChars).toLocaleString()} characters over limit.`;
  } else if (deciding) {
    pValidation.textContent = 'Review the AI suggestion above.';
  } else if (!draft.name) {
    pValidation.textContent = 'Enter a character name.';
  } else if (!rendered) {
    pValidation.textContent = 'Pick a trait or write a short personality.';
  } else {
    pValidation.textContent = personalityDirty ? 'Unsaved changes' : '';
  }

  const nonArchivedCount = (snap?.characters ?? []).filter((c) => !c.archived).length;
  const archiveArmed = pendingConfirmKey === `archive:${p.characterId}`;
  pArchiveBtn.disabled = busy || nonArchivedCount <= 1;
  pArchiveBtn.title = nonArchivedCount <= 1 ? 'Keep at least one active character' : 'Archive this character';
  pArchiveBtn.textContent = archiveArmed ? 'Confirm archive?' : 'Archive character';
  pArchiveBtn.classList.toggle('danger-confirm', archiveArmed);
}

function renderPersonality(s: SettingsSnapshot): void {
  const p = s.personality;
  pEmpty.hidden = Boolean(p);
  pBody.hidden = !p;
  if (!p) return;

  pName.maxLength = p.maxName;
  const nextBaseline = `${p.characterId}:${JSON.stringify(p.draft)}`;
  const switchedChar = personalityCharId !== p.characterId;
  if (switchedChar || (!personalityDirty && nextBaseline !== personalityBaseline)) {
    personalityCharId = p.characterId;
    personalityBaseline = nextBaseline;
    personalityDirty = false;
    importedBackup = null;
    pImported.hidden = true;
    dismissSuggestion();
    fillPersonalityForm(p.draft);
  }
  refreshPersonalityControls();
}

function dismissSuggestion(): void {
  suggestedPersonality = '';
  pSuggestion.hidden = true;
  pProposed.textContent = '';
}

// ─── Tab 2: Look & Models ─────────────────────────────────────
function syncJobPolling(s: SettingsSnapshot): void {
  const job = s.look.activeJob;
  const shouldPoll = Boolean(
    isLookTabVisible() &&
    job &&
    (job.status === 'queued' || job.status === 'running'),
  );
  if (shouldPoll && jobPollTimer === 0) {
    jobPollTimer = window.setInterval(() => {
      if (!closed && isLookTabVisible()) {
        void dispatch({ type: 'refreshPro2dJobs' }, { quiet: true });
      }
    }, PRO2D_POLL_MS);
  } else if (!shouldPoll && jobPollTimer !== 0) {
    window.clearInterval(jobPollTimer);
    jobPollTimer = 0;
  }
}

function renderLook(s: SettingsSnapshot): void {
  const { look } = s;

  // Top action buttons
  lookPhotoBtn.hidden = !look.canMakeFromPhoto;
  if (!look.canMakeFromPhoto) lookPhotoForm.hidden = true;
  lookImportBtn.disabled = busy || !look.canUploadFile || Boolean(look.pickedUpload);
  lookImportBtn.title = look.canUploadFile
    ? 'Import a .vrm, .pro2d / .zip Pro2D bundle, or unpacked Pro2D model.json'
    : 'File import unavailable';
  lookRefreshBtn.disabled = busy;

  // Active Pro2D Job Banner
  const job = look.activeJob;
  lookJob.hidden = !job;
  if (job) {
    lookJobTitle.textContent = job.name || job.slug || 'Building avatar';
    lookJobWord.textContent = job.statusWord || job.status;
    lookJobWord.className = 'pill ' + (job.status === 'ready' ? 'ok' : job.status === 'failed' ? 'danger' : 'accent');

    const inFlight = job.status === 'queued' || job.status === 'running';
    lookJobProgress.hidden = !inFlight;
    if (inFlight) {
      lookJobProgress.value = normalizeProgress(job.progressPct);
    }

    lookJobLine.hidden = !job.line;
    lookJobLine.textContent = job.line ?? '';

    const hasQuestion = job.question !== null;
    lookJobQuestion.hidden = !hasQuestion;
    if (job.question) {
      lookJobQText.textContent = job.question.text;
      const optFrag = document.createDocumentFragment();
      for (const opt of job.question.options) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn soft xs';
        btn.textContent = opt;
        btn.addEventListener('click', () => {
          void dispatch({ type: 'replyPro2dJob', jobId: job.jobId, answer: opt });
        });
        optFrag.append(btn);
      }
      lookJobQOpts.replaceChildren(optFrag);
    }

    lookJobReady.hidden = job.status !== 'ready' || !job.slug;
  }

  // Inline Upload Confirmation Card
  const picked = look.pickedUpload;
  lookUpload.hidden = !picked;
  if (picked) {
    const mb = (picked.size / (1024 * 1024)).toFixed(2);
    lookUploadFile.textContent = `${picked.name} · ${mb} MB`;
    lookUploadPhase.textContent = look.uploadPhase ? `${look.uploadPhase}…` : '';
    lookUploadGo.disabled = busy || !lookUploadPerm.checked || Boolean(look.uploadPhase);
  } else {
    lookUploadPerm.checked = false;
  }

  // Inline Note / Error
  const noteMessage = look.error || look.note;
  lookNote.hidden = !noteMessage;
  lookNote.textContent = noteMessage;
  lookNote.classList.toggle('error', Boolean(look.error));

  // Sync live preview controller first so tab visibility and live loading state are accurate
  // before thumbnail preloading evaluates candidates.
  const lookVisible = isLookTabVisible();
  const prevPreviewSlug = lookCtrl.getState().selectedSlug;
  lookCtrl.syncPreview(look.preview, look.appearance.frame, lookVisible);
  if (look.preview?.model.slug !== prevPreviewSlug) {
    lookRenameForm.hidden = true;
  }

  // Ingest session-cached thumbnails & queue offscreen thumbnail preloading when Look is visible
  lookCtrl.syncModels(look.models, look.wearing);

  // Model Cards Grouped: Starters / Your Models / Local Imports (reconciled in place!)
  renderModelGroups(look.models, look.wearing, s.mode);

  // Auto-preview currently worn model on first entry into Look tab if preview is empty
  const autoTarget = look.models.some((m) => m.slug === look.wearing)
    ? look.wearing
    : (look.models[0]?.slug ?? '');
  const autoKey = `${s.mode}:${s.activeCharacterId ?? ''}:${autoTarget}`;
  if (lookVisible && !look.preview && !look.pickedUpload && autoTarget && autoPreviewedKey !== autoKey && !lookCtrl.getState().selecting) {
    autoPreviewedKey = autoKey;
    queueMicrotask(() => {
      if (!closed && snap && !snap.look.preview && !lookCtrl.getState().selecting) {
        lookCtrl.requestSelect(autoTarget);
      }
    });
  }

  // Appearance segmented controls
  for (const btn of framePills.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.frame === look.appearance.frame));
  }
  for (const btn of sizePills.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.size) === look.appearance.size));
  }

  skydiveSettings.hidden = !s.skydive;
  if (s.skydive) {
    const { enabled, speak, status } = s.skydive;
    skydiveEnabled.checked = enabled;
    skydiveSpeech.hidden = skydivePrivacy.hidden = !enabled;
    skydiveMuted.hidden = !s.voice.muted;
    skydiveSpeak.checked = speak;
    skydiveHelp.hidden = !enabled || !speak;
    const message = enabled ? status : 'Show your avatar beside Skydive. ChatGPT keeps Ctrl+Shift+Space.';
    if (skydiveStatus.textContent !== message) skydiveStatus.textContent = message;
  }

  renderStageStatus();
}

function getOrCreateModelCard(slug: string): HTMLButtonElement {
  const existing = modelCardNodes.get(slug);
  if (existing) return existing;

  const card = (tplModelCard.content.firstElementChild as HTMLButtonElement).cloneNode(true) as HTMLButtonElement;
  card.dataset.slug = slug;
  card.dataset.tone = toneForSlug(slug);

  card.addEventListener('click', () => {
    const model = snap?.look.models.find((m) => m.slug === slug);
    if (!model) return;
    const ctrl = lookCtrl.getState();
    const force = ctrl.status.phase === 'error' || ctrl.selectedSlug !== slug;
    lookCtrl.requestSelect(slug, { force });
  });

  card.addEventListener('dblclick', (event) => {
    event.preventDefault();
    const model = snap?.look.models.find((m) => m.slug === slug);
    if (!model || model.unavailable || !model.actions.includes('apply') || busy) return;
    if (model.slug === snap?.look.wearing && !snap.look.preview?.draft) return;
    void dispatch({ type: 'useModel', slug: model.slug });
  });

  modelCardNodes.set(slug, card);
  return card;
}

function renderModelGroups(models: readonly LookModelItem[], wearing: string, mode: AppMode): void {
  // Update filter pills for current mode
  if (mode === 'heysimp' && lookFilter === 'local') lookFilter = 'all';
  if (mode === 'local' && lookFilter === 'mine') lookFilter = 'all';
  for (const btn of lookFilters.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    const f = btn.dataset.lfilter as LookFilter | undefined;
    if (f === 'mine') btn.hidden = mode !== 'heysimp';
    if (f === 'local') btn.hidden = mode !== 'local';
    btn.setAttribute('aria-pressed', String(f === lookFilter));
  }

  // Prune DOM cache for models that no longer exist
  const present = new Set(models.map((m) => m.slug));
  for (const cachedSlug of [...modelCardNodes.keys()]) {
    if (!present.has(cachedSlug)) modelCardNodes.delete(cachedSlug);
  }

  const query = lookQuery.trim().toLowerCase();
  const matchesFilter = (m: LookModelItem): boolean => {
    if (lookFilter === 'starters' && m.source !== 'starter' && m.source !== 'builtin') return false;
    if (lookFilter === 'mine' && m.source !== 'generated' && m.source !== 'uploaded') return false;
    if (lookFilter === 'local' && m.source !== 'local') return false;
    if (!query) return true;
    return (
      m.name.toLowerCase().includes(query) ||
      m.slug.toLowerCase().includes(query) ||
      FORMAT_LABELS[m.format].toLowerCase().includes(query)
    );
  };

  const filtered = models.filter(matchesFilter);
  const groups: { id: string; title: string; items: LookModelItem[] }[] = [
    { id: 'starters', title: 'Starters', items: filtered.filter((m) => m.source === 'starter' || m.source === 'builtin') },
    { id: 'mine', title: 'Your Models', items: filtered.filter((m) => m.source === 'generated' || m.source === 'uploaded') },
    { id: 'local', title: 'Local Imports', items: filtered.filter((m) => m.source === 'local') },
  ].filter((g) => g.items.length > 0);

  const layoutKey = groups.length === 0
    ? `empty:${models.length === 0 ? 'none' : 'filtered'}`
    : groups.map((g) => `${g.id}:${g.items.map((m) => m.slug).join(',')}`).join('|');

  if (layoutKey !== renderedLookLayoutKey) {
    renderedLookLayoutKey = layoutKey;
    const frag = document.createDocumentFragment();
    if (groups.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted-xs empty-inline';
      empty.textContent = models.length === 0
        ? 'No models found yet. Import a VRM or Pro2D file to get started.'
        : 'No models match this filter.';
      frag.append(empty);
    } else {
      for (const group of groups) {
        const section = document.createElement('section');
        const head = document.createElement('div');
        head.className = 'model-group-head';
        const heading = document.createElement('span');
        heading.className = 'model-group-title';
        heading.textContent = group.title;
        const count = document.createElement('span');
        count.className = 'model-group-count';
        count.textContent = String(group.items.length);
        head.append(heading, count);

        const grid = document.createElement('div');
        grid.className = 'model-grid';
        for (const model of group.items) {
          grid.append(getOrCreateModelCard(model.slug));
        }
        section.append(head, grid);
        frag.append(section);
      }
    }
    lookGroups.replaceChildren(frag);
  }

  // Patch all visible card fields in place (preserves scroll, focus, and double-click events!)
  const ctrl = lookCtrl.getState();
  for (const group of groups) {
    for (const model of group.items) {
      const card = getOrCreateModelCard(model.slug);
      const isWearing = model.wearing || model.slug === wearing;
      const isSelected = model.slug === ctrl.selectedSlug;
      card.dataset.revision = model.revision;
      card.setAttribute('aria-pressed', String(isSelected));
      card.classList.toggle('unavailable', Boolean(model.unavailable));
      card.title = model.unavailable
        ? `${model.name} · ${model.unavailable}`
        : `${model.name} (${FORMAT_LABELS[model.format]}) · Click to preview, double-click to use`;

      const badge = card.querySelector<HTMLElement>('.model-badge');
      if (badge) badge.hidden = !isWearing;

      const nameEl = card.querySelector<HTMLElement>('.model-name');
      if (nameEl && nameEl.textContent !== model.name) nameEl.textContent = model.name;

      const metaEl = card.querySelector<HTMLElement>('.model-meta');
      if (metaEl) {
        const metaText = model.unavailable ? 'Unavailable' : FORMAT_LABELS[model.format];
        if (metaEl.textContent !== metaText) metaEl.textContent = metaText;
        metaEl.classList.toggle('error', Boolean(model.unavailable));
      }

      const thumb = card.querySelector<HTMLImageElement>('.model-thumb');
      const cached = lookCtrl.getThumbnail(model.slug, model.revision);
      if (thumb) {
        if (cached) {
          if (thumb.src !== cached) thumb.src = cached;
          thumb.hidden = false;
          thumb.classList.add('loaded');
        } else {
          thumb.hidden = true;
          thumb.classList.remove('loaded');
        }
      }
      card.classList.toggle('is-preloading', !cached && lookCtrl.isThumbnailPending(model.slug, model.revision));
    }
  }
}

function renderLookControls(): void {
  if (!snap) return;
  const { look, mode } = snap;
  const preview = look.preview;
  const ctrl = lookCtrl.getState();
  const stageReadyNow = Boolean(preview && ctrl.status.phase === 'ready' && !preview.model.unavailable);
  const selectedSlug = ctrl.selectedSlug ?? look.wearing;
  const selectedItem = look.models.find((m) => m.slug === selectedSlug) ?? null;
  const activePreviewMatches = Boolean(preview && preview.model.slug === selectedSlug);

  const isDraft = Boolean(activePreviewMatches && preview?.draft);
  const isWearing = Boolean(!isDraft && selectedSlug && selectedSlug === look.wearing);
  lookPreviewName.textContent = (activePreviewMatches ? preview?.model.name : null) ?? selectedItem?.name ?? 'Choose a model';

  const format = (activePreviewMatches ? preview?.model.format : null) ?? selectedItem?.format ?? null;
  lookPreviewFormat.hidden = !format;
  if (format) lookPreviewFormat.textContent = FORMAT_LABELS[format];

  if (ctrl.status.phase === 'selecting' || ctrl.status.phase === 'loading') {
    lookPreviewState.textContent = 'Loading…';
    lookPreviewState.className = 'pill accent';
  } else if (isDraft) {
    lookPreviewState.textContent = 'Unsaved draft';
    lookPreviewState.className = 'pill warn';
  } else if (isWearing) {
    lookPreviewState.textContent = 'In use';
    lookPreviewState.className = 'pill ok';
  } else if (ctrl.status.phase === 'error') {
    lookPreviewState.textContent = 'Error';
    lookPreviewState.className = 'pill danger';
  } else {
    lookPreviewState.textContent = 'Preview';
    lookPreviewState.className = 'pill accent';
  }

  // Rename / Delete buttons for owned or uploaded models
  const actions = (activePreviewMatches ? preview?.model.actions : null) ?? selectedItem?.actions ?? [];
  const canRename = Boolean(selectedSlug && !isDraft && actions.includes('rename'));
  const canDelete = Boolean(selectedSlug && !isDraft && actions.includes('delete'));
  lookRenameBtn.hidden = !canRename;
  lookDeleteBtn.hidden = !canDelete;
  const delKey = selectedSlug ? `del-model:${selectedSlug}` : '';
  const delArmed = Boolean(delKey && pendingConfirmKey === delKey);
  lookDeleteBtn.textContent = delArmed ? 'Confirm delete?' : 'Delete';
  lookDeleteBtn.classList.toggle('danger-confirm', delArmed);

  // Draft / Apply buttons
  lookCancelDraftBtn.hidden = !isDraft;
  lookSaveDraftBtn.hidden = !isDraft;
  lookSaveDraftBtn.disabled = busy || !stageReadyNow;

  const unavailable = Boolean((activePreviewMatches ? preview?.model.unavailable : null) || selectedItem?.unavailable);
  const canApply = Boolean(selectedSlug && !unavailable && (isDraft ? stageReadyNow : (!isWearing && actions.includes('apply'))));
  lookUseBtn.textContent = isWearing ? 'In use' : 'Use this look';
  lookUseBtn.disabled = busy || !canApply;

  // Tweak look (owned generated model in HeySimp) vs Copy Starter (starter in HeySimp)
  const canTweak = mode === 'heysimp' && !isDraft && Boolean(selectedItem?.owned && selectedItem.source === 'generated');
  const canCopy = mode === 'heysimp' && !isDraft && Boolean(selectedItem && !selectedItem.owned && selectedItem.source === 'starter');
  lookTweakForm.hidden = !canTweak;
  lookTweakSendBtn.disabled = busy || !lookTweakInput.value.trim();
  lookCopyBar.hidden = !canCopy;
  lookCopyBtn.disabled = busy;
  skydiveEnabled.disabled = skydiveSpeak.disabled = skydiveCopy.disabled = busy;
}

// ─── Tab 3: Voice ─────────────────────────────────────────────
function renderVoice(s: SettingsSnapshot): void {
  const { voice } = s;

  voiceEnabled.checked = !voice.muted;

  // Status badge
  if (voice.muted) {
    voiceStatusBadge.textContent = 'Muted';
    voiceStatusBadge.className = 'pill';
  } else if (voice.provider === 'heysimp') {
    voiceStatusBadge.textContent = 'HeySimp Voices';
    voiceStatusBadge.className = 'pill accent';
  } else if (voice.provider === 'pocket') {
    voiceStatusBadge.textContent = voice.pocketStatus === 'ready'
      ? 'Pocket TTS Ready'
      : voice.pocketStatus === 'downloading'
        ? 'Downloading…'
        : voice.pocketStatus === 'failed'
          ? 'Pocket TTS Error'
          : 'Not downloaded';
    voiceStatusBadge.className = 'pill ' + (voice.pocketStatus === 'ready' ? 'ok' : 'warn');
  } else if (voice.provider === 'system') {
    voiceStatusBadge.textContent = 'System Voice';
    voiceStatusBadge.className = 'pill accent';
  } else {
    voiceStatusBadge.textContent = 'Custom TTS';
    voiceStatusBadge.className = 'pill accent';
  }

  // Pocket TTS Setup Banner (when Pocket TTS is active and not yet installed/ready)
  const showPocketBanner = voice.provider === 'pocket' && voice.pocketStatus !== 'ready';
  pocketBanner.hidden = !showPocketBanner;
  if (showPocketBanner) {
    const downloading = voice.pocketStatus === 'downloading';
    pocketNote.textContent = voice.pocketNote || 'Natural built-in voices with .wav voice cloning.';
    pocketProgress.hidden = !downloading;
    if (downloading) pocketProgress.value = normalizeProgress(voice.pocketProgress);
    pocketSetupBtn.disabled = busy || downloading;
    pocketSetupBtn.textContent = downloading
      ? `Downloading ${normalizeProgress(voice.pocketProgress)}%…`
      : voice.pocketStatus === 'failed'
        ? 'Retry Pocket TTS setup'
        : 'Set up Pocket TTS (~150 MB)';
  }

  // Filters (HeySimp & Pocket TTS) vs Heading (System / OpenAI-compatible TTS)
  const showFilters = voice.provider === 'heysimp' || voice.provider === 'pocket';
  voiceFilters.hidden = !showFilters;
  voiceLocalHeading.hidden = showFilters;
  voiceLocalHeading.textContent = voice.provider === 'system'
    ? 'System voices'
    : voice.provider === 'compatible'
      ? 'Custom TTS voice'
      : 'Pocket TTS voices';

  for (const btn of voiceFilters.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    if (btn.dataset.vfilter === 'clones') {
      btn.textContent = voice.provider === 'pocket' ? 'My Clips' : 'My Clones';
    }
    btn.setAttribute('aria-pressed', String(btn.dataset.vfilter === voiceFilter));
  }

  // Clone voice toggle button
  voiceCloneToggle.hidden = !voice.canClone;
  if (!voice.canClone) voiceCloneForm.hidden = true;
  voiceCloneToggle.textContent = voice.provider === 'pocket' ? '+ Add voice clip (.wav)' : '+ Clone voice';
  voiceCloneGo.textContent = voice.provider === 'pocket' ? 'Pick .wav…' : 'Pick audio…';

  // Voice list
  const filtered = filterVoices(voice.voices, voice.provider);
  renderVoiceCards(filtered, voice.selectedVoiceId);

  // Voice Advanced section
  renderVoiceAdvanced(s);
}

function filterVoices(voices: readonly VoiceOption[], provider: VoiceState['provider']): VoiceOption[] {
  if (provider !== 'heysimp' && provider !== 'pocket') return [...voices];
  switch (voiceFilter) {
    case 'female':
      return voices.filter((v) => v.gender === 'female');
    case 'male':
      return voices.filter((v) => v.gender === 'male');
    case 'clones':
      return voices.filter((v) => v.kind === 'cloned' || v.kind === 'pocket_custom');
    case 'all':
    default:
      return [...voices];
  }
}

function renderVoiceCards(voices: readonly VoiceOption[], selectedId: string): void {
  voiceEmpty.hidden = voices.length > 0;
  const frag = document.createDocumentFragment();

  for (const v of voices) {
    const card = (tplVoiceCard.content.firstElementChild as HTMLElement).cloneNode(true) as HTMLElement;
    const isSelected = v.id === selectedId;
    const isPlaying = v.id === playingVoiceId;
    card.dataset.voiceId = v.id;
    card.classList.toggle('selected', isSelected);

    const playBtn = card.querySelector<HTMLButtonElement>('.voice-play')!;
    playBtn.classList.toggle('playing', isPlaying);
    playBtn.disabled = v.status === 'pending' || v.status === 'failed';
    const playIcon = playBtn.querySelector<SVGElement>('.icon-play');
    const stopIcon = playBtn.querySelector<SVGElement>('.icon-stop');
    if (playIcon) playIcon.toggleAttribute('hidden', isPlaying);
    if (stopIcon) stopIcon.toggleAttribute('hidden', !isPlaying);
    playBtn.addEventListener('click', () => void toggleVoicePreview(v.id));

    const nameEl = card.querySelector<HTMLElement>('.voice-name')!;
    nameEl.textContent = v.name;

    const tagEl = card.querySelector<HTMLElement>('.voice-tag')!;
    const tagText = v.status === 'pending'
      ? 'Processing'
      : v.status === 'failed'
        ? 'Failed'
        : v.kind === 'cloned'
          ? 'Clone'
          : v.kind === 'pocket_custom'
            ? 'Clip'
            : '';
    tagEl.textContent = tagText;
    tagEl.hidden = !tagText;

    const detailEl = card.querySelector<HTMLElement>('.voice-detail')!;
    detailEl.textContent = v.detail || (v.gender === 'female' ? 'Female' : v.gender === 'male' ? 'Male' : '');

    const useBtn = card.querySelector<HTMLButtonElement>('.voice-use')!;
    useBtn.textContent = isSelected ? 'Selected' : 'Use';
    useBtn.className = isSelected ? 'btn soft xs voice-use' : 'btn secondary xs voice-use';
    useBtn.disabled = isSelected || v.status === 'pending' || v.status === 'failed';
    useBtn.addEventListener('click', () => {
      void dispatch({ type: 'selectVoice', voiceId: v.id });
    });

    const delBtn = card.querySelector<HTMLButtonElement>('.voice-del')!;
    if (v.removable) {
      delBtn.hidden = false;
      const delKey = `del-voice:${v.id}`;
      const armed = pendingConfirmKey === delKey;
      delBtn.classList.toggle('danger-confirm', armed);
      delBtn.title = armed ? 'Click again to delete' : 'Delete voice';
      if (armed) {
        delBtn.replaceChildren(document.createTextNode('Delete?'));
      }
      delBtn.addEventListener('click', () => {
        requestTwoStepConfirm(
          delKey,
          () => {
            if (playingVoiceId === v.id) stopVoicePreview();
            void dispatch({ type: 'deleteVoice', voiceId: v.id });
          },
          () => { if (snap) renderVoice(snap); },
        );
      });
    }

    frag.append(card);
  }

  voiceList.replaceChildren(frag);
}

function renderVoiceAdvanced(s: SettingsSnapshot): void {
  const { voice, mode } = s;
  const syncKey = `${mode}|${voice.provider}|${voice.systemVoice}|${voice.systemVoices.join(',')}|${voice.compatible.url}|${voice.compatible.model}|${voice.compatible.voice}|${voice.compatible.hasKey}`;

  if (!voiceAdvDirty && syncKey !== voiceAdvSyncedKey) {
    voiceAdvSyncedKey = syncKey;

    const providerOpts: { value: VoiceState['provider']; label: string }[] = mode === 'heysimp'
      ? [
          { value: 'heysimp', label: 'HeySimp Cloud Voices' },
          { value: 'pocket', label: 'Pocket TTS (Built-in)' },
          { value: 'system', label: 'System Voice (OS)' },
          { value: 'compatible', label: 'OpenAI-compatible TTS' },
        ]
      : [
          { value: 'pocket', label: 'Pocket TTS (Built-in)' },
          { value: 'system', label: 'System Voice (OS)' },
          { value: 'compatible', label: 'OpenAI-compatible TTS' },
        ];

    voiceProviderSelect.replaceChildren(
      ...providerOpts.map((o) => new Option(o.label, o.value, false, o.value === voice.provider)),
    );

    const sysOptions = [
      new Option('Automatic', ''),
      ...voice.systemVoices.map((name) => new Option(name, name)),
    ];
    if (voice.systemVoice && !voice.systemVoices.includes(voice.systemVoice)) {
      sysOptions.push(new Option(`${voice.systemVoice} (saved)`, voice.systemVoice));
    }
    voiceSystemSelect.replaceChildren(...sysOptions);
    voiceSystemSelect.value = voice.systemVoice;

    voiceCompatUrl.value = voice.compatible.url;
    voiceCompatModel.value = voice.compatible.model;
    voiceCompatVoice.value = voice.compatible.voice;
    voiceCompatKey.value = '';
    voiceCompatKey.placeholder = voice.compatible.hasKey ? 'Saved · enter to replace' : 'Optional API key';
    voiceCompatRemove.checked = false;
    voiceCompatRemoveWrap.hidden = !voice.compatible.hasKey;
  }

  const chosenProvider = voiceProviderSelect.value as VoiceState['provider'];
  voiceSystemWrap.hidden = chosenProvider !== 'system';
  voiceCompatWrap.hidden = chosenProvider !== 'compatible';
  voiceCompatKey.disabled = voiceCompatRemove.checked;
}

// ─── Tab 4: Modules ───────────────────────────────────────────
function renderModules(s: SettingsSnapshot): void {
  const { modules } = s;

  modImportBtn.disabled = busy || !modules.available;
  modGithubBtn.disabled = busy || !modules.available || !modGithubInput.value.trim();

  // Running module banner
  modRunning.hidden = !modules.runningTitle;
  if (modules.runningTitle) {
    modRunningTitle.textContent = modules.runningTitle;
    modRunningMode.textContent = modules.runningMode ?? 'active';
    modRunningMode.hidden = !modules.runningMode;
  }

  modNotice.hidden = !modules.notice;
  modNotice.textContent = modules.notice;

  if (!modules.available) {
    modList.replaceChildren();
    modEmpty.hidden = false;
    modEmptyText.textContent = 'Embedded modules runtime is not available in this session.';
    return;
  }

  if (modules.modules.length === 0) {
    modList.replaceChildren();
    modEmpty.hidden = false;
    modEmptyText.textContent = 'No modules installed yet. Import a .heymod file or install from GitHub.';
    return;
  }

  modEmpty.hidden = true;
  const frag = document.createDocumentFragment();

  for (const mod of modules.modules) {
    frag.append(buildModuleCard(mod));
  }

  modList.replaceChildren(frag);
}

function buildModuleCard(mod: ModuleCard): HTMLElement {
  const card = document.createElement('article');
  card.className = mod.running ? 'mod-card running' : 'mod-card';

  const info = document.createElement('div');
  info.className = 'mod-info';

  const head = document.createElement('div');
  head.className = 'mod-head';

  const title = document.createElement('strong');
  title.className = 'mod-title';
  title.textContent = mod.title;
  head.append(title);

  const trust = document.createElement('span');
  trust.className = mod.trust === 'data_only' ? 'pill ok' : 'pill warn';
  trust.textContent = mod.trust === 'data_only' ? 'Data only' : 'Runs local code';
  head.append(trust);

  if (mod.running) {
    const live = document.createElement('span');
    live.className = 'pill accent';
    live.textContent = 'Running';
    head.append(live);
  } else if (mod.updateAvailable) {
    const upd = document.createElement('span');
    upd.className = 'pill accent';
    upd.textContent = 'Update';
    head.append(upd);
  }

  const summary = document.createElement('p');
  summary.className = 'mod-summary';
  summary.textContent = mod.summary;

  info.append(head, summary);

  const actions = document.createElement('div');
  actions.className = 'mod-actions';

  if (mod.running) {
    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'btn danger-soft sm';
    stopBtn.textContent = 'Stop';
    stopBtn.addEventListener('click', () => void dispatch({ type: 'stopModule' }));
    actions.append(stopBtn);
  } else if (mod.installed && mod.installationId) {
    const installId = mod.installationId;
    if (mod.canStartLive) {
      const startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'btn primary sm';
      startBtn.textContent = 'Start';
      startBtn.addEventListener('click', () => void dispatch({ type: 'startModule', installationId: installId }));
      actions.append(startBtn);
    }
    if (mod.canReplay) {
      const replayBtn = document.createElement('button');
      replayBtn.type = 'button';
      replayBtn.className = 'btn secondary sm';
      replayBtn.textContent = 'Replay';
      replayBtn.addEventListener('click', () => void dispatch({ type: 'startModule', installationId: installId, replay: true }));
      actions.append(replayBtn);
    }
    const rmKey = `rm-mod:${installId}`;
    const armed = pendingConfirmKey === rmKey;
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = armed ? 'btn danger-soft sm danger-confirm' : 'btn ghost sm';
    removeBtn.textContent = armed ? 'Remove?' : 'Remove';
    removeBtn.addEventListener('click', () => {
      requestTwoStepConfirm(
        rmKey,
        () => void dispatch({ type: 'removeModule', installationId: installId }),
        () => { if (snap) renderModules(snap); },
      );
    });
    actions.append(removeBtn);
  } else {
    const installBtn = document.createElement('button');
    installBtn.type = 'button';
    installBtn.className = 'btn soft sm';
    installBtn.textContent = 'Install';
    installBtn.addEventListener('click', () => void dispatch({ type: 'installStarterModule', starterId: mod.id }));
    actions.append(installBtn);
  }

  card.append(info, actions);
  return card;
}

// ─── Tab 5: AI Engine ─────────────────────────────────────────
function renderEngine(s: SettingsSnapshot): void {
  const isHeySimp = s.mode === 'heysimp';
  engineHeySimp.hidden = !isHeySimp;
  engineLocal.hidden = isHeySimp;

  if (isHeySimp) {
    renderHeySimpEngine(s);
  } else {
    renderLocalEngine(s);
  }
}

function renderHeySimpEngine(s: SettingsSnapshot): void {
  const hs = s.engine.heysimp;
  hsEmail.textContent = s.signIn.email || 'Signed in';

  // Daily spending meter (compact inline inside account strip)
  const spend = hs.spending;
  hsSpending.hidden = !spend;
  if (spend) {
    if (spend.capUsd !== null && spend.capUsd > 0) {
      hsSpendingText.textContent = `$${spend.spentUsd.toFixed(2)} / $${spend.capUsd.toFixed(2)} today`;
      hsSpendingBar.hidden = false;
      hsSpendingBar.value = Math.min(100, Math.round((spend.spentUsd / spend.capUsd) * 100));
    } else {
      hsSpendingText.textContent = `$${spend.spentUsd.toFixed(2)} today`;
      hsSpendingBar.hidden = true;
    }
  }

  // Sync source tab on initial render or when active chat override changes
  const liveSource: HsSourceTab = hs.chatOverride === 'agent'
    ? 'agent'
    : hs.chatOverride === 'compatible' || hs.chatOverride === 'ollama'
      ? 'custom'
      : 'cloud';
  if (hsSourceTab === null || lastHsOverride !== hs.chatOverride) {
    lastHsOverride = hs.chatOverride;
    hsSourceTab = liveSource;
  }

  for (const btn of hsSourceTabs.querySelectorAll<HTMLButtonElement>('.source-tab')) {
    const src = btn.dataset.hsSource as HsSourceTab | undefined;
    btn.setAttribute('aria-selected', String(src === hsSourceTab));
    btn.classList.toggle('is-live', src === liveSource);
  }
  hsPaneCloud.hidden = hsSourceTab !== 'cloud';
  hsPaneAgent.hidden = hsSourceTab !== 'agent';
  hsPaneCustom.hidden = hsSourceTab !== 'custom';

  const overridden = hs.chatOverride !== 'heysimp';
  hsResetOverrideBtn.hidden = !overridden;

  // Cloud chat model cards
  const frag = document.createDocumentFragment();
  for (const model of hs.models) {
    const isActive = !overridden && model.id === hs.chatModel;
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'engine-card';
    card.setAttribute('aria-pressed', String(isActive));

    const head = document.createElement('div');
    head.className = 'engine-card-head';
    const title = document.createElement('strong');
    title.textContent = model.name;
    head.append(title);

    if (isActive) {
      const badge = document.createElement('span');
      badge.className = 'pill accent';
      badge.textContent = 'Active';
      head.append(badge);
    }

    const about = document.createElement('small');
    about.textContent = model.about;

    card.append(head, about);
    card.addEventListener('click', () => {
      if (!isActive) void dispatch({ type: 'setHeySimpChatModel', modelId: model.id });
    });
    frag.append(card);
  }
  hsModels.replaceChildren(frag);

  // Custom / Ollama section sync
  const syncKey = `${hs.compatible.url}|${hs.compatible.model}|${hs.compatible.hasKey}|${hs.ollamaUrl}|${hs.ollamaModel}`;
  if (!hsAdvDirty && syncKey !== hsAdvSyncedKey) {
    hsAdvSyncedKey = syncKey;
    hsCompatUrl.value = hs.compatible.url;
    hsCompatModel.value = hs.compatible.model;
    hsCompatKey.value = '';
    hsCompatKey.placeholder = hs.compatible.hasKey ? 'Saved · enter to replace' : 'Optional API key';
    hsOllamaUrl.value = hs.ollamaUrl;
    hsOllamaModel.value = hs.ollamaModel;
  }
  hsCompatSaved.textContent = hs.compatible.hasKey ? 'API key saved' : '';

  // CLI Agent pane
  const hsAgentActive = hs.chatOverride === 'agent';
  hsAgentCard.classList.toggle('active', hsAgentActive);
  hsAgentCard.classList.toggle('paired', hs.agentPaired);
  if (hsAgentActive && hs.agentPaired) {
    hsAgentPill.textContent = 'Active & paired';
    hsAgentPill.className = 'pill ok';
    hsAgentNote.textContent = 'CLI agent is paired and handling replies instead of HeySimp cloud.';
  } else if (hs.agentPaired) {
    hsAgentPill.textContent = 'Paired';
    hsAgentPill.className = 'pill ok';
    hsAgentNote.textContent = 'CLI agent is paired. Click Use CLI agent to route chat through it.';
  } else if (hs.agentWaiting) {
    hsAgentPill.textContent = 'Waiting for agent…';
    hsAgentPill.className = 'pill warn';
    hsAgentNote.textContent = 'Paste the 1-line prompt into Codex, Claude Code, or Gemini CLI. It will connect automatically.';
  } else if (hsAgentActive) {
    hsAgentPill.textContent = 'Not paired';
    hsAgentPill.className = 'pill warn';
    hsAgentNote.textContent = 'Copy the 1-line prompt and paste it into Codex, Claude Code, or Gemini CLI to pair.';
  } else {
    hsAgentPill.textContent = 'Optional';
    hsAgentPill.className = 'pill';
    hsAgentNote.textContent = 'Route chat through your Codex, Claude Code, Gemini CLI, or other AI subscription using a 1-line prompt.';
  }
  hsCopyAgentBtn.className = hsAgentActive && hs.agentPaired ? 'btn secondary sm' : 'btn primary sm';
  hsUseAgentBtn.textContent = hsAgentActive ? 'Use HeySimp cloud' : 'Use CLI agent';
  hsUseAgentBtn.className = hsAgentActive ? 'btn ghost sm' : 'btn soft sm';
  hsAgentGuide.hidden = !hs.agentGuidePath;
  if (hs.agentGuidePath) {
    hsAgentGuide.textContent = `Local instructions file: ${hs.agentGuidePath}`;
    hsAgentGuide.title = hs.agentGuidePath;
  }
  hsBridgeCard.hidden = !hs.workBridgeAvailable;
}

function isModelOptionInstalled(
  local: SettingsSnapshot['engine']['local'],
  opt: HardwareModelOption,
  backend: LocalLlmBackend,
): boolean {
  if (backend === 'ollama') {
    if (!local.ollamaRunning) return false;
    const tag = opt.ollamaTag.toLowerCase();
    return local.ollamaModels.some((m) => {
      const lower = m.toLowerCase();
      return lower === tag || lower.startsWith(`${tag}:`) || tag.startsWith(`${lower}:`);
    });
  }
  return local.llamaServerInstalled && local.installedGgufs.includes(opt.ggufFilename);
}

function isModelOptionActive(
  local: SettingsSnapshot['engine']['local'],
  opt: HardwareModelOption,
  backend: LocalLlmBackend,
): boolean {
  const cur = local.selectedModel.trim().toLowerCase();
  if (!cur) return false;
  if (backend === 'ollama') {
    const tag = opt.ollamaTag.toLowerCase();
    return cur === tag || cur.startsWith(`${tag}:`) || tag.startsWith(`${cur}:`);
  }
  return cur === opt.ggufFilename.toLowerCase();
}

const TIER_TAB_SHORT: Record<HardwareTierId, { title: string; sub: string }> = {
  no_gpu: { title: 'No GPU', sub: 'CPU' },
  weak_gpu: { title: 'Weak GPU', sub: '4–6 GB' },
  moderate_gpu: { title: 'Moderate GPU', sub: '8–12 GB' },
  strong_gpu: { title: 'Strong GPU', sub: '16–32+ GB' },
};

function renderLocalEngine(s: SettingsSnapshot): void {
  const local = s.engine.local;
  const hw = local.hardware;
  const isOllama = local.backend === 'ollama';
  const isLlama = local.backend === 'llama_server';
  const isAgent = local.backend === 'agent';
  const liveSource: LocalSourceTab = isAgent
    ? 'agent'
    : isOllama || local.backend === 'compatible'
      ? 'custom'
      : 'local';

  if (localSourceTab === null || lastLocalBackend !== local.backend) {
    lastLocalBackend = local.backend;
    localSourceTab = liveSource;
  }

  for (const btn of localSourceTabs.querySelectorAll<HTMLButtonElement>('.source-tab')) {
    const src = btn.dataset.localSource as LocalSourceTab | undefined;
    btn.setAttribute('aria-selected', String(src === localSourceTab));
    btn.classList.toggle('is-live', src === liveSource);
  }
  localPaneAgent.hidden = localSourceTab !== 'agent';
  localPaneLocal.hidden = localSourceTab !== 'local';
  localPaneCustom.hidden = localSourceTab !== 'custom';

  // Pane 1: CLI Agent
  localAgentCard.classList.toggle('active', isAgent);
  localAgentCard.classList.toggle('paired', local.agentPaired);
  if (isAgent && local.agentPaired) {
    localAgentPill.textContent = 'Active & paired';
    localAgentPill.className = 'pill ok';
    localAgentNote.textContent = 'CLI agent is paired and handling replies. No local model download needed.';
  } else if (local.agentPaired) {
    localAgentPill.textContent = 'Paired';
    localAgentPill.className = 'pill ok';
    localAgentNote.textContent = 'CLI agent is paired. Click Use CLI agent to switch replies to it.';
  } else if (local.agentWaiting) {
    localAgentPill.textContent = 'Waiting for agent…';
    localAgentPill.className = 'pill warn';
    localAgentNote.textContent = 'Paste the 1-line prompt into Codex, Claude Code, or Gemini CLI. It will connect automatically.';
  } else if (isAgent) {
    localAgentPill.textContent = 'Not paired';
    localAgentPill.className = 'pill warn';
    localAgentNote.textContent = 'Copy the 1-line prompt and paste it into Codex, Claude Code, or Gemini CLI to pair.';
  } else {
    localAgentPill.textContent = 'No download needed';
    localAgentPill.className = 'pill accent';
    localAgentNote.textContent = 'Use your existing Codex, Claude Code, Gemini CLI, or other AI subscription. Copies a 1-line prompt pointing to a local instruction file.';
  }
  localCopyAgentBtn.className = isAgent && local.agentPaired ? 'btn secondary sm' : 'btn primary sm';
  localUseAgentBtn.textContent = isAgent ? 'Use local model' : 'Use CLI agent';
  localUseAgentBtn.className = isAgent ? 'btn ghost sm' : 'btn soft sm';
  localAgentGuide.hidden = !local.agentGuidePath;
  if (local.agentGuidePath) {
    localAgentGuide.textContent = `Local instructions file: ${local.agentGuidePath}`;
    localAgentGuide.title = local.agentGuidePath;
  }

  // Auto-detected hardware bar (Pane 2)
  if (hw) {
    if (hw.summary) {
      localHwText.textContent = `Detected: ${hw.summary}`;
    } else {
      const gpuPart = hw.gpuName
        ? `${hw.gpuName}${hw.vramGb > 0 ? ` (${hw.vramGb} GB VRAM)` : ''}`
        : hw.cpuModel || 'CPU';
      localHwText.textContent = `Detected: ${gpuPart} · ${hw.ramGb} GB RAM`;
    }
    localHwText.title = localHwText.textContent;
  } else {
    localHwText.textContent = 'Detecting hardware…';
    localHwText.title = '';
  }

  localRuntimeBadge.textContent = isLlama
    ? (local.llamaServerInstalled ? 'Built-in active' : 'Built-in engine')
    : (local.llamaServerInstalled ? 'Built-in ready' : 'Built-in');
  localRuntimeBadge.className = 'pill ' + (isLlama && local.llamaServerInstalled ? 'ok' : isLlama ? 'accent' : '');

  // Pane 3: Ollama status + controls
  localOllamaPill.textContent = local.ollamaRunning ? 'Running' : 'Offline';
  localOllamaPill.className = 'pill ' + (local.ollamaRunning ? 'ok' : 'warn');
  localRuntimeHint.textContent = local.ollamaRunning
    ? (isOllama ? 'Active — chatting through your local Ollama server.' : 'Ollama is detected on this PC. Click Use Ollama to switch.')
    : 'Ollama was not detected at this address. Start Ollama and apply its URL to connect.';
  rtOllamaBtn.textContent = isOllama ? 'Using Ollama' : 'Use Ollama';
  rtOllamaBtn.disabled = busy || isOllama;
  localResetBuiltinBtn.hidden = !isOllama;

  const selectedSpec = local.tiers.find((t) => t.id === local.selectedTier) ?? local.tiers[0];
  const bundle = local.setupBundle;
  const llmItem = bundle.items.find((item) => item.id === 'llm');
  const llmDownloading = llmItem?.status === 'downloading' || local.setupState === 'downloading' || local.setupState === 'starting';
  const working = bundle.running || local.setupState === 'downloading' || local.setupState === 'starting';
  if (!llmDownloading) downloadingModelId = null;

  // 4 Hardware Tier Tabs
  const tierFrag = document.createDocumentFragment();
  for (const tier of local.tiers) {
    const isSelected = tier.id === local.selectedTier;
    const isRecommended = hw?.recommendedTier === tier.id;
    const short = TIER_TAB_SHORT[tier.id];

    const tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.className = 'tier-tab';
    tabBtn.setAttribute('role', 'tab');
    tabBtn.setAttribute('aria-selected', String(isSelected));
    tabBtn.title = tier.hardwareHint;

    const titleEl = document.createElement('span');
    titleEl.className = 'tier-tab-label';
    titleEl.textContent = short?.title ?? tier.label;

    const subEl = document.createElement('span');
    subEl.className = isRecommended ? 'tier-tab-rec' : 'tier-tab-sub';
    subEl.textContent = isRecommended ? `${short?.sub ?? tier.badge} · Best fit` : (short?.sub ?? tier.badge);

    tabBtn.append(titleEl, subEl);
    tabBtn.addEventListener('click', () => {
      if (!isSelected) void dispatch({ type: 'setLocalTier', tier: tier.id });
    });
    tierFrag.append(tabBtn);
  }
  localTiers.replaceChildren(tierFrag);

  // Filter buttons (All / Vision / Uncensored)
  for (const btn of localModelFilters.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    const f = btn.dataset.mfilter as LocalModelFilter | undefined;
    btn.setAttribute('aria-pressed', String(f === localModelFilter));
  }

  // Self-contained Model Cards (direct Download / Use button on every card; no second explainer box)
  if (selectedSpec) {
    // The suggestion for this PC. Another tier shows that tier's own first choice.
    const suggested = hw?.recommendedTier === selectedSpec.id ? local.recommendation : null;
    const topPickId = suggested?.modelId ?? selectedSpec.primary.id;
    const topPick = selectedSpec.models.find((m) => m.id === topPickId)
      ?? local.tiers.flatMap((t) => t.models).find((m) => m.id === topPickId);
    const allTierModels = topPick
      ? [topPick, ...selectedSpec.models.filter((m) => m.id !== topPickId)]
      : selectedSpec.models;
    const filteredModels = allTierModels.filter((opt) => {
      if (localModelFilter === 'vision') return opt.supportsVision;
      if (localModelFilter === 'uncensored') return opt.uncensored === true;
      return true;
    });
    const isCpuTier = selectedSpec.id === 'no_gpu';
    const memUnit = isCpuTier ? 'RAM' : 'VRAM';
    localFilterCount.textContent = `${filteredModels.length} ${filteredModels.length === 1 ? 'model' : 'models'}`;

    const cardFrag = document.createDocumentFragment();
    for (let i = 0; i < filteredModels.length; i++) {
      const opt = filteredModels[i]!;
      const isTopPick = opt.id === topPickId;
      const isGamingPick = suggested !== null && suggested.gamingModelId === opt.id && !isTopPick;
      const installed = isModelOptionInstalled(local, opt, 'llama_server');
      const active = isLlama && installed && isModelOptionActive(local, opt, 'llama_server');
      const isDownloadingThis = llmDownloading && (
        downloadingModelId === opt.id ||
        (!downloadingModelId && (llmItem?.note.includes(opt.name) || local.setupNote.includes(opt.name)))
      );

      const card = document.createElement('article');
      card.className = 'llm-card' + (active ? ' active' : '');

      const head = document.createElement('div');
      head.className = 'llm-card-head';
      const nameEl = document.createElement('span');
      nameEl.className = 'llm-card-name';
      nameEl.textContent = opt.name;
      nameEl.title = opt.name;

      const badges = document.createElement('span');
      badges.className = 'llm-card-badges';
      if (opt.uncensored) {
        const u = document.createElement('span');
        u.className = 'pill uncensored';
        u.textContent = 'Uncensored';
        badges.append(u);
      }
      if (active) {
        const b = document.createElement('span');
        b.className = 'pill ok';
        b.textContent = 'Active';
        badges.append(b);
      } else if (installed) {
        const b = document.createElement('span');
        b.className = 'pill ok';
        b.textContent = 'Installed';
        badges.append(b);
      } else if (isTopPick) {
        const b = document.createElement('span');
        b.className = 'pill accent';
        b.textContent = 'Top pick';
        badges.append(b);
      }
      if (isGamingPick) {
        const b = document.createElement('span');
        b.className = 'pill accent';
        b.textContent = 'Best while gaming';
        badges.append(b);
      }
      head.append(nameEl, badges);

      const specs = document.createElement('div');
      specs.className = 'llm-card-specs';
      const speedText = opt.estimatedTokPerSec || selectedSpec.estimatedTokPerSec;
      const parts = [
        `${opt.downloadGb.toFixed(1)} GB`,
        `~${opt.ramOrVramGb.toFixed(1)} GB ${memUnit}`,
        ...(speedText ? [speedText] : []),
      ];
      const specText = document.createElement('span');
      specText.textContent = parts.join(' · ');
      specs.append(specText);
      if (opt.supportsVision) {
        const vis = document.createElement('span');
        vis.className = 'pill ok';
        vis.textContent = 'Vision';
        specs.append(vis);
      }
      if (opt.isMoE) {
        const moe = document.createElement('span');
        moe.className = 'pill accent';
        moe.textContent = 'MoE';
        specs.append(moe);
      }

      const desc = document.createElement('p');
      desc.className = 'llm-card-desc';
      desc.textContent = isTopPick && suggested ? suggested.reason : opt.notes;

      const pcWrap = document.createElement('div');
      pcWrap.className = 'llm-pros-cons';
      for (const pro of (opt.pros ?? []).slice(0, 1)) {
        const line = document.createElement('span');
        line.className = 'llm-pro';
        const mark = document.createElement('span');
        mark.className = 'llm-pro-mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = '+';
        const txt = document.createElement('span');
        txt.textContent = pro;
        line.append(mark, txt);
        pcWrap.append(line);
      }
      for (const con of (opt.cons ?? []).slice(0, 1)) {
        const line = document.createElement('span');
        line.className = 'llm-con';
        const mark = document.createElement('span');
        mark.className = 'llm-con-mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = '−';
        const txt = document.createElement('span');
        txt.textContent = con;
        line.append(mark, txt);
        pcWrap.append(line);
      }

      card.append(head, specs, desc);
      if (pcWrap.childElementCount > 0) card.append(pcWrap);

      if (isDownloadingThis) {
        const bar = document.createElement('progress');
        bar.className = 'bar';
        bar.max = 100;
        bar.value = llmItem?.status === 'downloading'
          ? normalizeProgress(llmItem.progress)
          : normalizeProgress(local.setupProgress);
        card.append(bar);
        const noteText = llmItem?.note || local.setupNote;
        if (noteText) {
          const noteEl = document.createElement('small');
          noteEl.className = 'llm-card-note';
          noteEl.textContent = noteText;
          card.append(noteEl);
        }
      }

      const foot = document.createElement('div');
      foot.className = 'llm-card-foot';
      if (isDownloadingThis) {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn ghost xs';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => {
          void dispatch({ type: 'cancelLocalBundle' }, { quiet: true });
        });
        foot.append(cancelBtn);
      }
      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      if (active) {
        actionBtn.className = 'btn soft xs';
        actionBtn.textContent = '✓ Active';
        actionBtn.disabled = true;
      } else if (isDownloadingThis) {
        actionBtn.className = 'btn primary xs';
        actionBtn.textContent = 'Downloading…';
        actionBtn.disabled = true;
      } else if (installed) {
        actionBtn.className = 'btn primary xs';
        actionBtn.textContent = 'Use model';
        actionBtn.disabled = busy || working;
        actionBtn.addEventListener('click', () => {
          void dispatch({ type: 'selectLocalModel', model: opt.ggufFilename, backend: 'llama_server' });
        });
      } else {
        actionBtn.className = 'btn secondary xs';
        actionBtn.textContent = `Download (${opt.downloadGb.toFixed(1)} GB)`;
        actionBtn.disabled = busy || working;
        actionBtn.addEventListener('click', () => {
          downloadingModelId = opt.id;
          void dispatch({
            type: 'downloadLocalBundle',
            items: ['llm'],
            tier: local.selectedTier,
            modelId: opt.id,
            backend: 'llama_server',
          });
        });
      }
      foot.append(actionBtn);
      card.append(foot);
      cardFrag.append(card);
    }
    localModelCards.replaceChildren(cardFrag);
  } else {
    localFilterCount.textContent = '';
    localModelCards.replaceChildren();
  }

  // Installed Ollama model picker
  const showOllamaPicker = local.ollamaRunning && local.ollamaModels.length > 0;
  localOllamaPicker.hidden = !showOllamaPicker;
  if (showOllamaPicker) {
    const opts = local.ollamaModels.map((m) => new Option(m, m));
    if (isOllama && local.selectedModel && !local.ollamaModels.includes(local.selectedModel)) {
      opts.unshift(new Option(local.selectedModel, local.selectedModel));
    }
    localOllamaSelect.replaceChildren(...opts);
    if (isOllama && local.selectedModel) localOllamaSelect.value = local.selectedModel;
  }

  // Save GPU for games
  localGameSleep.checked = local.gameFriendlySleep;

  // Custom / Ollama form sync
  const syncKey = `${local.compatible.url}|${local.compatible.model}|${local.compatible.hasKey}|${local.ollamaUrl}`;
  if (!localAdvDirty && syncKey !== localAdvSyncedKey) {
    localAdvSyncedKey = syncKey;
    localCompatUrl.value = local.compatible.url;
    localCompatModel.value = local.compatible.model;
    localCompatKey.value = '';
    localCompatKey.placeholder = local.compatible.hasKey ? 'Saved · enter to replace' : 'Optional API key';
    localOllamaUrl.value = local.ollamaUrl;
  }
  localCompatSaved.textContent = local.compatible.hasKey ? 'API key saved' : '';
}

// ─── Event Wiring ─────────────────────────────────────────────
function bindEvents(): void {
  // Header mode toggle
  modeHeySimpBtn.addEventListener('click', () => {
    if (snap?.mode !== 'heysimp') void dispatch({ type: 'setMode', mode: 'heysimp' });
  });
  modeLocalBtn.addEventListener('click', () => {
    if (snap?.mode !== 'local') void dispatch({ type: 'setMode', mode: 'local' });
  });

  // New Character Popover
  newCharBtn.addEventListener('click', () => setNewCharPopoverOpen(newCharPopover.hidden));
  el('new-char-close').addEventListener('click', () => setNewCharPopoverOpen(false));
  el('new-char-cancel').addEventListener('click', () => setNewCharPopoverOpen(false));
  el('p-empty-new').addEventListener('click', () => setNewCharPopoverOpen(true));

  newCharForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = newCharName.value.trim();
    if (!name) return;
    const personality = newCharPersonality.value.trim();
    const res = await dispatch({
      type: 'createCharacter',
      name,
      personality,
      ...(selectedPresetId ? { presetId: selectedPresetId } : {}),
    });
    if (res && !res.snapshot.error) {
      setNewCharPopoverOpen(false);
    }
  });

  document.addEventListener('click', (event) => {
    if (!newCharPopover.hidden && event.target instanceof Node) {
      if (!newCharPopover.contains(event.target) && !newCharBtn.contains(event.target)) {
        setNewCharPopoverOpen(false);
      }
    }
  });

  // Left nav tabs
  for (const btn of document.querySelectorAll<HTMLButtonElement>('.nav-tab')) {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab as SettingsTab | undefined;
      if (tab) navigateToTab(tab);
    });
  }

  // Overview navigation & checklist controls
  ovTileEngine.addEventListener('click', () => navigateToTab('engine'));
  ovTileChar.addEventListener('click', () => navigateToTab('personality'));
  ovTileVoice.addEventListener('click', () => navigateToTab('voice'));
  overviewOpenEngineBtn.addEventListener('click', () => navigateToTab('engine'));
  ovHsOpenEngineBtn.addEventListener('click', () => navigateToTab('engine'));
  ovHsSignOutBtn.addEventListener('click', () => void dispatch({ type: 'signOut' }));
  overviewDownloadBtn.addEventListener('click', () => {
    if (!snap || checkedBundleItems.size === 0) return;
    const local = snap.engine.local;
    const matched = findCatalogModel(local, local.selectedModel);
    void dispatch({
      type: 'downloadLocalBundle',
      items: [...checkedBundleItems],
      tier: local.selectedTier,
      ...(matched ? { modelId: matched.id } : {}),
    });
  });
  overviewCancelBtn.addEventListener('click', () => {
    void dispatch({ type: 'cancelLocalBundle' }, { quiet: true });
  });

  // First-screen Local Setup controls
  localQuickGoBtn.addEventListener('click', () => {
    if (!snap) return;
    const selected = CORE_LOCAL_ITEMS.filter((id) => checkedBundleItems.has(id));
    if (!selected.length) return;
    const anyMissing = selected.some((id) => !snap!.engine.local.setupBundle.items.find((i) => i.id === id)?.installed);
    if (!anyMissing) {
      localSetupDismissed = true;
      applySnapshot(snap);
      return;
    }
    void dispatch({
      type: 'downloadLocalBundle',
      items: selected,
      tier: snap.engine.local.selectedTier,
    });
  });
  localQuickCancelBtn.addEventListener('click', () => {
    void dispatch({ type: 'cancelLocalBundle' }, { quiet: true });
  });
  localQuickMoreBtn.addEventListener('click', () => {
    localSetupDismissed = true;
    activeTab = 'engine';
    if (snap) {
      renderRail(snap);
      renderVisiblePanel(snap, true);
      renderEngine(snap);
    }
    void dispatch({ type: 'setTab', tab: 'engine' }, { quiet: true });
  });

  doneBtn.addEventListener('click', () => void dispatch({ type: 'close' }, { quiet: true }));
  toastCloseBtn.addEventListener('click', hideToast);

  // Sign-In controls
  signInGoogleBtn.addEventListener('click', () => void dispatch({ type: 'signInGoogle' }));
  signInForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const email = signInEmail.value.trim();
    const password = signInPassword.value;
    if (!email || !password) return;
    signInPassword.value = '';
    void dispatch({ type: 'signInPassword', email, password }, { secrets: [password] });
  });
  signInCancelBtn.addEventListener('click', () => void dispatch({ type: 'signInCancel' }));
  signInToLocalBtn.addEventListener('click', () => void dispatch({ type: 'setMode', mode: 'local' }));

  // Personality inputs
  for (const field of [pName, pPersonality, pStyle, pDescription, pScenario, pGreeting, pExamples]) {
    field.addEventListener('input', () => {
      personalityDirty = true;
      refreshPersonalityControls();
    });
  }

  pSaveBtn.addEventListener('click', async () => {
    const p = snap?.personality;
    if (!p) return;
    const draft = readPersonalityDraft();
    const res = await dispatch(
      { type: 'savePersonality', draft, createNew: !p.canUpdate },
      { successToast: p.canUpdate ? 'Personality saved.' : 'Created new character.' },
    );
    if (res && !res.snapshot.error) {
      personalityDirty = false;
      importedBackup = null;
      pImported.hidden = true;
      dismissSuggestion();
      if (res.snapshot.personality) {
        personalityBaseline = `${res.snapshot.personality.characterId}:${JSON.stringify(res.snapshot.personality.draft)}`;
      }
      refreshPersonalityControls();
    }
  });

  pSaveNewBtn.addEventListener('click', async () => {
    const draft = readPersonalityDraft();
    const res = await dispatch(
      { type: 'savePersonality', draft, createNew: true },
      { successToast: 'Saved as a new character.' },
    );
    if (res && !res.snapshot.error) {
      personalityDirty = false;
      importedBackup = null;
      pImported.hidden = true;
      dismissSuggestion();
    }
  });

  pAssistBtn.addEventListener('click', async () => {
    const draft = readPersonalityDraft();
    const res = await dispatch({ type: 'assistPersonality', draft });
    const text = res?.assistedText?.trim();
    if (text) {
      suggestedPersonality = text;
      pProposed.textContent = text;
      pSuggestion.hidden = false;
      refreshPersonalityControls();
    }
  });

  el('p-accept').addEventListener('click', () => {
    if (suggestedPersonality) {
      pPersonality.value = suggestedPersonality;
      personalityDirty = true;
    }
    dismissSuggestion();
    refreshPersonalityControls();
    pPersonality.focus();
  });

  el('p-dismiss').addEventListener('click', () => {
    dismissSuggestion();
    refreshPersonalityControls();
  });

  pImportBtn.addEventListener('click', async () => {
    const res = await dispatch({ type: 'importCard' });
    const imported = res?.importedDraft;
    if (!imported) return;
    importedBackup ??= readPersonalityDraft();
    fillPersonalityForm(imported.draft);
    personalityDirty = true;
    pImportTitle.textContent = `${imported.format} card imported`;
    const warnFrag = document.createDocumentFragment();
    for (const warning of imported.warnings) {
      const li = document.createElement('li');
      li.textContent = warning;
      warnFrag.append(li);
    }
    pImportWarnings.replaceChildren(warnFrag);
    pImported.hidden = false;
    refreshPersonalityControls();
  });

  el('p-undo-import').addEventListener('click', () => {
    if (!importedBackup) return;
    fillPersonalityForm(importedBackup);
    importedBackup = null;
    pImported.hidden = true;
    refreshPersonalityControls();
  });

  pExportBtn.addEventListener('click', async () => {
    const res = await dispatch({ type: 'exportCard', draft: readPersonalityDraft() });
    if (res?.exported) showToast('Exported V2 character card.');
  });

  pArchiveBtn.addEventListener('click', () => {
    const p = snap?.personality;
    if (!p) return;
    requestTwoStepConfirm(
      `archive:${p.characterId}`,
      () => {
        personalityDirty = false;
        void dispatch({ type: 'archiveCharacter', id: p.characterId }, { successToast: 'Character archived.' });
      },
      refreshPersonalityControls,
    );
  });

  // Look & Models events
  lookPhotoBtn.addEventListener('click', () => {
    const open = lookPhotoForm.hidden;
    lookPhotoForm.hidden = !open;
    if (open) {
      lookPhotoName.value = '';
      lookPhotoName.focus();
    }
  });
  el('look-photo-cancel').addEventListener('click', () => { lookPhotoForm.hidden = true; });
  lookPhotoForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = lookPhotoName.value.trim();
    if (!name) return;
    const res = await dispatch({ type: 'makeFromPhoto', name });
    if (res && !res.snapshot.error) {
      lookPhotoForm.hidden = true;
      lookPhotoName.value = '';
    }
  });

  lookImportBtn.addEventListener('click', () => void dispatch({ type: 'pickModelFile' }));
  lookRefreshBtn.addEventListener('click', async () => {
    await dispatch({ type: 'refreshModels' }, { successToast: 'Model library refreshed.' });
    lookCtrl.retryMissingThumbnails();
  });
  for (const btn of lookFilters.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    btn.addEventListener('click', () => {
      const next = btn.dataset.lfilter as LookFilter | undefined;
      if (!next || next === lookFilter) return;
      lookFilter = next;
      if (snap) renderModelGroups(snap.look.models, snap.look.wearing, snap.mode);
    });
  }
  lookSearch.addEventListener('input', () => {
    lookQuery = lookSearch.value;
    if (snap) renderModelGroups(snap.look.models, snap.look.wearing, snap.mode);
  });
  lookUploadPerm.addEventListener('change', () => {
    lookUploadGo.disabled = busy || !lookUploadPerm.checked || Boolean(snap?.look.uploadPhase);
  });
  lookUploadGo.addEventListener('click', () => {
    if (lookUploadPerm.checked) void dispatch({ type: 'confirmUploadModel', permitted: true });
  });
  el('look-upload-cancel').addEventListener('click', () => void dispatch({ type: 'cancelModelUpload' }));

  lookJobQForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const job = snap?.look.activeJob;
    const answer = lookJobQInput.value.trim();
    if (!job || !answer) return;
    const res = await dispatch({ type: 'replyPro2dJob', jobId: job.jobId, answer });
    if (res && !res.snapshot.error) lookJobQInput.value = '';
  });

  lookJobUseBtn.addEventListener('click', () => {
    const slug = snap?.look.activeJob?.slug;
    if (slug) void dispatch({ type: 'useModel', slug });
  });
  lookJobPreviewBtn.addEventListener('click', () => {
    const slug = snap?.look.activeJob?.slug;
    if (slug) lookCtrl.requestSelect(slug, { force: true });
  });

  lookRenameBtn.addEventListener('click', () => {
    const slug = lookCtrl.getState().selectedSlug;
    const item = snap?.look.models.find((m) => m.slug === slug);
    const name = item?.name ?? snap?.look.preview?.model.name ?? '';
    if (!slug || !name) return;
    lookRenameInput.value = name;
    lookRenameForm.hidden = false;
    lookRenameInput.focus();
    lookRenameInput.select();
  });
  el('look-rename-cancel').addEventListener('click', () => { lookRenameForm.hidden = true; });
  lookRenameForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const slug = lookCtrl.getState().selectedSlug;
    const name = lookRenameInput.value.trim();
    if (!slug || !name) return;
    const res = await dispatch({ type: 'renameModel', slug, name });
    if (res && !res.snapshot.error) lookRenameForm.hidden = true;
  });

  lookDeleteBtn.addEventListener('click', () => {
    const slug = lookCtrl.getState().selectedSlug;
    if (!slug) return;
    requestTwoStepConfirm(
      `del-model:${slug}`,
      () => void dispatch({ type: 'deleteModel', slug }),
      renderLookControls,
    );
  });

  el('test-idle').addEventListener('click', idleStage);
  el('test-blink').addEventListener('click', () => sendToStage({ type: 'blink' }));
  el('test-talk').addEventListener('click', testTalkStage);
  stageRetryBtn.addEventListener('click', () => {
    lookCtrl.retry();
  });

  lookCancelDraftBtn.addEventListener('click', () => void dispatch({ type: 'cancelModelUpload' }));
  lookSaveDraftBtn.addEventListener('click', () => void dispatch({ type: 'saveModel' }));
  lookUseBtn.addEventListener('click', () => {
    const preview = snap?.look.preview;
    const selectedSlug = lookCtrl.getState().selectedSlug;
    if (preview?.draft && preview.model.slug === selectedSlug) {
      void dispatch({ type: 'useModel' });
    } else if (selectedSlug) {
      void dispatch({ type: 'useModel', slug: selectedSlug });
    }
  });

  lookTweakInput.addEventListener('input', () => {
    lookTweakSendBtn.disabled = busy || !lookTweakInput.value.trim();
  });
  lookTweakForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const slug = lookCtrl.getState().selectedSlug ?? snap?.look.wearing;
    const prompt = lookTweakInput.value.trim();
    if (!slug || !prompt) return;
    const res = await dispatch({ type: 'tweakModel', slug, prompt });
    if (res && !res.snapshot.error) {
      lookTweakInput.value = '';
      renderLookControls();
    }
  });

  lookCopyBtn.addEventListener('click', () => {
    const slug = lookCtrl.getState().selectedSlug ?? snap?.look.wearing;
    if (slug) void dispatch({ type: 'copyStarterModel', slug });
  });

  skydiveEnabled.addEventListener('change', () => {
    localSetupDismissed = true;
    void dispatch({ type: 'setSkydive', enabled: skydiveEnabled.checked, speak: false });
  });
  skydiveSpeak.addEventListener('change', () => {
    if (snap?.skydive?.enabled) void dispatch({ type: 'setSkydive', enabled: true, speak: skydiveSpeak.checked });
  });
  skydiveCopy.addEventListener('click', () => void dispatch({ type: 'copySkydiveInstruction' }));

  // Voice events
  voiceEnabled.addEventListener('change', () => {
    void dispatch({ type: 'setMuted', muted: !voiceEnabled.checked });
  });

  pocketSetupBtn.addEventListener('click', () => void dispatch({ type: 'setupPocketTts' }));

  for (const btn of voiceFilters.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    btn.addEventListener('click', () => {
      const next = btn.dataset.vfilter as VoiceFilter | undefined;
      if (!next || next === voiceFilter) return;
      voiceFilter = next;
      if (snap) renderVoice(snap);
    });
  }

  voiceCloneToggle.addEventListener('click', () => {
    const open = voiceCloneForm.hidden;
    voiceCloneForm.hidden = !open;
    if (open) {
      voiceCloneName.value = '';
      voiceCloneName.focus();
    }
  });
  el('voice-clone-cancel').addEventListener('click', () => { voiceCloneForm.hidden = true; });
  voiceCloneForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = voiceCloneName.value.trim();
    if (!name) return;
    const res = await dispatch({ type: 'cloneVoice', name });
    if (res && !res.snapshot.error) {
      voiceCloneForm.hidden = true;
      voiceCloneName.value = '';
    }
  });

  voiceProviderSelect.addEventListener('change', () => {
    voiceAdvDirty = true;
    if (snap) renderVoiceAdvanced(snap);
  });
  for (const input of [voiceSystemSelect, voiceCompatUrl, voiceCompatModel, voiceCompatVoice, voiceCompatKey]) {
    input.addEventListener('input', () => { voiceAdvDirty = true; });
  }
  voiceCompatRemove.addEventListener('change', () => {
    voiceAdvDirty = true;
    if (voiceCompatRemove.checked) voiceCompatKey.value = '';
    if (snap) renderVoiceAdvanced(snap);
  });

  el('voice-kokoro-preset').addEventListener('click', () => {
    voiceAdvDirty = true;
    voiceCompatUrl.value = 'http://127.0.0.1:8880/v1';
    voiceCompatModel.value = 'kokoro';
    voiceCompatVoice.value = 'af_heart';
    voiceCompatKey.value = '';
    voiceCompatRemove.checked = false;
    if (snap) renderVoiceAdvanced(snap);
  });

  voiceAdvSaveBtn.addEventListener('click', async () => {
    const provider = voiceProviderSelect.value as VoiceState['provider'];
    const rawKey = voiceCompatKey.value.trim();
    const key = voiceCompatRemove.checked ? '' : rawKey || undefined;
    const action: SettingsAction = {
      type: 'saveVoiceAdvanced',
      provider,
      ...(provider === 'system' ? { systemVoice: voiceSystemSelect.value } : {}),
      ...(provider === 'compatible'
        ? {
            compatible: {
              url: voiceCompatUrl.value.trim(),
              model: voiceCompatModel.value.trim(),
              voice: voiceCompatVoice.value.trim(),
              ...(key !== undefined ? { key } : {}),
            },
          }
        : {}),
    };
    const res = await dispatch(action, {
      secrets: rawKey ? [rawKey] : [],
      successToast: 'Voice engine saved.',
    });
    if (res && !res.snapshot.error) {
      voiceCompatKey.value = '';
      voiceCompatRemove.checked = false;
      voiceAdvDirty = false;
      voiceAdvSyncedKey = '';
      renderVoiceAdvanced(res.snapshot);
    }
  });

  // Modules events
  modImportBtn.addEventListener('click', () => void dispatch({ type: 'installModuleFile' }));
  modGithubInput.addEventListener('input', () => {
    modGithubBtn.disabled = busy || !snap?.modules.available || !modGithubInput.value.trim();
  });
  modGithubForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const repo = modGithubInput.value.trim();
    if (!repo) return;
    const res = await dispatch({ type: 'installModuleGithub', repo });
    if (res && !res.snapshot.error) {
      modGithubInput.value = '';
      modGithubBtn.disabled = true;
    }
  });
  modRefreshBtn.addEventListener('click', () => void dispatch({ type: 'refreshModules' }));
  modStopBannerBtn.addEventListener('click', () => void dispatch({ type: 'stopModule' }));
  modConsoleBtn.addEventListener('click', () => void dispatch({ type: 'openModulesWindow' }, { quiet: true }));

  // AI Engine (HeySimp) events
  for (const btn of hsSourceTabs.querySelectorAll<HTMLButtonElement>('.source-tab')) {
    btn.addEventListener('click', () => {
      const next = btn.dataset.hsSource as HsSourceTab | undefined;
      if (!next || next === hsSourceTab) return;
      hsSourceTab = next;
      if (snap) renderHeySimpEngine(snap);
      scheduleRecenter(false);
    });
  }
  hsSignOutBtn.addEventListener('click', () => void dispatch({ type: 'signOut' }));
  hsResetOverrideBtn.addEventListener('click', () => {
    const modelId = snap?.engine.heysimp.chatModel || snap?.engine.heysimp.models[0]?.id;
    if (modelId) void dispatch({ type: 'setHeySimpChatModel', modelId });
  });
  for (const input of [hsCompatUrl, hsCompatModel, hsCompatKey, hsOllamaUrl, hsOllamaModel]) {
    input.addEventListener('input', () => { hsAdvDirty = true; });
  }
  hsCompatSaveBtn.addEventListener('click', async () => {
    const url = hsCompatUrl.value.trim();
    const model = hsCompatModel.value.trim();
    const key = hsCompatKey.value.trim();
    if (!url || !model) {
      showToast('Enter both Base URL and Model.', true);
      return;
    }
    const res = await dispatch(
      { type: 'saveCompatibleLlm', url, model, ...(key ? { key } : {}) },
      { secrets: key ? [key] : [], successToast: 'API override saved.' },
    );
    if (res && !res.snapshot.error) {
      hsCompatKey.value = '';
      hsAdvDirty = false;
      hsAdvSyncedKey = '';
      renderHeySimpEngine(res.snapshot);
    }
  });
  hsOllamaSaveBtn.addEventListener('click', async () => {
    const model = hsOllamaModel.value.trim();
    const ollamaUrl = hsOllamaUrl.value.trim();
    if (!model) {
      showToast('Enter an Ollama model name.', true);
      return;
    }
    const res = await dispatch(
      { type: 'selectLocalModel', model, backend: 'ollama', ...(ollamaUrl ? { ollamaUrl } : {}) },
      { successToast: 'Switched chat to Ollama.' },
    );
    if (res && !res.snapshot.error) {
      hsAdvDirty = false;
      hsAdvSyncedKey = '';
    }
  });
  hsCopyAgentBtn.addEventListener('click', () => {
    void dispatch({ type: 'copyAgentPrompt' }, { successToast: 'Copied 1-line CLI agent prompt.' });
  });
  hsUseAgentBtn.addEventListener('click', () => {
    if (snap?.engine.heysimp.chatOverride === 'agent') {
      const modelId = snap.engine.heysimp.chatModel || snap.engine.heysimp.models[0]?.id;
      if (modelId) void dispatch({ type: 'setHeySimpChatModel', modelId });
    } else {
      void dispatch({ type: 'useHeySimpAgent' });
    }
  });
  hsCopyBridgeBtn.addEventListener('click', () => {
    void dispatch({ type: 'copyWorkBridge' }, { successToast: 'Copied PC Work Bridge instructions.' });
  });

  // AI Engine (Local) events
  for (const btn of localSourceTabs.querySelectorAll<HTMLButtonElement>('.source-tab')) {
    btn.addEventListener('click', () => {
      const next = btn.dataset.localSource as LocalSourceTab | undefined;
      if (!next || next === localSourceTab) return;
      localSourceTab = next;
      if (snap) renderLocalEngine(snap);
      scheduleRecenter(false);
    });
  }
  localRefreshBtn.addEventListener('click', () => void dispatch({ type: 'refreshLocalEngine' }));
  localResetBuiltinBtn.addEventListener('click', () => {
    void dispatch({ type: 'setLocalBackend', backend: 'llama_server' }, { successToast: 'Switched back to built-in engine.' });
  });
  rtOllamaBtn.addEventListener('click', () => {
    if (snap?.engine.local.backend !== 'ollama') {
      void dispatch({ type: 'setLocalBackend', backend: 'ollama' });
    }
  });
  for (const btn of localModelFilters.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    btn.addEventListener('click', () => {
      const next = btn.dataset.mfilter as LocalModelFilter | undefined;
      if (!next || next === localModelFilter) return;
      localModelFilter = next;
      if (snap) renderLocalEngine(snap);
    });
  }
  localOllamaSelect.addEventListener('change', () => {
    const model = localOllamaSelect.value;
    if (!model || !snap) return;
    void dispatch({ type: 'selectLocalModel', model, ollamaUrl: snap.engine.local.ollamaUrl, backend: 'ollama' });
  });
  localGameSleep.addEventListener('change', () => {
    void dispatch({ type: 'setGameFriendlySleep', enabled: localGameSleep.checked });
  });

  for (const input of [localCompatUrl, localCompatModel, localCompatKey, localOllamaUrl]) {
    input.addEventListener('input', () => { localAdvDirty = true; });
  }
  localCompatSaveBtn.addEventListener('click', async () => {
    const url = localCompatUrl.value.trim();
    const model = localCompatModel.value.trim();
    const key = localCompatKey.value.trim();
    if (!url || !model) {
      showToast('Enter both Base URL and Model.', true);
      return;
    }
    const res = await dispatch(
      { type: 'saveCompatibleLlm', url, model, ...(key ? { key } : {}) },
      { secrets: key ? [key] : [], successToast: 'Saved custom API.' },
    );
    if (res && !res.snapshot.error) {
      localCompatKey.value = '';
      localAdvDirty = false;
      localAdvSyncedKey = '';
      renderLocalEngine(res.snapshot);
    }
  });
  localOllamaUrlSaveBtn.addEventListener('click', async () => {
    const ollamaUrl = localOllamaUrl.value.trim();
    if (!ollamaUrl || !snap) return;
    const currentModel = snap.engine.local.backend === 'ollama'
      ? snap.engine.local.selectedModel
      : (snap.engine.local.ollamaModels[0] ?? '');
    const res = await dispatch(
      { type: 'selectLocalModel', model: currentModel, ollamaUrl, backend: 'ollama' },
      { successToast: 'Updated Ollama server address.' },
    );
    if (res && !res.snapshot.error) {
      localAdvDirty = false;
      localAdvSyncedKey = '';
      void dispatch({ type: 'refreshLocalEngine' }, { quiet: true });
    }
  });
  localCopyAgentBtn.addEventListener('click', () => {
    void dispatch({ type: 'copyAgentPrompt' }, { successToast: 'Copied 1-line CLI agent prompt.' });
  });
  localUseAgentBtn.addEventListener('click', () => {
    if (snap?.engine.local.backend === 'agent') {
      void dispatch({ type: 'setLocalBackend', backend: 'llama_server' }, { successToast: 'Switched back to local model.' });
    } else {
      void dispatch({ type: 'setLocalBackend', backend: 'agent' });
    }
  });

  // Global keyboard Escape handling
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!newCharPopover.hidden) {
      setNewCharPopoverOpen(false);
    } else if (!lookPhotoForm.hidden) {
      lookPhotoForm.hidden = true;
    } else if (!lookRenameForm.hidden) {
      lookRenameForm.hidden = true;
    } else if (!voiceCloneForm.hidden) {
      voiceCloneForm.hidden = true;
    } else if (suggestedPersonality) {
      dismissSuggestion();
      refreshPersonalityControls();
    } else if (playingVoiceId) {
      stopVoicePreview();
    } else {
      void dispatch({ type: 'close' }, { quiet: true });
    }
  });

  // Stage iframe messaging & visibility
  window.addEventListener('message', (event) => {
    if (event.source === stageFrame.contentWindow && event.origin === STAGE_ORIGIN) {
      stageLink.heard(event.data);
    }
  });

  document.addEventListener('visibilitychange', () => {
    lookCtrl.setDocumentHidden(document.hidden);
  });

  window.addEventListener('resize', () => scheduleRecenter(false));
  if (typeof ResizeObserver !== 'undefined') {
    contentResizeObserver = new ResizeObserver(() => scheduleRecenter(false));
    contentResizeObserver.observe(contentEl);
  }
}

// ─── Bootstrap & Cleanup ──────────────────────────────────────
buildStaticControls();
bindEvents();

const unsubscribeSnapshot = api.onSnapshot((next) => {
  if (!closed) applySnapshot(next);
});

window.addEventListener('pagehide', () => {
  closed = true;
  idleStage();
  stopVoicePreview();
  clearPendingConfirm();
  hideToast();
  if (jobPollTimer !== 0) {
    window.clearInterval(jobPollTimer);
    jobPollTimer = 0;
  }
  if (recenterFrame !== 0) {
    window.cancelAnimationFrame(recenterFrame);
    recenterFrame = 0;
  }
  contentResizeObserver?.disconnect();
  contentResizeObserver = null;
  unsubscribeSnapshot();
  lookCtrl.dispose();
  modelCardNodes.clear();
});

stageLink.start();
void dispatch({ type: 'snapshot' });
